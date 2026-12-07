import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getOrCreateDeviceState,
  type VaultDatabase,
} from '../db/vaultDb';
import type {
  DeviceSyncRecord,
  KdfParameters,
  RemoteVaultMetadataConflictSnapshot,
  SyncStatus,
  VaultMetadataRecord,
} from '../types/vault';

export interface RemoteVaultMetadataRow {
  id: string;
  user_id: string;
  wrapped_vault_key: string;
  key_wrap_nonce: string;
  key_derivation_salt: string;
  key_derivation_parameters: KdfParameters;
  encryption_version: number;
  metadata_version: number;
  created_at: string;
  updated_at: string;
}

export interface MetadataUpsertResult {
  status: 'synced' | 'conflict';
  metadata: RemoteVaultMetadataRow;
}

export interface RemoteVaultEntryRow {
  id: string;
  user_id: string;
  encrypted_payload: string;
  encryption_nonce: string;
  record_version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface RemoteDeviceRow {
  id: string;
  user_id: string;
  device_identifier: string;
  device_name: string;
  last_synced_at: string;
  last_known_version: number;
  revoked_at: string | null;
  created_at: string;
}

export interface DeviceAuthContext {
  deviceIdentifier: string;
  deviceToken: string;
  deviceName?: string;
}

function extractErrorText(err: unknown): { message: string; code: string } {
  if (!err) return { message: '', code: '' };
  if (err instanceof Error) {
    return { message: err.message, code: '' };
  }
  if (typeof err === 'object') {
    const obj = err as { message?: unknown; code?: unknown };
    return {
      message: typeof obj.message === 'string' ? obj.message : String(obj.message ?? ''),
      code: typeof obj.code === 'string' ? obj.code : '',
    };
  }
  return { message: String(err), code: '' };
}

export function isDeviceRevokedError(err: unknown): boolean {
  const { message } = extractErrorText(err);
  if (!message) return false;
  const upper = message.toUpperCase();
  return (
    upper.includes('DEVICE_REVOKED') ||
    upper.includes('DEVICE_AUTH_INVALID') ||
    upper.includes('DEVICE_AUTH_MISSING') ||
    upper.includes('SESSION_AUTH_REQUIRED') ||
    upper.includes('REMOVED FROM YOUR TRUSTED DEVICES')
  );
}

export function isCloudAuthorizationError(err: unknown): boolean {
  if (isDeviceRevokedError(err)) return true;
  const { message, code } = extractErrorText(err);
  const upper = message.toUpperCase();
  return (
    code === '42501' ||
    upper.includes('DEVICE_AUTH_REQUIRED') ||
    upper.includes('DEVICE_NOT_REGISTERED') ||
    upper.includes('AUTHENTICATION REQUIRED') ||
    upper.includes('PERMISSION DENIED')
  );
}

function requireDeviceAuth(deviceAuth?: DeviceAuthContext): DeviceAuthContext {
  if (!deviceAuth?.deviceIdentifier || !deviceAuth?.deviceToken) {
    throw new Error(
      'DEVICE_AUTH_REQUIRED: Active device credentials are required for cloud sync.'
    );
  }
  return deviceAuth;
}

export interface CloudVaultAdapter {
  fetchVaultMetadata(
    userId: string,
    deviceAuth?: DeviceAuthContext
  ): Promise<RemoteVaultMetadataRow | null>;
  upsertVaultMetadata(
    metadata: VaultMetadataRecord,
    deviceAuth?: DeviceAuthContext
  ): Promise<MetadataUpsertResult>;
  fetchAllEntries(
    userId: string,
    deviceAuth?: DeviceAuthContext
  ): Promise<RemoteVaultEntryRow[]>;
  syncUpsertEntry(params: {
    id: string;
    userId: string;
    encryptedPayload: string;
    encryptionNonce: string;
    expectedBaseVersion: number;
    newVersion: number;
    deletedAt: string | null;
    deviceAuth?: DeviceAuthContext;
  }): Promise<{
    status: 'synced' | 'conflict';
    entry: RemoteVaultEntryRow;
  }>;
  upsertDeviceSync(params: {
    userId: string;
    deviceIdentifier: string;
    deviceName: string;
    lastKnownVersion: number;
    deviceToken?: string;
  }): Promise<RemoteDeviceRow>;
  fetchDevices(
    userId: string,
    deviceAuth?: DeviceAuthContext
  ): Promise<RemoteDeviceRow[]>;
  revokeDevice(
    userId: string,
    deviceId: string,
    deviceAuth?: DeviceAuthContext
  ): Promise<void>;
}

export function createSupabaseCloudAdapter(
  supabase: SupabaseClient
): CloudVaultAdapter {
  return {
    async fetchVaultMetadata(_userId: string, deviceAuth?: DeviceAuthContext) {
      const auth = requireDeviceAuth(deviceAuth);
      const { data, error } = await supabase.rpc('sync_fetch_vault_metadata', {
        p_device_identifier: auth.deviceIdentifier,
        p_device_token: auth.deviceToken,
        p_device_name: auth.deviceName ?? 'Web Browser',
      });

      if (error) throw error;
      return (data ?? null) as RemoteVaultMetadataRow | null;
    },

    async upsertVaultMetadata(
      metadata: VaultMetadataRecord,
      deviceAuth?: DeviceAuthContext
    ) {
      const auth = requireDeviceAuth(deviceAuth);
      const { data, error } = await supabase.rpc('sync_upsert_vault_metadata', {
        p_wrapped_vault_key: metadata.wrappedVaultKey,
        p_key_wrap_nonce: metadata.keyWrapNonce,
        p_key_derivation_salt: metadata.keyDerivationSalt,
        p_key_derivation_parameters: metadata.keyDerivationParameters,
        p_encryption_version: metadata.encryptionVersion,
        p_updated_at: metadata.updatedAt,
        p_expected_base_version: metadata.baseRemoteVersion ?? 0,
        p_device_identifier: auth.deviceIdentifier,
        p_device_token: auth.deviceToken,
        p_device_name: auth.deviceName ?? 'Web Browser',
      });

      if (error) throw error;
      return data as MetadataUpsertResult;
    },

    async fetchAllEntries(_userId: string, deviceAuth?: DeviceAuthContext) {
      const auth = requireDeviceAuth(deviceAuth);
      const { data, error } = await supabase.rpc('sync_fetch_vault_entries', {
        p_device_identifier: auth.deviceIdentifier,
        p_device_token: auth.deviceToken,
        p_device_name: auth.deviceName ?? 'Web Browser',
      });

      if (error) throw error;
      return (Array.isArray(data) ? data : []) as RemoteVaultEntryRow[];
    },

    async syncUpsertEntry(params) {
      const auth = requireDeviceAuth(params.deviceAuth);
      const { data, error } = await supabase.rpc('sync_upsert_vault_entry', {
        p_id: params.id,
        p_encrypted_payload: params.encryptedPayload,
        p_encryption_nonce: params.encryptionNonce,
        p_expected_base_version: params.expectedBaseVersion,
        p_new_version: params.newVersion,
        p_deleted_at: params.deletedAt,
        p_device_identifier: auth.deviceIdentifier,
        p_device_token: auth.deviceToken,
        p_device_name: auth.deviceName ?? 'Web Browser',
      });

      if (error) throw error;
      const result = data as {
        status: 'synced' | 'conflict';
        entry: RemoteVaultEntryRow;
      };
      return result;
    },

    async upsertDeviceSync(params) {
      if (!params.deviceToken) {
        throw new Error(
          'DEVICE_AUTH_REQUIRED: Active device token is required to register device sync state.'
        );
      }
      const { data, error } = await supabase.rpc('sync_upsert_device', {
        p_device_identifier: params.deviceIdentifier,
        p_device_name: params.deviceName,
        p_last_known_version: params.lastKnownVersion,
        p_device_token: params.deviceToken,
      });

      if (error) throw error;
      return data as RemoteDeviceRow;
    },

    async fetchDevices(userId: string) {
      const { data, error } = await supabase
        .from('device_sync_metadata')
        .select('*')
        .eq('user_id', userId)
        .order('last_synced_at', { ascending: false });

      if (error) throw error;
      return (data ?? []) as RemoteDeviceRow[];
    },

    async revokeDevice(
      _userId: string,
      deviceId: string,
      deviceAuth?: DeviceAuthContext
    ) {
      const auth = requireDeviceAuth(deviceAuth);
      const { error } = await supabase.rpc('revoke_vault_device', {
        p_device_id: deviceId,
        p_caller_device_identifier: auth.deviceIdentifier,
        p_caller_device_token: auth.deviceToken,
        p_caller_device_name: auth.deviceName ?? 'Web Browser',
      });

      if (error) throw error;
    },
  };
}

export function mapRemoteMetadataToLocal(
  row: RemoteVaultMetadataRow
): VaultMetadataRecord {
  const version = row.metadata_version ?? 1;
  return {
    id: row.id,
    userId: row.user_id,
    wrappedVaultKey: row.wrapped_vault_key,
    keyWrapNonce: row.key_wrap_nonce,
    keyDerivationSalt: row.key_derivation_salt,
    keyDerivationParameters: row.key_derivation_parameters,
    encryptionVersion: row.encryption_version,
    metadataVersion: version,
    baseRemoteVersion: version,
    conflictRemoteMetadata: null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncStatus: 'synced',
  };
}

export function toConflictMetadataSnapshot(
  row: RemoteVaultMetadataRow
): RemoteVaultMetadataConflictSnapshot {
  return {
    wrappedVaultKey: row.wrapped_vault_key,
    keyWrapNonce: row.key_wrap_nonce,
    keyDerivationSalt: row.key_derivation_salt,
    keyDerivationParameters: row.key_derivation_parameters,
    encryptionVersion: row.encryption_version,
    metadataVersion: row.metadata_version ?? 1,
    updatedAt: row.updated_at,
  };
}

export function mapRemoteDeviceToLocal(row: RemoteDeviceRow): DeviceSyncRecord {
  return {
    id: row.id,
    userId: row.user_id,
    deviceIdentifier: row.device_identifier,
    deviceName: row.device_name,
    lastSyncedAt: row.last_synced_at,
    lastKnownVersion: row.last_known_version,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

export interface SyncRunResult {
  overallStatus: SyncStatus;
  pushedCount: number;
  pulledCount: number;
  conflictCount: number;
  pendingCount: number;
  deviceRevoked: boolean;
  metadataConflict: boolean;
  metadataUpdatedFromCloud?: boolean;
  errorMessage: string | null;
  syncedAt: string | null;
}

/**
 * Synchronizes local IndexedDB vault metadata and encrypted entries with the cloud.
 * - Never discards unsynced local changes.
 * - Detects concurrent edits across devices via record_version comparison.
 * - Propagates tombstone deletions reliably.
 */
export async function runCloudSync(
  db: VaultDatabase,
  cloud: CloudVaultAdapter,
  userId: string,
  isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true
): Promise<SyncRunResult> {
  const pendingBefore = await db.syncQueue
    .where('userId')
    .equals(userId)
    .count();

  if (!isOnline) {
    const localMeta = await db.vaultMetadata.get(userId);
    return {
      overallStatus: 'offline',
      pushedCount: 0,
      pulledCount: 0,
      conflictCount: await countConflicts(db, userId),
      pendingCount: pendingBefore,
      deviceRevoked: false,
      metadataConflict: localMeta?.syncStatus === 'conflict',
      errorMessage: null,
      syncedAt: null,
    };
  }

  let pushedCount = 0;
  let pulledCount = 0;

  try {
    const deviceState = await getOrCreateDeviceState(db, userId);
    const deviceAuth: DeviceAuthContext = {
      deviceIdentifier: deviceState.deviceIdentifier,
      deviceToken: deviceState.deviceSecret ?? '',
      deviceName: deviceState.deviceName,
    };

    // 1. Check whether this device was revoked from another device
    const remoteDevices = await cloud.fetchDevices(userId, deviceAuth);
    const thisRemoteDevice = remoteDevices.find(
      (d) => d.device_identifier === deviceState.deviceIdentifier
    );
    if (thisRemoteDevice?.revoked_at) {
      return {
        overallStatus: 'failed',
        pushedCount: 0,
        pulledCount: 0,
        conflictCount: await countConflicts(db, userId),
        pendingCount: pendingBefore,
        deviceRevoked: true,
        metadataConflict: false,
        errorMessage:
          'This device was removed from your trusted devices list. Please sign in again to re-authorize.',
        syncedAt: null,
      };
    }

    // 1b. Register device on first sync and verify server-side authorization
    // before reading or writing any encrypted vault data.
    if (!thisRemoteDevice) {
      const registered = await cloud.upsertDeviceSync({
        userId,
        deviceIdentifier: deviceState.deviceIdentifier,
        deviceName: deviceState.deviceName,
        lastKnownVersion: deviceState.lastKnownVersion,
        deviceToken: deviceAuth.deviceToken,
      });
      if (registered.revoked_at) {
        return {
          overallStatus: 'failed',
          pushedCount: 0,
          pulledCount: 0,
          conflictCount: await countConflicts(db, userId),
          pendingCount: pendingBefore,
          deviceRevoked: true,
          metadataConflict: false,
          errorMessage:
            'This device was removed from your trusted devices list. Please sign in again to re-authorize.',
          syncedAt: null,
        };
      }
    }

    // 2. Sync vault_metadata using authoritative metadata_version ordering (never timestamps)
    let metadataConflict = false;
    let metadataUpdatedFromCloud = false;
    const localMeta = await db.vaultMetadata.get(userId);
    const remoteMeta = await cloud.fetchVaultMetadata(userId, deviceAuth);

    if (localMeta && localMeta.syncStatus === 'conflict') {
      metadataConflict = true;
      if (
        remoteMeta &&
        (remoteMeta.metadata_version ?? 1) >
          (localMeta.conflictRemoteMetadata?.metadataVersion ?? 0)
      ) {
        await db.vaultMetadata.put({
          ...localMeta,
          conflictRemoteMetadata: toConflictMetadataSnapshot(remoteMeta),
        });
      }
    } else if (
      localMeta &&
      (!remoteMeta ||
        (localMeta.syncStatus !== 'synced' &&
          localMeta.syncStatus !== 'conflict'))
    ) {
      const expectedBase = localMeta.baseRemoteVersion ?? 0;
      if (remoteMeta && (remoteMeta.metadata_version ?? 1) !== expectedBase) {
        metadataConflict = true;
        await db.vaultMetadata.put({
          ...localMeta,
          syncStatus: 'conflict',
          conflictRemoteMetadata: toConflictMetadataSnapshot(remoteMeta),
        });
      } else {
        const upsertResult = await cloud.upsertVaultMetadata(
          localMeta,
          deviceAuth
        );
        if (upsertResult.status === 'synced') {
          await db.vaultMetadata.put(
            mapRemoteMetadataToLocal(upsertResult.metadata)
          );
        } else {
          metadataConflict = true;
          await db.vaultMetadata.put({
            ...localMeta,
            syncStatus: 'conflict',
            conflictRemoteMetadata: toConflictMetadataSnapshot(
              upsertResult.metadata
            ),
          });
        }
      }
    } else if (remoteMeta) {
      const remoteVersion = remoteMeta.metadata_version ?? 1;
      const localVersion = localMeta?.metadataVersion ?? 0;
      if (!localMeta || remoteVersion > localVersion) {
        if (localMeta && remoteVersion > localVersion) {
          metadataUpdatedFromCloud = true;
        }
        await db.vaultMetadata.put(mapRemoteMetadataToLocal(remoteMeta));
      }
    }

    // Never mix entries across independently initialized vaults with different VEKs
    const currentMetaAfterStep2 = await db.vaultMetadata.get(userId);
    if (
      currentMetaAfterStep2?.syncStatus === 'conflict' &&
      (currentMetaAfterStep2.baseRemoteVersion ?? 0) === 0
    ) {
      return {
        overallStatus: 'conflict',
        pushedCount: 0,
        pulledCount: 0,
        conflictCount: await countConflicts(db, userId),
        pendingCount: pendingBefore,
        deviceRevoked: false,
        metadataConflict: true,
        errorMessage:
          'Two separate vaults were created offline with different encryption keys. Please review recovery in Sync Status before syncing entries.',
        syncedAt: null,
      };
    }

    // 3. Push queued local mutations (ordered oldest first)
    const queueItems = await db.syncQueue
      .where('userId')
      .equals(userId)
      .sortBy('queuedAt');

    let itemFailures = 0;
    let firstItemError: string | null = null;

    for (const item of queueItems) {
      const localEntry = await db.vaultEntries.get(item.entryId);
      if (!localEntry) {
        if (item.id !== undefined) await db.syncQueue.delete(item.id);
        continue;
      }

      try {
        const result = await cloud.syncUpsertEntry({
          id: localEntry.id,
          userId,
          encryptedPayload: localEntry.encryptedPayload,
          encryptionNonce: localEntry.encryptionNonce,
          expectedBaseVersion: item.baseRemoteVersion,
          newVersion: localEntry.recordVersion,
          deletedAt: localEntry.deletedAt,
          deviceAuth,
        });

        if (result.status === 'synced') {
          await db.vaultEntries.update(localEntry.id, {
            recordVersion: result.entry.record_version,
            baseRemoteVersion: result.entry.record_version,
            updatedAt: result.entry.updated_at,
            deletedAt: result.entry.deleted_at,
            syncStatus: 'synced',
            lastSyncError: null,
            conflictRemotePayload: null,
            conflictRemoteNonce: null,
            conflictRemoteVersion: null,
            conflictRemoteUpdatedAt: null,
            conflictRemoteDeletedAt: null,
          });
          if (item.id !== undefined) {
            await db.syncQueue.delete(item.id);
          }
          pushedCount++;
        } else {
          // Optimistic lock conflict: store remote snapshot without overwriting local edit
          await db.vaultEntries.update(localEntry.id, {
            syncStatus: 'conflict',
            lastSyncError:
              'This password was changed on another device before this change was uploaded.',
            conflictRemotePayload: result.entry.encrypted_payload,
            conflictRemoteNonce: result.entry.encryption_nonce,
            conflictRemoteVersion: result.entry.record_version,
            conflictRemoteUpdatedAt: result.entry.updated_at,
            conflictRemoteDeletedAt: result.entry.deleted_at,
          });
          if (item.id !== undefined) {
            await db.syncQueue.delete(item.id);
          }
        }
      } catch (itemErr) {
        if (isDeviceRevokedError(itemErr)) {
          throw itemErr;
        }
        itemFailures++;
        const itemMessage =
          itemErr instanceof Error && itemErr.message
            ? itemErr.message
            : 'Could not upload this item to the cloud right now.';
        if (!firstItemError) {
          firstItemError = itemMessage;
        }
        if (item.id !== undefined) {
          await db.syncQueue.update(item.id, {
            retryCount: (item.retryCount ?? 0) + 1,
            lastError: itemMessage,
          });
        }
        await db.vaultEntries.update(localEntry.id, {
          syncStatus: 'failed',
          lastSyncError: itemMessage,
        });
      }
    }

    // 4. Pull remote entries & merge safely
    const remoteEntries = await cloud.fetchAllEntries(userId, deviceAuth);
    const remainingQueue = await db.syncQueue
      .where('userId')
      .equals(userId)
      .toArray();
    const queuedIds = new Set(remainingQueue.map((q) => q.entryId));

    let maxKnownVersion = deviceState.lastKnownVersion;

    for (const remote of remoteEntries) {
      if (remote.record_version > maxKnownVersion) {
        maxKnownVersion = remote.record_version;
      }

      const local = await db.vaultEntries.get(remote.id);

      if (!local) {
        await db.vaultEntries.put({
          id: remote.id,
          userId: remote.user_id,
          encryptedPayload: remote.encrypted_payload,
          encryptionNonce: remote.encryption_nonce,
          recordVersion: remote.record_version,
          baseRemoteVersion: remote.record_version,
          createdAt: remote.created_at,
          updatedAt: remote.updated_at,
          deletedAt: remote.deleted_at,
          syncStatus: 'synced',
          lastSyncError: null,
        });
        pulledCount++;
        continue;
      }

      if (local.syncStatus === 'conflict') {
        // Refresh remote conflict snapshot if cloud moved further ahead
        if (
          remote.record_version > (local.conflictRemoteVersion ?? 0)
        ) {
          await db.vaultEntries.update(local.id, {
            conflictRemotePayload: remote.encrypted_payload,
            conflictRemoteNonce: remote.encryption_nonce,
            conflictRemoteVersion: remote.record_version,
            conflictRemoteUpdatedAt: remote.updated_at,
            conflictRemoteDeletedAt: remote.deleted_at,
          });
        }
        continue;
      }

      if (queuedIds.has(local.id) || local.syncStatus === 'pending') {
        if (remote.record_version > local.baseRemoteVersion) {
          await db.vaultEntries.update(local.id, {
            syncStatus: 'conflict',
            lastSyncError:
              'This password was changed on another device while you were offline.',
            conflictRemotePayload: remote.encrypted_payload,
            conflictRemoteNonce: remote.encryption_nonce,
            conflictRemoteVersion: remote.record_version,
            conflictRemoteUpdatedAt: remote.updated_at,
            conflictRemoteDeletedAt: remote.deleted_at,
          });
          await db.syncQueue
            .where('entryId')
            .equals(local.id)
            .filter((q) => q.userId === userId)
            .delete();
        }
        continue;
      }

      // Local entry has no pending edits: accept newer cloud version or tombstone
      if (
        remote.record_version > local.recordVersion ||
        remote.deleted_at !== local.deletedAt ||
        remote.encrypted_payload !== local.encryptedPayload
      ) {
        await db.vaultEntries.put({
          id: remote.id,
          userId: remote.user_id,
          encryptedPayload: remote.encrypted_payload,
          encryptionNonce: remote.encryption_nonce,
          recordVersion: remote.record_version,
          baseRemoteVersion: remote.record_version,
          createdAt: remote.created_at,
          updatedAt: remote.updated_at,
          deletedAt: remote.deleted_at,
          syncStatus: 'synced',
          lastSyncError: null,
        });
        pulledCount++;
      }
    }

    // 5. Update device sync metadata in cloud and locally
    const nowIso = new Date().toISOString();
    await cloud.upsertDeviceSync({
      userId,
      deviceIdentifier: deviceState.deviceIdentifier,
      deviceName: deviceState.deviceName,
      lastKnownVersion: maxKnownVersion,
      deviceToken: deviceAuth.deviceToken,
    });

    await db.deviceState.update(userId, {
      lastKnownVersion: maxKnownVersion,
      lastSyncedAt: nowIso,
      lastSyncError: null,
    });

    const conflictCount = await countConflicts(db, userId);
    const pendingCount = await db.syncQueue
      .where('userId')
      .equals(userId)
      .count();

    let overallStatus: SyncStatus = 'synced';
    if (conflictCount > 0 || metadataConflict) overallStatus = 'conflict';
    else if (itemFailures > 0) overallStatus = 'failed';
    else if (pendingCount > 0) overallStatus = 'pending';

    return {
      overallStatus,
      pushedCount,
      pulledCount,
      conflictCount,
      pendingCount,
      deviceRevoked: false,
      metadataConflict,
      metadataUpdatedFromCloud,
      errorMessage: firstItemError,
      syncedAt: itemFailures === 0 ? nowIso : null,
    };
  } catch (err) {
    const revoked = isDeviceRevokedError(err);
    const rawMessage =
      err instanceof Error && err.message
        ? err.message
        : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : '';
    const message = revoked
      ? 'This device was removed from your trusted devices list. Please sign in again to re-authorize.'
      : rawMessage ||
        'Could not complete cloud sync right now. Your changes are safely saved on this device.';

    const pendingCount = await db.syncQueue
      .where('userId')
      .equals(userId)
      .count();
    const conflictCount = await countConflicts(db, userId);

    if (!revoked) {
      await db.deviceState
        .where('userId')
        .equals(userId)
        .modify({ lastSyncError: message });
    }

    return {
      overallStatus: revoked ? 'failed' : isOnline ? 'failed' : 'offline',
      pushedCount,
      pulledCount,
      conflictCount,
      pendingCount,
      deviceRevoked: revoked,
      metadataConflict: false,
      errorMessage: message,
      syncedAt: null,
    };
  }
}

async function countConflicts(
  db: VaultDatabase,
  userId: string
): Promise<number> {
  return db.vaultEntries
    .where('userId')
    .equals(userId)
    .filter((entry) => entry.syncStatus === 'conflict')
    .count();
}

export async function resolveEntryConflict(
  db: VaultDatabase,
  userId: string,
  entryId: string,
  strategy: 'keep-local' | 'keep-remote' | 'keep-both',
  duplicateLocalEncrypted?: {
    id: string;
    encryptedPayload: string;
    encryptionNonce: string;
    createdAt: string;
    updatedAt: string;
  }
): Promise<void> {
  const entry = await db.vaultEntries.get(entryId);
  if (!entry || entry.userId !== userId || entry.syncStatus !== 'conflict') {
    throw new Error('This conflict could not be found or was already resolved.');
  }

  const remoteVersion = entry.conflictRemoteVersion ?? entry.recordVersion;
  const remotePayload = entry.conflictRemotePayload ?? entry.encryptedPayload;
  const remoteNonce = entry.conflictRemoteNonce ?? entry.encryptionNonce;
  const remoteUpdatedAt = entry.conflictRemoteUpdatedAt ?? entry.updatedAt;
  const remoteDeletedAt = entry.conflictRemoteDeletedAt ?? null;

  await db.transaction('rw', db.vaultEntries, db.syncQueue, async () => {
    if (strategy === 'keep-local') {
      await db.vaultEntries.update(entryId, {
        baseRemoteVersion: remoteVersion,
        recordVersion: remoteVersion + 1,
        syncStatus: 'pending',
        lastSyncError: null,
        conflictRemotePayload: null,
        conflictRemoteNonce: null,
        conflictRemoteVersion: null,
        conflictRemoteUpdatedAt: null,
        conflictRemoteDeletedAt: null,
      });

      await db.syncQueue.add({
        entryId,
        userId,
        operation: entry.deletedAt ? 'delete' : 'upsert',
        baseRemoteVersion: remoteVersion,
        queuedAt: new Date().toISOString(),
        retryCount: 0,
        lastError: null,
      });
    } else if (strategy === 'keep-remote') {
      await db.vaultEntries.update(entryId, {
        encryptedPayload: remotePayload,
        encryptionNonce: remoteNonce,
        recordVersion: remoteVersion,
        baseRemoteVersion: remoteVersion,
        updatedAt: remoteUpdatedAt,
        deletedAt: remoteDeletedAt,
        syncStatus: 'synced',
        lastSyncError: null,
        conflictRemotePayload: null,
        conflictRemoteNonce: null,
        conflictRemoteVersion: null,
        conflictRemoteUpdatedAt: null,
        conflictRemoteDeletedAt: null,
      });
    } else {
      // keep-both: restore remote on original ID, and save local copy under a brand-new ID
      if (!duplicateLocalEncrypted) {
        throw new Error(
          'Unable to create a duplicate entry while keeping both versions.'
        );
      }

      await db.vaultEntries.update(entryId, {
        encryptedPayload: remotePayload,
        encryptionNonce: remoteNonce,
        recordVersion: remoteVersion,
        baseRemoteVersion: remoteVersion,
        updatedAt: remoteUpdatedAt,
        deletedAt: remoteDeletedAt,
        syncStatus: 'synced',
        lastSyncError: null,
        conflictRemotePayload: null,
        conflictRemoteNonce: null,
        conflictRemoteVersion: null,
        conflictRemoteUpdatedAt: null,
        conflictRemoteDeletedAt: null,
      });

      await db.vaultEntries.put({
        id: duplicateLocalEncrypted.id,
        userId,
        encryptedPayload: duplicateLocalEncrypted.encryptedPayload,
        encryptionNonce: duplicateLocalEncrypted.encryptionNonce,
        recordVersion: 1,
        baseRemoteVersion: 0,
        createdAt: duplicateLocalEncrypted.createdAt,
        updatedAt: duplicateLocalEncrypted.updatedAt,
        deletedAt: null,
        syncStatus: 'pending',
        lastSyncError: null,
      });

      await db.syncQueue.add({
        entryId: duplicateLocalEncrypted.id,
        userId,
        operation: 'upsert',
        baseRemoteVersion: 0,
        queuedAt: new Date().toISOString(),
        retryCount: 0,
        lastError: null,
      });
    }
  });
}
