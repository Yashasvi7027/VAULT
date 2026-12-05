import {
  createContext,
  useCallback,
  useContext,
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
} from '../db/vaultDb';
import { getSupabaseClient } from '../lib/supabase';
import {
  createSupabaseCloudAdapter,
  mapRemoteDeviceToLocal,
  mapRemoteMetadataToLocal,
  resolveEntryConflict,
  runCloudSync,
  type CloudVaultAdapter,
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
import { useAccessibility } from './AccessibilityContext';
import { useAuth } from './AuthContext';

export interface NewCredentialInput {
  title: string;
  url: string;
  username: string;
  password: string;
  category: CredentialPayload['category'];
  notes: string;
}

interface VaultContextValue {
  vaultMetadata: VaultMetadataRecord | null;
  hasVaultSetup: boolean;
  checkingMetadata: boolean;
  isUnlocked: boolean;
  isOnline: boolean;
  isSyncing: boolean;
  syncStatus: SyncStatus;
  pendingSyncCount: number;
  conflictCount: number;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  deviceIdentifier: string | null;
  deviceName: string | null;
  credentials: DecryptedCredential[];
  conflictCredentials: DecryptedCredential[];
  syncQueueItems: SyncQueueItem[];
  preferences: UserPreferences;
  lockReason: string | null;
  setupMasterPassword: (masterPassword: string) => Promise<void>;
  unlockVault: (masterPassword: string) => Promise<void>;
  lockVault: (reason?: string) => void;
  verifyMasterPassword: (masterPassword: string) => Promise<boolean>;
  changeMasterPassword: (
    currentMasterPassword: string,
    newMasterPassword: string
  ) => Promise<void>;
  addCredential: (input: NewCredentialInput) => Promise<DecryptedCredential>;
  updateCredential: (
    id: string,
    input: NewCredentialInput
  ) => Promise<DecryptedCredential>;
  deleteCredential: (id: string) => Promise<void>;
  recordCredentialAccess: (id: string) => Promise<void>;
  resolveConflict: (
    id: string,
    strategy: 'keep-local' | 'keep-remote' | 'keep-both'
  ) => Promise<void>;
  syncNow: () => Promise<void>;
  updatePreferences: (patch: Partial<UserPreferences>) => Promise<void>;
  exportEncryptedBackup: (
    masterPassword: string
  ) => Promise<EncryptedBackupFile>;
  importEncryptedBackup: (
    rawBackupJson: string,
    backupMasterPassword: string
  ) => Promise<{ restoredCount: number; skippedDuplicates: number }>;
  fetchConnectedDevices: () => Promise<DeviceSyncRecord[]>;
  revokeConnectedDevice: (deviceId: string) => Promise<void>;
}

const VaultContext = createContext<VaultContextValue | null>(null);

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

      if (conflicts > 0) setSyncStatus('conflict');
      else if (!navigator.onLine) setSyncStatus('offline');
      else if (queueItems.some((q) => Boolean(q.lastError)))
        setSyncStatus('failed');
      else if (pending > 0) setSyncStatus('pending');
      else setSyncStatus('synced');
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

  // Load user metadata, device state, and preferences when user changes
  useEffect(() => {
    let cancelled = false;

    async function initUserVaultState() {
      if (!user) {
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

      setCheckingMetadata(true);
      try {
        const [device, prefs, localMeta, pending] = await Promise.all([
          getOrCreateDeviceState(vaultDb, user.id),
          getUserPreferences(vaultDb, user.id),
          vaultDb.vaultMetadata.get(user.id),
          getPendingSyncCount(vaultDb, user.id),
        ]);

        if (cancelled) return;
        setDeviceIdentifier(device.deviceIdentifier);
        setDeviceName(device.deviceName);
        setLastSyncedAt(device.lastSyncedAt);
        setLastSyncError(device.lastSyncError);
        setPreferences(prefs);
        setPendingSyncCount(pending);
        setLargeText(prefs.largeTextMode);
        setVoiceGuidance(prefs.voiceEnabled);

        if (localMeta) {
          setVaultMetadata(localMeta);
        } else if (cloudAdapter && navigator.onLine) {
          const remoteMeta = await cloudAdapter.fetchVaultMetadata(user.id);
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
      } catch {
        // Keep existing local state on transient network failures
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
  }, [user, cloudAdapter, setLargeText, setVoiceGuidance]);

  const syncNow = useCallback(async () => {
    if (!user || isSyncingRef.current) return;
    if (!isOnline) {
      setSyncStatus('offline');
      return;
    }
    if (!cloudAdapter) {
      const pending = await getPendingSyncCount(vaultDb, user.id);
      setSyncStatus(pending > 0 ? 'pending' : 'offline');
      return;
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
        lockVault(
          result.errorMessage ??
            'This device was removed from your trusted devices.'
        );
        await logout();
        return;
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
      }
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
    }
  }, [
    user,
    isOnline,
    cloudAdapter,
    lockVault,
    logout,
    reloadDecryptedCredentials,
    announce,
  ]);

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
      vaultKeyRef.current = vaultKey;
      setVaultMetadata(metadata);
      setIsUnlocked(true);
      setLockReason(null);

      if (cloudAdapter && isOnline) {
        try {
          const saved = await cloudAdapter.upsertVaultMetadata(metadata);
          const syncedMeta = mapRemoteMetadataToLocal(saved);
          await vaultDb.vaultMetadata.put(syncedMeta);
          setVaultMetadata(syncedMeta);
        } catch {
          setSyncStatus('pending');
        }
      }

      await reloadDecryptedCredentials(user.id, vaultKey);
      announce('Your VAULT master key has been created and your vault is open.', {
        tone: 'success',
      });
    },
    [user, cloudAdapter, isOnline, reloadDecryptedCredentials, announce]
  );

  const unlockVault = useCallback(
    async (masterPassword: string) => {
      if (!user) {
        throw new Error('Please sign in first.');
      }

      let meta = await vaultDb.vaultMetadata.get(user.id);
      if (cloudAdapter && isOnline) {
        try {
          const remoteMeta = await cloudAdapter.fetchVaultMetadata(user.id);
          if (remoteMeta) {
            const mapped = mapRemoteMetadataToLocal(remoteMeta);
            if (
              !meta ||
              Date.parse(mapped.updatedAt) >= Date.parse(meta.updatedAt)
            ) {
              await vaultDb.vaultMetadata.put(mapped);
              meta = mapped;
            }
          }
        } catch {
          // Fall back to local IndexedDB metadata for offline unlock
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
    [user, cloudAdapter, isOnline, reloadDecryptedCredentials, syncNow, announce]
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
      if (!user || !vaultMetadata) {
        throw new Error('Please unlock your vault first.');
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
          const saved = await cloudAdapter.upsertVaultMetadata(metadata);
          const syncedMeta = mapRemoteMetadataToLocal(saved);
          await vaultDb.vaultMetadata.put(syncedMeta);
          setVaultMetadata(syncedMeta);
        } catch {
          setSyncStatus('pending');
        }
      }
      announce('Your master password has been updated.', { tone: 'success' });
    },
    [user, vaultMetadata, cloudAdapter, isOnline, announce]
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

  const importEncryptedBackup = useCallback(
    async (rawBackupJson: string, backupMasterPassword: string) => {
      if (!user || !vaultKeyRef.current) {
        throw new Error('Please unlock your vault before restoring a backup.');
      }

      const restoredEntries = await restoreEncryptedBackup(
        rawBackupJson,
        backupMasterPassword
      );

      let restoredCount = 0;
      let skippedDuplicates = 0;

      for (const item of restoredEntries) {
        const duplicate = credentials.find(
          (c) =>
            c.title.toLowerCase() === item.payload.title.toLowerCase() &&
            c.username.toLowerCase() === item.payload.username.toLowerCase() &&
            c.password === item.payload.password
        );
        if (duplicate) {
          skippedDuplicates++;
          continue;
        }

        const newId = credentials.some((c) => c.id === item.id)
          ? crypto.randomUUID()
          : item.id;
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
            updatedAt: now,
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

      return { restoredCount, skippedDuplicates };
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

  const fetchConnectedDevices = useCallback(async (): Promise<
    DeviceSyncRecord[]
  > => {
    if (!user || !cloudAdapter) return [];
    const rows = await cloudAdapter.fetchDevices(user.id);
    return rows.map(mapRemoteDeviceToLocal);
  }, [user, cloudAdapter]);

  const revokeConnectedDevice = useCallback(
    async (deviceId: string) => {
      if (!user || !cloudAdapter) {
        throw new Error('You must be online to remove a device.');
      }
      await cloudAdapter.revokeDevice(user.id, deviceId);
      announce('Device removed from your sync list.', { tone: 'info' });
    },
    [user, cloudAdapter, announce]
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
      syncNow,
      updatePreferences,
      exportEncryptedBackup,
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
      syncNow,
      updatePreferences,
      exportEncryptedBackup,
      importEncryptedBackup,
      fetchConnectedDevices,
      revokeConnectedDevice,
    ]
  );

  return (
    <VaultContext.Provider value={value}>{children}</VaultContext.Provider>
  );
}

export function useVault(): VaultContextValue {
  const ctx = useContext(VaultContext);
  if (!ctx) {
    throw new Error('useVault must be used inside VaultProvider');
  }
  return ctx;
}
