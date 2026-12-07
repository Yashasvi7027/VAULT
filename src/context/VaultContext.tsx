import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createEncryptedBackup,
  createVaultKeyBundle,
  decryptCredentialPayload,
  encryptCredentialPayload,
  encryptTombstonePayload,
  restoreEncryptedBackup,
  rewrapVaultKey,
  unlockVaultKey,
} from '../crypto/vaultCrypto';
import {
  commitIndependentSetupMerge,
  createDefaultPreferences,
  getActiveOrConflictedEntriesForUser,
  getOrCreateDeviceState,
  getPendingSyncCount,
  getSyncQueueForUser,
  getUsageStatsForUser,
  getUserPreferences,
  incrementEntryUsageStat,
  saveLocalEncryptedEntryAndQueue,
  saveUserPreferences,
  vaultDb,
  type PreparedIndependentMergeEntry,
} from '../db/vaultDb';
import { getSupabaseClient } from '../lib/supabase';
import {
  createSupabaseCloudAdapter,
  isCloudAuthorizationError,
  isDeviceRevokedError,
  mapRemoteDeviceToLocal,
  mapRemoteMetadataToLocal,
  resolveEntryConflict,
  runCloudSync,
  toConflictMetadataSnapshot,
  type CloudVaultAdapter,
  type DeviceAuthContext,
  type SyncRunResult,
} from '../sync/syncEngine';
import type {
  CredentialPayload,
  DecryptedCredential,
  DeviceSyncRecord,
  EncryptedBackupFile,
  LocalEncryptedEntry,
  SyncQueueItem,
  SyncStatus,
  UserPreferences,
  VaultMetadataRecord,
} from '../types/vault';
import {
  useAccessibility,
  useAuth,
  VaultReactContext,
  type BackupRestorePreview,
  type BackupRestorePreviewItem,
  type NewCredentialInput,
  type VaultContextValue,
} from './vaultHooks';

export function VaultProvider({
  children,
  cloudAdapterOverride,
}: {
  children: ReactNode;
  cloudAdapterOverride?: CloudVaultAdapter | null;
}) {
  const { user, session, logout } = useAuth();
  const { announce, setLargeText, setVoiceGuidance } = useAccessibility();

  const vaultKeyRef = useRef<CryptoKey | null>(null);
  const isSyncingRef = useRef(false);
  const wasSyncReadyRef = useRef(false);
  const initializedUserIdRef = useRef<string | null>(null);

  const [vaultMetadata, setVaultMetadata] =
    useState<VaultMetadataRecord | null>(null);
  const [checkingMetadata, setCheckingMetadata] = useState(true);
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('synced');
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [conflictCount, setConflictCount] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const [deviceIdentifier, setDeviceIdentifier] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<DecryptedCredential[]>([]);
  const [conflictCredentials, setConflictCredentials] = useState<
    DecryptedCredential[]
  >([]);
  const [syncQueueItems, setSyncQueueItems] = useState<SyncQueueItem[]>([]);
  const [preferences, setPreferences] = useState<UserPreferences>(() =>
    createDefaultPreferences('anonymous')
  );
  const [lockReason, setLockReason] = useState<string | null>(null);

  const cloudAdapter = useMemo(() => {
    if (cloudAdapterOverride !== undefined) return cloudAdapterOverride;
    const client = getSupabaseClient();
    if (!client || !session) return null;
    return createSupabaseCloudAdapter(client);
  }, [cloudAdapterOverride, session]);

  const lockVault = useCallback(
    (reason?: string) => {
      vaultKeyRef.current = null;
      wasSyncReadyRef.current = false;
      setIsUnlocked(false);
      setCredentials([]);
      setConflictCredentials([]);
      if (reason) {
        setLockReason(reason);
        announce(reason, { tone: 'info' });
      }
    },
    [announce]
  );

  const getDeviceAuthForUser = useCallback(
    async (targetUserId: string): Promise<DeviceAuthContext> => {
      const device = await getOrCreateDeviceState(vaultDb, targetUserId);
      setDeviceIdentifier(device.deviceIdentifier);
      setDeviceName(device.deviceName);
      return {
        deviceIdentifier: device.deviceIdentifier,
        deviceToken: device.deviceSecret ?? '',
        deviceName: device.deviceName,
      };
    },
    []
  );

  const handleDeviceRevoked = useCallback(
    async (targetUserId: string, reason?: string) => {
      const msg =
        reason &&
        !reason.toUpperCase().includes('DEVICE_REVOKED') &&
        !reason.toUpperCase().includes('DEVICE_AUTH_INVALID')
          ? reason
          : 'This device was removed from your trusted devices list. Please sign in again to re-authorize.';
      lockVault(msg);
      await vaultDb.deviceState.delete(targetUserId);
      setDeviceIdentifier(null);
      setDeviceName(null);
      await logout(msg);
    },
    [lockVault, logout]
  );

  // Decrypt all active local entries and any conflicted tombstones using in-memory VEK
  const reloadDecryptedCredentials = useCallback(
    async (userId: string, key: CryptoKey | null) => {
      if (!key) {
        setCredentials([]);
        setConflictCredentials([]);
        return;
      }

      const [encryptedRows, usageMap, queueItems] = await Promise.all([
        getActiveOrConflictedEntriesForUser(vaultDb, userId),
        getUsageStatsForUser(vaultDb, userId),
        getSyncQueueForUser(vaultDb, userId),
      ]);

      const activeList: DecryptedCredential[] = [];
      const conflictList: DecryptedCredential[] = [];

      for (const row of encryptedRows) {
        try {
          let conflictRemote: DecryptedCredential['conflictRemote'] = null;
          if (row.syncStatus === 'conflict') {
            let remotePayload: CredentialPayload | null = null;
            if (
              row.conflictRemotePayload &&
              row.conflictRemoteNonce &&
              !row.conflictRemoteDeletedAt
            ) {
              try {
                remotePayload = await decryptCredentialPayload(
                  key,
                  userId,
                  row.id,
                  row.conflictRemotePayload,
                  row.conflictRemoteNonce
                );
              } catch {
                remotePayload = null;
              }
            }
            conflictRemote = {
              payload: remotePayload,
              recordVersion: row.conflictRemoteVersion ?? row.recordVersion,
              updatedAt: row.conflictRemoteUpdatedAt ?? row.updatedAt,
              deletedAt: row.conflictRemoteDeletedAt ?? null,
            };
          }

          if (row.deletedAt !== null) {
            if (row.syncStatus === 'conflict') {
              const deletedEntry: DecryptedCredential = {
                title:
                  conflictRemote?.payload?.title ?? 'Deleted Password Entry',
                url: conflictRemote?.payload?.url ?? '',
                username: conflictRemote?.payload?.username ?? '',
                password: '',
                category: conflictRemote?.payload?.category ?? 'Other',
                notes: '',
                accessCount: 0,
                lastAccessedAt: null,
                id: row.id,
                userId: row.userId,
                recordVersion: row.recordVersion,
                createdAt: row.createdAt,
                updatedAt: row.updatedAt,
                deletedAt: row.deletedAt,
                syncStatus: row.syncStatus,
                lastSyncError: row.lastSyncError,
                hasConflict: true,
                conflictRemote,
              };
              conflictList.push(deletedEntry);
            }
            continue;
          }

          const payload = await decryptCredentialPayload(
            key,
            userId,
            row.id,
            row.encryptedPayload,
            row.encryptionNonce
          );

          const usage = usageMap.get(row.id);
          const item: DecryptedCredential = {
            ...payload,
            accessCount: usage?.accessCount ?? payload.accessCount ?? 0,
            lastAccessedAt:
              usage?.lastAccessedAt ?? payload.lastAccessedAt ?? null,
            id: row.id,
            userId: row.userId,
            recordVersion: row.recordVersion,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            deletedAt: row.deletedAt,
            syncStatus: row.syncStatus,
            lastSyncError: row.lastSyncError,
            hasConflict: row.syncStatus === 'conflict',
            conflictRemote,
          };

          activeList.push(item);
          if (item.hasConflict) {
            conflictList.push(item);
          }
        } catch {
          // Skip corrupted entry safely without crashing the whole vault
        }
      }

      const pending = queueItems.length;
      const conflicts = conflictList.length;
      setCredentials(activeList);
      setConflictCredentials(conflictList);
      setSyncQueueItems(queueItems);
      setPendingSyncCount(pending);
      setConflictCount(conflicts);

      const currentMeta = await vaultDb.vaultMetadata.get(userId);
      if (conflicts > 0 || currentMeta?.syncStatus === 'conflict') {
        setSyncStatus('conflict');
      } else if (!navigator.onLine) {
        setSyncStatus('offline');
      } else if (queueItems.some((q) => Boolean(q.lastError))) {
        setSyncStatus('failed');
      } else if (pending > 0 || currentMeta?.syncStatus === 'pending') {
        setSyncStatus('pending');
      } else {
        setSyncStatus('synced');
      }
    },
    []
  );

  // Track online/offline status
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => {
      setIsOnline(false);
      setSyncStatus('offline');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const userId = user?.id ?? null;

  // Load user metadata, device state, and preferences when user changes
  useEffect(() => {
    let cancelled = false;

    async function initUserVaultState() {
      if (!userId) {
        initializedUserIdRef.current = null;
        vaultKeyRef.current = null;
        setVaultMetadata(null);
        setIsUnlocked(false);
        setCredentials([]);
        setConflictCredentials([]);
        setSyncQueueItems([]);
        setCheckingMetadata(false);
        setPendingSyncCount(0);
        setConflictCount(0);
        setLastSyncedAt(null);
        setLastSyncError(null);
        return;
      }

      const isNewUser = initializedUserIdRef.current !== userId;
      if (isNewUser) {
        setCheckingMetadata(true);
      }

      try {
        const [device, prefs, localMeta, pending] = await Promise.all([
          getOrCreateDeviceState(vaultDb, userId),
          getUserPreferences(vaultDb, userId),
          vaultDb.vaultMetadata.get(userId),
          getPendingSyncCount(vaultDb, userId),
        ]);

        if (cancelled) return;
        initializedUserIdRef.current = userId;
        setDeviceIdentifier(device.deviceIdentifier);
        setDeviceName(device.deviceName);
        setLastSyncedAt(device.lastSyncedAt);
        setLastSyncError(device.lastSyncError);
        setPreferences(prefs);
        setPendingSyncCount(pending);
        setLargeText(prefs.largeTextMode);
        setVoiceGuidance(prefs.voiceEnabled);

        const deviceAuth: DeviceAuthContext = {
          deviceIdentifier: device.deviceIdentifier,
          deviceToken: device.deviceSecret ?? '',
          deviceName: device.deviceName,
        };

        if (localMeta) {
          setVaultMetadata(localMeta);
        } else if (cloudAdapter && navigator.onLine) {
          const remoteMeta = await cloudAdapter.fetchVaultMetadata(
            userId,
            deviceAuth
          );
          if (!cancelled && remoteMeta) {
            const mapped = mapRemoteMetadataToLocal(remoteMeta);
            await vaultDb.vaultMetadata.put(mapped);
            setVaultMetadata(mapped);
          } else if (!cancelled) {
            setVaultMetadata(null);
          }
        } else {
          setVaultMetadata(null);
        }
      } catch (err) {
        if (!cancelled && isDeviceRevokedError(err)) {
          await handleDeviceRevoked(userId);
        }
        // Otherwise keep existing local state on transient network failures
      } finally {
        if (!cancelled) {
          setCheckingMetadata(false);
        }
      }
    }

    void initUserVaultState();
    return () => {
      cancelled = true;
    };
  }, [
    userId,
    cloudAdapter,
    setLargeText,
    setVoiceGuidance,
    handleDeviceRevoked,
  ]);

  const executeCloudSync = useCallback(async (): Promise<{
    status: 'skipped' | 'offline' | 'completed';
    result?: SyncRunResult;
  }> => {
    if (!user || isSyncingRef.current) {
      return { status: 'skipped' };
    }
    if (!isOnline) {
      setSyncStatus('offline');
      return { status: 'offline' };
    }
    if (!cloudAdapter) {
      const pending = await getPendingSyncCount(vaultDb, user.id);
      setSyncStatus(pending > 0 ? 'pending' : 'offline');
      return { status: 'offline' };
    }

    isSyncingRef.current = true;
    setIsSyncing(true);
    try {
      const result = await runCloudSync(
        vaultDb,
        cloudAdapter,
        user.id,
        isOnline
      );

      if (result.deviceRevoked) {
        await handleDeviceRevoked(user.id, result.errorMessage ?? undefined);
        return { status: 'completed', result };
      }

      const queueItems = await getSyncQueueForUser(vaultDb, user.id);
      setSyncQueueItems(queueItems);
      setSyncStatus(result.overallStatus);
      setPendingSyncCount(result.pendingCount);
      setConflictCount(result.conflictCount);
      setLastSyncError(result.errorMessage);
      if (result.syncedAt) {
        setLastSyncedAt(result.syncedAt);
      }

      const refreshedMeta = await vaultDb.vaultMetadata.get(user.id);
      if (refreshedMeta) {
        setVaultMetadata(refreshedMeta);
      }

      if (vaultKeyRef.current) {
        await reloadDecryptedCredentials(user.id, vaultKeyRef.current);
      }

      if (result.conflictCount > 0) {
        announce(
          `${result.conflictCount} password entry has a change from another device that needs your review.`,
          { tone: 'info' }
        );
      } else if (result.metadataConflict) {
        announce(
          'Your vault key settings have a conflict from another device that needs your review.',
          { tone: 'info' }
        );
      } else if (result.metadataUpdatedFromCloud) {
        announce(
          'Your Master Password was updated on another device and synced here. Use your updated Master Password next time you unlock.',
          { tone: 'info' }
        );
      }

      return { status: 'completed', result };
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
    }
  }, [
    user,
    isOnline,
    cloudAdapter,
    handleDeviceRevoked,
    reloadDecryptedCredentials,
    announce,
  ]);

  const syncNow = useCallback(async () => {
    await executeCloudSync();
  }, [executeCloudSync]);

  // Automatically sync once when transitioning to online + unlocked + authenticated
  useEffect(() => {
    const ready = Boolean(isOnline && user && isUnlocked && cloudAdapter);
    if (ready && !wasSyncReadyRef.current) {
      wasSyncReadyRef.current = true;
      void syncNow();
    } else if (!ready) {
      wasSyncReadyRef.current = false;
    }
  }, [isOnline, user, isUnlocked, cloudAdapter, syncNow]);

  // Auto-lock vault after configured inactivity timeout
  useEffect(() => {
    if (!isUnlocked || preferences.autoLockMinutes <= 0) return;

    const timeoutMs = preferences.autoLockMinutes * 60 * 1000;
    let timerId = window.setTimeout(() => {
      lockVault(
        'Your vault locked automatically because there was no activity.'
      );
    }, timeoutMs);

    const resetTimer = () => {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        lockVault(
          'Your vault locked automatically because there was no activity.'
        );
      }, timeoutMs);
    };

    const events = [
      'mousemove',
      'mousedown',
      'keydown',
      'touchstart',
      'scroll',
    ] as const;
    events.forEach((evt) =>
      window.addEventListener(evt, resetTimer, { passive: true })
    );

    return () => {
      window.clearTimeout(timerId);
      events.forEach((evt) => window.removeEventListener(evt, resetTimer));
    };
  }, [isUnlocked, preferences.autoLockMinutes, lockVault]);

  const setupMasterPassword = useCallback(
    async (masterPassword: string) => {
      if (!user) {
        throw new Error('Please sign in to your account first.');
      }
      const { vaultKey, metadata } = await createVaultKeyBundle(
        masterPassword,
        user.id
      );

      await vaultDb.vaultMetadata.put(metadata);
      let finalMeta = metadata;

      if (cloudAdapter && isOnline) {
        try {
          const deviceAuth = await getDeviceAuthForUser(user.id);
          const upsertRes = await cloudAdapter.upsertVaultMetadata(
            metadata,
            deviceAuth
          );
          if (upsertRes.status === 'synced') {
            finalMeta = mapRemoteMetadataToLocal(upsertRes.metadata);
            await vaultDb.vaultMetadata.put(finalMeta);
            setSyncStatus('synced');
            setLastSyncError(null);
          } else {
            finalMeta = {
              ...metadata,
              syncStatus: 'conflict',
              conflictRemoteMetadata: toConflictMetadataSnapshot(
                upsertRes.metadata
              ),
            };
            await vaultDb.vaultMetadata.put(finalMeta);
            setSyncStatus('conflict');
            setLastSyncError(
              'Another device already initialized a cloud vault with a different encryption key. Visit Sync Status to safely merge or back up your passwords.'
            );
          }
        } catch (err) {
          if (isDeviceRevokedError(err)) {
            await handleDeviceRevoked(user.id);
            throw new Error(
              'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
            );
          }
          if (isCloudAuthorizationError(err)) {
            setSyncStatus('failed');
            setLastSyncError(
              'Device authorization failed while saving your vault setup.'
            );
            throw new Error(
              'Could not verify device authorization with the cloud server. Please sign in again and try again.'
            );
          }
          setSyncStatus('pending');
        }
      } else {
        setSyncStatus(isOnline ? 'pending' : 'offline');
      }

      vaultKeyRef.current = vaultKey;
      setVaultMetadata(finalMeta);
      setIsUnlocked(true);
      setLockReason(null);

      await reloadDecryptedCredentials(user.id, vaultKey);
      announce('Your VAULT master key has been created and your vault is open.', {
        tone: 'success',
      });
    },
    [
      user,
      cloudAdapter,
      isOnline,
      getDeviceAuthForUser,
      handleDeviceRevoked,
      reloadDecryptedCredentials,
      announce,
    ]
  );

  const unlockVault = useCallback(
    async (masterPassword: string) => {
      if (!user) {
        throw new Error('Please sign in first.');
      }

      let meta = await vaultDb.vaultMetadata.get(user.id);
      if (cloudAdapter && isOnline) {
        try {
          const deviceAuth = await getDeviceAuthForUser(user.id);
          const remoteMeta = await cloudAdapter.fetchVaultMetadata(
            user.id,
            deviceAuth
          );
          if (remoteMeta) {
            const mapped = mapRemoteMetadataToLocal(remoteMeta);
            if (!meta) {
              await vaultDb.vaultMetadata.put(mapped);
              meta = mapped;
            } else if (meta.syncStatus !== 'synced') {
              // Never overwrite pending, offline, failed, or conflicted local metadata; flag conflict if cloud version diverged
              if (
                (remoteMeta.metadata_version ?? 1) !==
                (meta.baseRemoteVersion ?? 0)
              ) {
                meta = {
                  ...meta,
                  syncStatus: 'conflict',
                  conflictRemoteMetadata:
                    toConflictMetadataSnapshot(remoteMeta),
                };
                await vaultDb.vaultMetadata.put(meta);
              }
            } else if (
              (remoteMeta.metadata_version ?? 1) > (meta.metadataVersion ?? 0)
            ) {
              // Authoritative ordering by metadata_version only (never updated_at)
              await vaultDb.vaultMetadata.put(mapped);
              meta = mapped;
              setLockReason(
                'Your Master Password was updated on another device. Enter your updated Master Password to unlock.'
              );
            }
          }
        } catch (err) {
          if (isDeviceRevokedError(err)) {
            await handleDeviceRevoked(user.id);
            throw new Error(
              'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
            );
          }
          if (isCloudAuthorizationError(err)) {
            setSyncStatus('failed');
            setLastSyncError(
              'Device authorization failed while verifying your cloud vault.'
            );
            throw new Error(
              'Could not verify device authorization with the cloud server. Please sign in again and try again.'
            );
          }
          // Genuine network/transient error: fall back to local IndexedDB metadata for offline unlock
        }
      }

      if (!meta) {
        throw new Error(
          'No vault setup was found for this account yet. Please create your master password first.'
        );
      }

      const key = await unlockVaultKey(masterPassword, meta, user.id);
      vaultKeyRef.current = key;
      setVaultMetadata(meta);
      setIsUnlocked(true);
      setLockReason(null);

      await reloadDecryptedCredentials(user.id, key);
      if (cloudAdapter && isOnline) {
        void syncNow();
      }
      announce('Your vault is now unlocked.', { tone: 'success' });
    },
    [
      user,
      cloudAdapter,
      isOnline,
      getDeviceAuthForUser,
      handleDeviceRevoked,
      reloadDecryptedCredentials,
      syncNow,
      announce,
    ]
  );

  const verifyMasterPassword = useCallback(
    async (masterPassword: string): Promise<boolean> => {
      if (!user || !vaultMetadata) return false;
      try {
        await unlockVaultKey(masterPassword, vaultMetadata, user.id);
        return true;
      } catch {
        return false;
      }
    },
    [user, vaultMetadata]
  );

  const changeMasterPassword = useCallback(
    async (currentMasterPassword: string, newMasterPassword: string) => {
      if (!user || !vaultKeyRef.current || !vaultMetadata) {
        throw new Error('Please unlock your vault first.');
      }
      if (vaultMetadata.syncStatus === 'conflict') {
        throw new Error(
          'You have an unresolved Master Password sync conflict. Please resolve it in Sync Status before changing your Master Password.'
        );
      }
      const { vaultKey, metadata } = await rewrapVaultKey(
        currentMasterPassword,
        newMasterPassword,
        vaultMetadata,
        user.id
      );

      await vaultDb.vaultMetadata.put(metadata);
      vaultKeyRef.current = vaultKey;
      setVaultMetadata(metadata);

      if (cloudAdapter && isOnline) {
        try {
          const deviceAuth = await getDeviceAuthForUser(user.id);
          const upsertRes = await cloudAdapter.upsertVaultMetadata(
            metadata,
            deviceAuth
          );
          if (upsertRes.status === 'synced') {
            const syncedMeta = mapRemoteMetadataToLocal(upsertRes.metadata);
            await vaultDb.vaultMetadata.put(syncedMeta);
            setVaultMetadata(syncedMeta);
            setLastSyncError(null);
            const pending = await getPendingSyncCount(vaultDb, user.id);
            setSyncStatus(pending > 0 ? 'pending' : 'synced');
          } else {
            const conflictedMeta: VaultMetadataRecord = {
              ...metadata,
              syncStatus: 'conflict',
              conflictRemoteMetadata: toConflictMetadataSnapshot(
                upsertRes.metadata
              ),
            };
            await vaultDb.vaultMetadata.put(conflictedMeta);
            setVaultMetadata(conflictedMeta);
            setSyncStatus('conflict');
            setLastSyncError(
              'Another device updated your Master Password first. Visit Sync Status to resolve this without losing passwords.'
            );
            throw new Error(
              'Another device already updated your Master Password in the cloud. Please review the conflict in Sync Status.'
            );
          }
        } catch (err) {
          if (isDeviceRevokedError(err)) {
            await handleDeviceRevoked(user.id);
            throw new Error(
              'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
            );
          }
          if (
            err instanceof Error &&
            err.message.includes('already updated your Master Password')
          ) {
            throw err;
          }
          if (isCloudAuthorizationError(err)) {
            setSyncStatus('failed');
            setLastSyncError(
              'Master password changed locally, but cloud authorization failed.'
            );
            throw new Error(
              'Your master password was updated on this device, but cloud device authorization failed. Please sign in again to sync this change.'
            );
          }
          setSyncStatus('pending');
        }
      } else {
        setSyncStatus(isOnline ? 'pending' : 'offline');
      }
      announce('Your master password has been updated.', { tone: 'success' });
    },
    [
      user,
      vaultMetadata,
      cloudAdapter,
      isOnline,
      getDeviceAuthForUser,
      handleDeviceRevoked,
      announce,
    ]
  );

  const addCredential = useCallback(
    async (input: NewCredentialInput): Promise<DecryptedCredential> => {
      if (!user || !vaultKeyRef.current) {
        throw new Error('Please unlock your vault before adding a password.');
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const payload: CredentialPayload = {
        ...input,
        accessCount: 0,
        lastAccessedAt: null,
      };

      const { encryptedPayload, encryptionNonce } =
        await encryptCredentialPayload(
          vaultKeyRef.current,
          user.id,
          id,
          payload
        );

      const entry: LocalEncryptedEntry = {
        id,
        userId: user.id,
        encryptedPayload,
        encryptionNonce,
        recordVersion: 1,
        baseRemoteVersion: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        syncStatus: isOnline ? 'pending' : 'offline',
        lastSyncError: null,
      };

      await saveLocalEncryptedEntryAndQueue(vaultDb, entry, 'upsert');
      await reloadDecryptedCredentials(user.id, vaultKeyRef.current);

      if (cloudAdapter && isOnline) {
        void syncNow();
      }

      announce(`Saved password for ${input.title}.`, { tone: 'success' });

      return {
        ...payload,
        id,
        userId: user.id,
        recordVersion: 1,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        syncStatus: entry.syncStatus,
        lastSyncError: null,
        hasConflict: false,
        conflictRemote: null,
      };
    },
    [user, isOnline, cloudAdapter, reloadDecryptedCredentials, syncNow, announce]
  );

  const updateCredential = useCallback(
    async (
      id: string,
      input: NewCredentialInput
    ): Promise<DecryptedCredential> => {
      if (!user || !vaultKeyRef.current) {
        throw new Error('Please unlock your vault before editing.');
      }

      const existingRow = await vaultDb.vaultEntries.get(id);
      const existingCred = credentials.find((c) => c.id === id);
      if (!existingRow || existingRow.userId !== user.id) {
        throw new Error('Could not find that saved password.');
      }

      const now = new Date().toISOString();
      const payload: CredentialPayload = {
        ...input,
        accessCount: existingCred?.accessCount ?? 0,
        lastAccessedAt: existingCred?.lastAccessedAt ?? null,
      };

      const { encryptedPayload, encryptionNonce } =
        await encryptCredentialPayload(
          vaultKeyRef.current,
          user.id,
          id,
          payload
        );

      const nextVersion = existingRow.recordVersion + 1;
      const updatedEntry: LocalEncryptedEntry = {
        ...existingRow,
        encryptedPayload,
        encryptionNonce,
        recordVersion: nextVersion,
        updatedAt: now,
        syncStatus: isOnline ? 'pending' : 'offline',
        lastSyncError: null,
      };

      await saveLocalEncryptedEntryAndQueue(vaultDb, updatedEntry, 'upsert');
      await reloadDecryptedCredentials(user.id, vaultKeyRef.current);

      if (cloudAdapter && isOnline) {
        void syncNow();
      }

      announce(`Updated details for ${input.title}.`, { tone: 'success' });

      return {
        ...payload,
        id,
        userId: user.id,
        recordVersion: nextVersion,
        createdAt: existingRow.createdAt,
        updatedAt: now,
        deletedAt: null,
        syncStatus: updatedEntry.syncStatus,
        lastSyncError: null,
        hasConflict: false,
        conflictRemote: null,
      };
    },
    [
      user,
      credentials,
      isOnline,
      cloudAdapter,
      reloadDecryptedCredentials,
      syncNow,
      announce,
    ]
  );

  const deleteCredential = useCallback(
    async (id: string) => {
      if (!user || !vaultKeyRef.current) {
        throw new Error('Please unlock your vault first.');
      }

      const existingRow = await vaultDb.vaultEntries.get(id);
      if (!existingRow || existingRow.userId !== user.id) {
        throw new Error('Could not find that saved password.');
      }

      const now = new Date().toISOString();
      const scrubbed = await encryptTombstonePayload(
        vaultKeyRef.current,
        user.id,
        id
      );

      const tombstone: LocalEncryptedEntry = {
        ...existingRow,
        encryptedPayload: scrubbed.encryptedPayload,
        encryptionNonce: scrubbed.encryptionNonce,
        recordVersion: existingRow.recordVersion + 1,
        updatedAt: now,
        deletedAt: now,
        syncStatus: isOnline ? 'pending' : 'offline',
        lastSyncError: null,
      };

      await saveLocalEncryptedEntryAndQueue(vaultDb, tombstone, 'delete');
      await reloadDecryptedCredentials(user.id, vaultKeyRef.current);

      if (cloudAdapter && isOnline) {
        void syncNow();
      }

      announce('Password deleted safely.', { tone: 'info' });
    },
    [user, isOnline, cloudAdapter, reloadDecryptedCredentials, syncNow, announce]
  );

  // Track access frequency purely locally so viewing/copying never bumps recordVersion or triggers sync conflicts.
  const recordCredentialAccess = useCallback(
    async (id: string) => {
      if (!user || !vaultKeyRef.current) return;
      const updated = await incrementEntryUsageStat(vaultDb, user.id, id);
      setCredentials((prev) =>
        prev.map((c) =>
          c.id === id
            ? {
                ...c,
                accessCount: updated.accessCount,
                lastAccessedAt: updated.lastAccessedAt,
              }
            : c
        )
      );
    },
    [user]
  );

  const resolveConflict = useCallback(
    async (
      id: string,
      strategy: 'keep-local' | 'keep-remote' | 'keep-both'
    ) => {
      if (!user || !vaultKeyRef.current) {
        throw new Error('Please unlock your vault first.');
      }

      let duplicatePayload:
        | {
            id: string;
            encryptedPayload: string;
            encryptionNonce: string;
            createdAt: string;
            updatedAt: string;
          }
        | undefined;

      if (strategy === 'keep-both') {
        const localCred = credentials.find((c) => c.id === id);
        if (!localCred) {
          throw new Error('Could not locate your local version.');
        }
        const newId = crypto.randomUUID();
        const now = new Date().toISOString();
        const encrypted = await encryptCredentialPayload(
          vaultKeyRef.current,
          user.id,
          newId,
          {
            title: `${localCred.title} (This Device Copy)`,
            url: localCred.url,
            username: localCred.username,
            password: localCred.password,
            category: localCred.category,
            notes: localCred.notes,
            accessCount: localCred.accessCount,
            lastAccessedAt: localCred.lastAccessedAt,
          }
        );
        duplicatePayload = {
          id: newId,
          encryptedPayload: encrypted.encryptedPayload,
          encryptionNonce: encrypted.encryptionNonce,
          createdAt: now,
          updatedAt: now,
        };
      }

      await resolveEntryConflict(
        vaultDb,
        user.id,
        id,
        strategy,
        duplicatePayload
      );
      await reloadDecryptedCredentials(user.id, vaultKeyRef.current);

      if (cloudAdapter && isOnline) {
        void syncNow();
      }
      announce('Conflict resolved.', { tone: 'success' });
    },
    [
      user,
      credentials,
      cloudAdapter,
      isOnline,
      reloadDecryptedCredentials,
      syncNow,
      announce,
    ]
  );

  const resolveMetadataConflict = useCallback(
    async (
      strategy: 'keep-local' | 'keep-remote',
      cloudMasterPassword?: string
    ) => {
      if (!user || !vaultKeyRef.current || !vaultMetadata) {
        throw new Error('Please unlock your vault first.');
      }
      if (
        vaultMetadata.syncStatus !== 'conflict' ||
        !vaultMetadata.conflictRemoteMetadata
      ) {
        throw new Error('No Master Password conflict needs resolution.');
      }
      if ((vaultMetadata.baseRemoteVersion ?? 0) === 0) {
        throw new Error(
          'Independently initialized vaults use separate encryption keys and cannot use Keep Local / Keep Remote. Use the vault merge recovery option instead.'
        );
      }
      if (!cloudAdapter || !isOnline) {
        throw new Error(
          'You must be online to resolve a Master Password sync conflict.'
        );
      }
      if (isSyncingRef.current) {
        throw new Error(
          'A cloud sync is already in progress. Please wait a moment and try again.'
        );
      }

      const remoteSnap = vaultMetadata.conflictRemoteMetadata;

      if (strategy === 'keep-remote') {
        if (!cloudMasterPassword) {
          throw new Error(
            'Please enter the Master Password used on the other device so VAULT can verify it before switching.'
          );
        }

        let targetRemoteMeta: VaultMetadataRecord = {
          id: vaultMetadata.id,
          userId: user.id,
          wrappedVaultKey: remoteSnap.wrappedVaultKey,
          keyWrapNonce: remoteSnap.keyWrapNonce,
          keyDerivationSalt: remoteSnap.keyDerivationSalt,
          keyDerivationParameters: remoteSnap.keyDerivationParameters,
          encryptionVersion: remoteSnap.encryptionVersion,
          metadataVersion: remoteSnap.metadataVersion,
          baseRemoteVersion: remoteSnap.metadataVersion,
          conflictRemoteMetadata: null,
          createdAt: vaultMetadata.createdAt,
          updatedAt: remoteSnap.updatedAt,
          syncStatus: 'synced',
        };

        try {
          const deviceAuth = await getDeviceAuthForUser(user.id);
          const latestRemote = await cloudAdapter.fetchVaultMetadata(
            user.id,
            deviceAuth
          );
          if (!latestRemote) {
            throw new Error(
              'Could not verify your cloud vault settings right now. Please try again.'
            );
          }
          targetRemoteMeta = mapRemoteMetadataToLocal(latestRemote);
        } catch (err) {
          if (isDeviceRevokedError(err)) {
            await handleDeviceRevoked(user.id);
            throw new Error(
              'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
            );
          }
          if (isCloudAuthorizationError(err)) {
            setSyncStatus('failed');
            setLastSyncError(
              'Device authorization failed while verifying your cloud vault.'
            );
            throw new Error(
              'Could not verify device authorization with the cloud server. Please sign in again and try again.'
            );
          }
          throw err;
        }

        const verifiedKey = await unlockVaultKey(
          cloudMasterPassword,
          targetRemoteMeta,
          user.id
        );
        await vaultDb.vaultMetadata.put(targetRemoteMeta);
        vaultKeyRef.current = verifiedKey;
        setVaultMetadata(targetRemoteMeta);
        setLastSyncError(null);
        await reloadDecryptedCredentials(user.id, verifiedKey);

        const syncOutcome = await executeCloudSync();
        if (syncOutcome.status !== 'completed' || !syncOutcome.result) {
          throw new Error(
            'Could not finish synchronizing after switching Master Passwords. Please retry Sync Now.'
          );
        }
        if (syncOutcome.result.deviceRevoked) {
          throw new Error(
            'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
          );
        }
        if (syncOutcome.result.metadataConflict) {
          throw new Error(
            'Another device updated your Master Password again while syncing. Please review the updated conflict.'
          );
        }
        if (syncOutcome.result.overallStatus === 'failed') {
          throw new Error(
            syncOutcome.result.errorMessage ??
              'Switched to your cloud Master Password locally, but entry sync failed. Please retry Sync Now.'
          );
        }
        announce('Switched to your cloud Master Password cleanly.', {
          tone: 'success',
        });
        return;
      }

      // keep-local: rebase local wrapped key onto cloud's latest metadataVersion and push
      const rebasedMeta: VaultMetadataRecord = {
        ...vaultMetadata,
        baseRemoteVersion: remoteSnap.metadataVersion,
        metadataVersion: remoteSnap.metadataVersion + 1,
        conflictRemoteMetadata: null,
        syncStatus: 'pending',
        updatedAt: new Date().toISOString(),
      };
      await vaultDb.vaultMetadata.put(rebasedMeta);
      setVaultMetadata(rebasedMeta);
      setLastSyncError(null);

      const syncOutcome = await executeCloudSync();
      if (syncOutcome.status !== 'completed' || !syncOutcome.result) {
        throw new Error(
          'Your choice was saved locally, but cloud sync did not complete. Please retry Sync Now when online.'
        );
      }
      if (syncOutcome.result.deviceRevoked) {
        throw new Error(
          'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
        );
      }
      if (syncOutcome.result.metadataConflict) {
        throw new Error(
          'Another device updated your Master Password again before this change could be saved. Please review the updated conflict.'
        );
      }
      if (syncOutcome.result.overallStatus === 'failed') {
        throw new Error(
          syncOutcome.result.errorMessage ??
            'Could not upload your Master Password update to the cloud right now. Retry Sync Now to finish.'
        );
      }

      const confirmedMeta = await vaultDb.vaultMetadata.get(user.id);
      if (confirmedMeta?.syncStatus !== 'synced') {
        throw new Error(
          'Your Master Password update could not be confirmed on the cloud server. Please retry Sync Now.'
        );
      }

      announce('Updated cloud vault to keep this device’s Master Password.', {
        tone: 'success',
      });
    },
    [
      user,
      vaultMetadata,
      cloudAdapter,
      isOnline,
      getDeviceAuthForUser,
      handleDeviceRevoked,
      reloadDecryptedCredentials,
      executeCloudSync,
      announce,
    ]
  );

  const resolveIndependentSetupConflict = useCallback(
    async (cloudMasterPassword: string): Promise<{ mergedCount: number }> => {
      if (!user || !vaultKeyRef.current || !vaultMetadata) {
        throw new Error('Please unlock this device’s vault first.');
      }
      if (
        vaultMetadata.syncStatus !== 'conflict' ||
        (vaultMetadata.baseRemoteVersion ?? 0) !== 0 ||
        !vaultMetadata.conflictRemoteMetadata
      ) {
        throw new Error('No independent vault setup conflict is active.');
      }
      if (!cloudMasterPassword) {
        throw new Error(
          'Please enter the Master Password for the existing cloud vault to recover and merge passwords safely.'
        );
      }
      if (!cloudAdapter || !isOnline) {
        throw new Error(
          'You must be online to verify the cloud vault and safely merge your passwords.'
        );
      }
      if (isSyncingRef.current) {
        throw new Error(
          'A cloud sync is already in progress. Please wait a moment and try again.'
        );
      }

      let remoteAsRecord: VaultMetadataRecord;
      let cloudKey: CryptoKey;
      let remoteEntries: Awaited<ReturnType<CloudVaultAdapter['fetchAllEntries']>>;

      try {
        const deviceAuth = await getDeviceAuthForUser(user.id);
        const latestRemoteMeta = await cloudAdapter.fetchVaultMetadata(
          user.id,
          deviceAuth
        );
        if (!latestRemoteMeta) {
          throw new Error(
            'Could not retrieve the existing cloud vault metadata. Please try again.'
          );
        }

        remoteAsRecord = mapRemoteMetadataToLocal(latestRemoteMeta);

        // Verify cloud Master Password and unwrap cloud VEK (VEK_B) before touching any local entries
        cloudKey = await unlockVaultKey(
          cloudMasterPassword,
          remoteAsRecord,
          user.id
        );

        remoteEntries = await cloudAdapter.fetchAllEntries(user.id, deviceAuth);
      } catch (err) {
        if (isDeviceRevokedError(err)) {
          await handleDeviceRevoked(user.id);
          throw new Error(
            'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
          );
        }
        if (isCloudAuthorizationError(err)) {
          setSyncStatus('failed');
          setLastSyncError(
            'Device authorization failed while verifying your cloud vault.'
          );
          throw new Error(
            'Could not verify device authorization with the cloud server. Please sign in again and try again.'
          );
        }
        throw err;
      }

      // Phase 1: Prepare and validate ALL transformed records in memory before any Dexie writes.
      // Any failure leaves original VEK_A metadata and all local entries completely untouched.
      const localKey = vaultKeyRef.current;
      const localEntries = await vaultDb.vaultEntries
        .where('userId')
        .equals(user.id)
        .toArray();
      const cloudIds = new Set(remoteEntries.map((r) => r.id));
      const reservedIds = new Set([
        ...cloudIds,
        ...localEntries.map((r) => r.id),
      ]);

      const preparedEntries: PreparedIndependentMergeEntry[] = [];
      const tombstoneIdsToPurge: string[] = [];

      for (const row of localEntries) {
        if (row.deletedAt !== null) {
          // Purge offline VEK_A tombstones instead of pushing them into the VEK_B cloud vault
          tombstoneIdsToPurge.push(row.id);
          continue;
        }

        const payload = await decryptCredentialPayload(
          localKey,
          user.id,
          row.id,
          row.encryptedPayload,
          row.encryptionNonce
        );

        let targetId = row.id;
        if (cloudIds.has(targetId)) {
          targetId = crypto.randomUUID();
          while (reservedIds.has(targetId)) {
            targetId = crypto.randomUUID();
          }
          reservedIds.add(targetId);
        }
        cloudIds.add(targetId);

        const reencrypted = await encryptCredentialPayload(
          cloudKey,
          user.id,
          targetId,
          payload
        );

        preparedEntries.push({
          replaceFromId: row.id,
          entry: {
            id: targetId,
            userId: user.id,
            encryptedPayload: reencrypted.encryptedPayload,
            encryptionNonce: reencrypted.encryptionNonce,
            recordVersion: 1,
            baseRemoteVersion: 0,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            deletedAt: null,
            syncStatus: 'pending',
            lastSyncError: null,
          },
        });
      }

      // Phase 2: Commit metadata switch, entry re-encryptions, tombstone purges, and syncQueue atomically
      await commitIndependentSetupMerge(vaultDb, {
        userId: user.id,
        remoteMetadata: remoteAsRecord,
        preparedEntries,
        tombstoneIdsToPurge,
      });

      vaultKeyRef.current = cloudKey;
      setVaultMetadata(remoteAsRecord);
      setLastSyncError(null);
      await reloadDecryptedCredentials(user.id, cloudKey);

      const syncOutcome = await executeCloudSync();
      if (syncOutcome.status !== 'completed' || !syncOutcome.result) {
        throw new Error(
          'Your local passwords were re-encrypted for your cloud vault, but cloud synchronization did not run. Retry Sync Now when online.'
        );
      }
      if (syncOutcome.result.deviceRevoked) {
        throw new Error(
          'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
        );
      }
      if (syncOutcome.result.overallStatus === 'failed') {
        throw new Error(
          syncOutcome.result.errorMessage ??
            'Your local passwords were re-encrypted for your cloud vault, but uploading to the cloud failed. Retry Sync Now to finish.'
        );
      }
      if (
        syncOutcome.result.metadataConflict ||
        syncOutcome.result.conflictCount > 0 ||
        syncOutcome.result.overallStatus !== 'synced'
      ) {
        announce(
          'Local passwords were switched to your cloud key, but remaining items still need review in Sync Status.',
          { tone: 'info' }
        );
        return { mergedCount: preparedEntries.length };
      }

      announce(
        `Safely merged ${preparedEntries.length} local password${
          preparedEntries.length === 1 ? '' : 's'
        } into your cloud vault.`,
        { tone: 'success' }
      );
      return { mergedCount: preparedEntries.length };
    },
    [
      user,
      vaultMetadata,
      cloudAdapter,
      isOnline,
      getDeviceAuthForUser,
      handleDeviceRevoked,
      reloadDecryptedCredentials,
      executeCloudSync,
      announce,
    ]
  );

  const updatePreferences = useCallback(
    async (patch: Partial<UserPreferences>) => {
      if (!user) return;
      const updated: UserPreferences = {
        ...preferences,
        ...patch,
        userId: user.id,
      };
      await saveUserPreferences(vaultDb, updated);
      setPreferences(updated);
      if (patch.largeTextMode !== undefined) {
        setLargeText(patch.largeTextMode);
      }
      if (patch.voiceEnabled !== undefined) {
        setVoiceGuidance(patch.voiceEnabled);
      }
    },
    [user, preferences, setLargeText, setVoiceGuidance]
  );

  const exportEncryptedBackup = useCallback(
    async (masterPassword: string): Promise<EncryptedBackupFile> => {
      if (!user || !vaultKeyRef.current) {
        throw new Error('Please unlock your vault first.');
      }
      const verified = await verifyMasterPassword(masterPassword);
      if (!verified) {
        throw new Error(
          'Your master password did not match. Please try again.'
        );
      }

      const activeEntries = credentials.map((c) => ({
        id: c.id,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        payload: {
          title: c.title,
          url: c.url,
          username: c.username,
          password: c.password,
          category: c.category,
          notes: c.notes,
          accessCount: c.accessCount,
          lastAccessedAt: c.lastAccessedAt,
        },
      }));

      return createEncryptedBackup(activeEntries, masterPassword);
    },
    [user, credentials, verifyMasterPassword]
  );

  const classifyBackupEntries = useCallback(
    async (rawBackupJson: string, backupMasterPassword: string) => {
      if (!user || !vaultKeyRef.current) {
        throw new Error('Please unlock your vault before restoring a backup.');
      }

      const restoredEntries = await restoreEncryptedBackup(
        rawBackupJson,
        backupMasterPassword
      );

      const existingRows = await vaultDb.vaultEntries
        .where('userId')
        .equals(user.id)
        .toArray();
      const existingIds = new Set(existingRows.map((row) => row.id));
      const deletedTombstones = new Map<string, string>();

      for (const row of existingRows) {
        if (row.deletedAt !== null) {
          deletedTombstones.set(row.id, row.deletedAt);
        }
      }

      // If online, also inspect cloud tombstones so a brand-new device knows
      // about entries deleted earlier on other devices before importing.
      if (cloudAdapter && isOnline) {
        try {
          const device = await getOrCreateDeviceState(vaultDb, user.id);
          const deviceAuth: DeviceAuthContext = {
            deviceIdentifier: device.deviceIdentifier,
            deviceToken: device.deviceSecret ?? '',
            deviceName: device.deviceName,
          };

          // Ensure device is registered and not revoked BEFORE calling sync_fetch_vault_entries
          const remoteDevices = await cloudAdapter.fetchDevices(
            user.id,
            deviceAuth
          );
          const existingRemoteDevice = remoteDevices.find(
            (d) => d.device_identifier === device.deviceIdentifier
          );
          if (existingRemoteDevice?.revoked_at) {
            await handleDeviceRevoked(user.id);
            throw new Error(
              'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
            );
          }
          if (!existingRemoteDevice) {
            const registered = await cloudAdapter.upsertDeviceSync({
              userId: user.id,
              deviceIdentifier: device.deviceIdentifier,
              deviceName: device.deviceName,
              lastKnownVersion: device.lastKnownVersion,
              deviceToken: deviceAuth.deviceToken,
            });
            if (registered.revoked_at) {
              await handleDeviceRevoked(user.id);
              throw new Error(
                'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
              );
            }
          }

          const remoteRows = await cloudAdapter.fetchAllEntries(
            user.id,
            deviceAuth
          );
          for (const remote of remoteRows) {
            existingIds.add(remote.id);
            if (remote.deleted_at !== null) {
              deletedTombstones.set(remote.id, remote.deleted_at);
            }
          }
        } catch (err) {
          if (isDeviceRevokedError(err)) {
            await handleDeviceRevoked(user.id);
            throw new Error(
              'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
            );
          }
          if (isCloudAuthorizationError(err)) {
            throw err instanceof Error
              ? err
              : new Error(
                  'Authorization check failed before reading cloud backup history.'
                );
          }
          // Offline or genuine transient network failure: proceed safely with local tombstones
        }
      }

      const classified = restoredEntries.map((item) => {
        const exactDuplicate = credentials.find(
          (c) =>
            c.title.toLowerCase() === item.payload.title.toLowerCase() &&
            c.username.toLowerCase() === item.payload.username.toLowerCase() &&
            c.password === item.payload.password &&
            c.category === item.payload.category
        );
        if (exactDuplicate) {
          return {
            item,
            preview: {
              id: item.id,
              title: item.payload.title,
              username: item.payload.username,
              category: item.payload.category,
              deletedAt: null,
              status: 'duplicate',
            } satisfies BackupRestorePreviewItem,
          };
        }

        const newerLiveMatch = credentials.find(
          (c) =>
            (c.id === item.id ||
              (c.title.toLowerCase() === item.payload.title.toLowerCase() &&
                c.username.toLowerCase() ===
                  item.payload.username.toLowerCase())) &&
            Date.parse(c.updatedAt) >= Date.parse(item.updatedAt)
        );
        if (newerLiveMatch) {
          return {
            item,
            preview: {
              id: item.id,
              title: item.payload.title,
              username: item.payload.username,
              category: item.payload.category,
              deletedAt: null,
              status: 'newer-exists',
            } satisfies BackupRestorePreviewItem,
          };
        }

        const deletedAt = deletedTombstones.get(item.id) ?? null;
        if (deletedAt) {
          return {
            item,
            preview: {
              id: item.id,
              title: item.payload.title,
              username: item.payload.username,
              category: item.payload.category,
              deletedAt,
              status: 'previously-deleted',
            } satisfies BackupRestorePreviewItem,
          };
        }

        return {
          item,
          preview: {
            id: item.id,
            title: item.payload.title,
            username: item.payload.username,
            category: item.payload.category,
            deletedAt: null,
            status: 'new',
          } satisfies BackupRestorePreviewItem,
        };
      });

      return { classified, existingIds };
    },
    [user, cloudAdapter, isOnline, credentials, handleDeviceRevoked]
  );

  const previewEncryptedBackup = useCallback(
    async (
      rawBackupJson: string,
      backupMasterPassword: string
    ): Promise<BackupRestorePreview> => {
      const { classified } = await classifyBackupEntries(
        rawBackupJson,
        backupMasterPassword
      );
      return {
        totalEntries: classified.length,
        items: classified.map((c) => c.preview),
      };
    },
    [classifyBackupEntries]
  );

  const importEncryptedBackup = useCallback(
    async (
      rawBackupJson: string,
      backupMasterPassword: string,
      options?: { restoreDeletedIds?: string[] }
    ) => {
      if (!user || !vaultKeyRef.current) {
        throw new Error('Please unlock your vault before restoring a backup.');
      }

      const { classified, existingIds } = await classifyBackupEntries(
        rawBackupJson,
        backupMasterPassword
      );
      const allowedDeletedIds = new Set(options?.restoreDeletedIds ?? []);

      let restoredCount = 0;
      let skippedDuplicates = 0;
      let skippedDeleted = 0;

      for (const { item, preview } of classified) {
        if (
          preview.status === 'duplicate' ||
          preview.status === 'newer-exists'
        ) {
          skippedDuplicates++;
          continue;
        }

        if (
          preview.status === 'previously-deleted' &&
          !allowedDeletedIds.has(item.id)
        ) {
          skippedDeleted++;
          continue;
        }

        // Always allocate a fresh UUID so restored records cannot collide with
        // or resurrect previously deleted tombstones on any device or in the cloud.
        let newId = crypto.randomUUID();
        while (existingIds.has(newId)) {
          newId = crypto.randomUUID();
        }
        existingIds.add(newId);

        const { encryptedPayload, encryptionNonce } =
          await encryptCredentialPayload(
            vaultKeyRef.current,
            user.id,
            newId,
            item.payload
          );

        const now = new Date().toISOString();
        await saveLocalEncryptedEntryAndQueue(
          vaultDb,
          {
            id: newId,
            userId: user.id,
            encryptedPayload,
            encryptionNonce,
            recordVersion: 1,
            baseRemoteVersion: 0,
            createdAt: item.createdAt || now,
            updatedAt: item.updatedAt || now,
            deletedAt: null,
            syncStatus: isOnline ? 'pending' : 'offline',
            lastSyncError: null,
          },
          'upsert'
        );
        restoredCount++;
      }

      await reloadDecryptedCredentials(user.id, vaultKeyRef.current);
      if (cloudAdapter && isOnline && restoredCount > 0) {
        void syncNow();
      }

      announce(
        `Restored ${restoredCount} saved password${restoredCount === 1 ? '' : 's'} from your backup.`,
        { tone: 'success' }
      );

      return { restoredCount, skippedDuplicates, skippedDeleted };
    },
    [
      user,
      classifyBackupEntries,
      isOnline,
      cloudAdapter,
      reloadDecryptedCredentials,
      syncNow,
      announce,
    ]
  );

  const fetchConnectedDevices = useCallback(async (): Promise<
    DeviceSyncRecord[]
  > => {
    if (!user || !cloudAdapter) return [];
    const device = await getOrCreateDeviceState(vaultDb, user.id);
    const deviceAuth: DeviceAuthContext = {
      deviceIdentifier: device.deviceIdentifier,
      deviceToken: device.deviceSecret ?? '',
      deviceName: device.deviceName,
    };
    const rows = await cloudAdapter.fetchDevices(user.id, deviceAuth);
    const current = rows.find(
      (r) => r.device_identifier === device.deviceIdentifier
    );
    if (current?.revoked_at) {
      await handleDeviceRevoked(user.id);
      return [];
    }
    return rows.map(mapRemoteDeviceToLocal);
  }, [user, cloudAdapter, handleDeviceRevoked]);

  const revokeConnectedDevice = useCallback(
    async (deviceId: string) => {
      if (!user || !cloudAdapter) {
        throw new Error('You must be online to remove a device.');
      }
      const device = await getOrCreateDeviceState(vaultDb, user.id);
      const deviceAuth: DeviceAuthContext = {
        deviceIdentifier: device.deviceIdentifier,
        deviceToken: device.deviceSecret ?? '',
        deviceName: device.deviceName,
      };
      try {
        await cloudAdapter.revokeDevice(user.id, deviceId, deviceAuth);
      } catch (err) {
        if (isDeviceRevokedError(err)) {
          await handleDeviceRevoked(user.id);
          return;
        }
        throw err;
      }
      announce('Device removed from your sync list.', { tone: 'info' });
    },
    [user, cloudAdapter, handleDeviceRevoked, announce]
  );

  const value = useMemo<VaultContextValue>(
    () => ({
      vaultMetadata,
      hasVaultSetup: Boolean(vaultMetadata),
      checkingMetadata,
      isUnlocked,
      isOnline,
      isSyncing,
      syncStatus,
      pendingSyncCount,
      conflictCount,
      lastSyncedAt,
      lastSyncError,
      deviceIdentifier,
      deviceName,
      credentials,
      conflictCredentials,
      syncQueueItems,
      preferences,
      lockReason,
      setupMasterPassword,
      unlockVault,
      lockVault,
      verifyMasterPassword,
      changeMasterPassword,
      addCredential,
      updateCredential,
      deleteCredential,
      recordCredentialAccess,
      resolveConflict,
      resolveMetadataConflict,
      resolveIndependentSetupConflict,
      syncNow,
      updatePreferences,
      exportEncryptedBackup,
      previewEncryptedBackup,
      importEncryptedBackup,
      fetchConnectedDevices,
      revokeConnectedDevice,
    }),
    [
      vaultMetadata,
      checkingMetadata,
      isUnlocked,
      isOnline,
      isSyncing,
      syncStatus,
      pendingSyncCount,
      conflictCount,
      lastSyncedAt,
      lastSyncError,
      deviceIdentifier,
      deviceName,
      credentials,
      conflictCredentials,
      syncQueueItems,
      preferences,
      lockReason,
      setupMasterPassword,
      unlockVault,
      lockVault,
      verifyMasterPassword,
      changeMasterPassword,
      addCredential,
      updateCredential,
      deleteCredential,
      recordCredentialAccess,
      resolveConflict,
      resolveMetadataConflict,
      resolveIndependentSetupConflict,
      syncNow,
      updatePreferences,
      exportEncryptedBackup,
      previewEncryptedBackup,
      importEncryptedBackup,
      fetchConnectedDevices,
      revokeConnectedDevice,
    ]
  );

  return (
    <VaultReactContext.Provider value={value}>
      {children}
    </VaultReactContext.Provider>
  );
}
