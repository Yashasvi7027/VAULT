import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getOrCreateDeviceState,
  type VaultDatabase,
} from '../db/vaultDb';
import type {
  DeviceSyncRecord,
  KdfParameters,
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
  created_at: string;
  updated_at: string;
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

export interface CloudVaultAdapter {
  fetchVaultMetadata(userId: string): Promise<RemoteVaultMetadataRow | null>;
  upsertVaultMetadata(
    metadata: VaultMetadataRecord
  ): Promise<RemoteVaultMetadataRow>;
  fetchAllEntries(userId: string): Promise<RemoteVaultEntryRow[]>;
  syncUpsertEntry(params: {
    id: string;
    userId: string;
    encryptedPayload: string;
    encryptionNonce: string;
    expectedBaseVersion: number;
    newVersion: number;
    deletedAt: string | null;
  }): Promise<{
    status: 'synced' | 'conflict';
    entry: RemoteVaultEntryRow;
  }>;
  upsertDeviceSync(params: {
    userId: string;
    deviceIdentifier: string;
    deviceName: string;
    lastKnownVersion: number;
  }): Promise<RemoteDeviceRow>;
  fetchDevices(userId: string): Promise<RemoteDeviceRow[]>;
  revokeDevice(userId: string, deviceId: string): Promise<void>;
}

export function createSupabaseCloudAdapter(
  supabase: SupabaseClient
): CloudVaultAdapter {
  return {
    async fetchVaultMetadata(userId: string) {
      const { data, error } = await supabase
        .from('vault_metadata')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) throw error;
      return data as RemoteVaultMetadataRow | null;
    },

    async upsertVaultMetadata(metadata: VaultMetadataRecord) {
      const { data, error } = await supabase
        .from('vault_metadata')
        .upsert(
          {
            id: metadata.id,
            user_id: metadata.userId,
            wrapped_vault_key: metadata.wrappedVaultKey,
            key_wrap_nonce: metadata.keyWrapNonce,
            key_derivation_salt: metadata.keyDerivationSalt,
            key_derivation_parameters: metadata.keyDerivationParameters,
            encryption_version: metadata.encryptionVersion,
            updated_at: metadata.updatedAt,
          },
          { onConflict: 'user_id' }
        )
        .select('*')
        .single();

      if (error) throw error;
      return data as RemoteVaultMetadataRow;
    },

    async fetchAllEntries(userId: string) {
      const { data, error } = await supabase
        .from('vault_entries')
        .select('*')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false });

      if (error) throw error;
      return (data ?? []) as RemoteVaultEntryRow[];
    },

    async syncUpsertEntry(params) {
      const { data, error } = await supabase.rpc('sync_upsert_vault_entry', {
        p_id: params.id,
        p_encrypted_payload: params.encryptedPayload,
        p_encryption_nonce: params.encryptionNonce,
        p_expected_base_version: params.expectedBaseVersion,
        p_new_version: params.newVersion,
        p_deleted_at: params.deletedAt,
      });

      if (error) throw error;
      const result = data as {
        status: 'synced' | 'conflict';
        entry: RemoteVaultEntryRow;
      };
      return result;
    },

    async upsertDeviceSync(params) {
      const { data, error } = await supabase
        .from('device_sync_metadata')
        .upsert(
          {
            user_id: params.userId,
            device_identifier: params.deviceIdentifier,
            device_name: params.deviceName,
            last_synced_at: new Date().toISOString(),
            last_known_version: params.lastKnownVersion,
          },
          { onConflict: 'user_id,device_identifier' }
        )
        .select('*')
        .single();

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

    async revokeDevice(userId: string, deviceId: string) {
      const { error } = await supabase
        .from('device_sync_metadata')
        .update({ revoked_at: new Date().toISOString() })
        .eq('id', deviceId)
        .eq('user_id', userId);

      if (error) throw error;
    },
  };
}

export function mapRemoteMetadataToLocal(
  row: RemoteVaultMetadataRow
): VaultMetadataRecord {
  return {
    id: row.id,
    userId: row.user_id,
    wrappedVaultKey: row.wrapped_vault_key,
    keyWrapNonce: row.key_wrap_nonce,
    keyDerivationSalt: row.key_derivation_salt,
    keyDerivationParameters: row.key_derivation_parameters,
    encryptionVersion: row.encryption_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncStatus: 'synced',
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
    return {
      overallStatus: 'offline',
      pushedCount: 0,
      pulledCount: 0,
      conflictCount: await countConflicts(db, userId),
      pendingCount: pendingBefore,
      deviceRevoked: false,
      errorMessage: null,
      syncedAt: null,
    };
  }

  let pushedCount = 0;
  let pulledCount = 0;

  try {
    const deviceState = await getOrCreateDeviceState(db, userId);

    // 1. Check whether this device was revoked from another device
    const remoteDevices = await cloud.fetchDevices(userId);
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
        errorMessage:
          'This device was removed from your trusted devices list. Please sign in again to re-authorize.',
        syncedAt: null,
      };
    }

    // 2. Sync vault_metadata (push if local pending, otherwise pull latest)
    const localMeta = await db.vaultMetadata.get(userId);
    const remoteMeta = await cloud.fetchVaultMetadata(userId);

    if (localMeta && (!remoteMeta || localMeta.syncStatus === 'pending')) {
      const savedMeta = await cloud.upsertVaultMetadata(localMeta);
      await db.vaultMetadata.put(mapRemoteMetadataToLocal(savedMeta));
    } else if (remoteMeta) {
      const remoteUpdatedMs = Date.parse(remoteMeta.updated_at);
      const localUpdatedMs = localMeta ? Date.parse(localMeta.updatedAt) : 0;
      if (!localMeta || remoteUpdatedMs >= localUpdatedMs) {
        await db.vaultMetadata.put(mapRemoteMetadataToLocal(remoteMeta));
      }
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
    const remoteEntries = await cloud.fetchAllEntries(userId);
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
    if (conflictCount > 0) overallStatus = 'conflict';
    else if (itemFailures > 0) overallStatus = 'failed';
    else if (pendingCount > 0) overallStatus = 'pending';

    return {
      overallStatus,
      pushedCount,
      pulledCount,
      conflictCount,
      pendingCount,
      deviceRevoked: false,
      errorMessage: firstItemError,
      syncedAt: itemFailures === 0 ? nowIso : null,
    };
  } catch (err) {
    const message =
      err instanceof Error && err.message
        ? err.message
        : 'Could not complete cloud sync right now. Your changes are safely saved on this device.';

    const pendingCount = await db.syncQueue
      .where('userId')
      .equals(userId)
      .count();
    const conflictCount = await countConflicts(db, userId);

    await db.deviceState
      .where('userId')
      .equals(userId)
      .modify({ lastSyncError: message });

    return {
      overallStatus: isOnline ? 'failed' : 'offline',
      pushedCount,
      pulledCount,
      conflictCount,
      pendingCount,
      deviceRevoked: false,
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
