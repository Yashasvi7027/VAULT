import Dexie, { type Table } from 'dexie';
import type {
  LocalEncryptedEntry,
  SyncQueueItem,
  UserPreferences,
  VaultMetadataRecord,
} from '../types/vault';

export interface LocalDeviceState {
  userId: string;
  deviceIdentifier: string;
  deviceSecret?: string;
  deviceName: string;
  lastKnownVersion: number;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
}

function generateDeviceSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface EntryUsageStat {
  entryId: string;
  userId: string;
  accessCount: number;
  lastAccessedAt: string | null;
}

export class VaultDatabase extends Dexie {
  vaultEntries!: Table<LocalEncryptedEntry, string>;
  syncQueue!: Table<SyncQueueItem, number>;
  vaultMetadata!: Table<VaultMetadataRecord, string>;
  deviceState!: Table<LocalDeviceState, string>;
  userPreferences!: Table<UserPreferences, string>;
  entryUsageStats!: Table<EntryUsageStat, string>;

  constructor(name = 'vault_secure_local_db') {
    super(name);
    this.version(1).stores({
      vaultEntries: '&id, userId, updatedAt, syncStatus, deletedAt',
      syncQueue: '++id, entryId, userId, queuedAt',
      vaultMetadata: '&userId, id',
      deviceState: '&userId, deviceIdentifier',
      userPreferences: '&userId',
    });
    this.version(2).stores({
      vaultEntries: '&id, userId, updatedAt, syncStatus, deletedAt',
      syncQueue: '++id, entryId, userId, queuedAt',
      vaultMetadata: '&userId, id',
      deviceState: '&userId, deviceIdentifier',
      userPreferences: '&userId',
      entryUsageStats: '&entryId, userId',
    });
    this.version(3)
      .stores({
        vaultEntries: '&id, userId, updatedAt, syncStatus, deletedAt',
        syncQueue: '++id, entryId, userId, queuedAt',
        vaultMetadata: '&userId, id',
        deviceState: '&userId, deviceIdentifier',
        userPreferences: '&userId',
        entryUsageStats: '&entryId, userId',
      })
      .upgrade((tx) =>
        tx
          .table<VaultMetadataRecord>('vaultMetadata')
          .toCollection()
          .modify((meta) => {
            meta.metadataVersion = meta.metadataVersion ?? 1;
            meta.baseRemoteVersion =
              meta.baseRemoteVersion ??
              (meta.syncStatus === 'synced' ? meta.metadataVersion : 0);
            meta.conflictRemoteMetadata = meta.conflictRemoteMetadata ?? null;
          })
      );
  }
}

export const vaultDb = new VaultDatabase();

export function createDefaultPreferences(userId: string): UserPreferences {
  return {
    userId,
    autoLockMinutes: 10,
    clipboardClearSeconds: 30,
    voiceEnabled: false,
    largeTextMode: false,
    onboardingCompleted: false,
    biometricEnabled: false,
    biometricCredentialId: null,
  };
}

export async function getOrCreateDeviceState(
  db: VaultDatabase,
  userId: string
): Promise<LocalDeviceState> {
  const existing = await db.deviceState.get(userId);
  if (existing) {
    if (!existing.deviceSecret) {
      const updated: LocalDeviceState = {
        ...existing,
        deviceSecret: generateDeviceSecret(),
      };
      await db.deviceState.put(updated);
      return updated;
    }
    return existing;
  }

  const state: LocalDeviceState = {
    userId,
    deviceIdentifier: crypto.randomUUID(),
    deviceSecret: generateDeviceSecret(),
    deviceName: detectFriendlyDeviceName(),
    lastKnownVersion: 0,
    lastSyncedAt: null,
    lastSyncError: null,
  };
  await db.deviceState.put(state);
  return state;
}

function detectFriendlyDeviceName(): string {
  if (typeof navigator === 'undefined') {
    return 'Web Browser';
  }
  const ua = navigator.userAgent;
  let os = 'Computer';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android Device';
  else if (/Mac/i.test(ua)) os = 'Mac';
  else if (/Win/i.test(ua)) os = 'Windows PC';
  else if (/Linux/i.test(ua)) os = 'Linux PC';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return `${os} (${browser})`;
}

export async function getUserPreferences(
  db: VaultDatabase,
  userId: string
): Promise<UserPreferences> {
  const existing = await db.userPreferences.get(userId);
  if (existing) {
    return existing;
  }
  const defaults = createDefaultPreferences(userId);
  await db.userPreferences.put(defaults);
  return defaults;
}

export async function saveUserPreferences(
  db: VaultDatabase,
  prefs: UserPreferences
): Promise<void> {
  await db.userPreferences.put(prefs);
}

/**
 * Persists an encrypted credential entry locally and queues a coalesced sync operation.
 * Preserves baseRemoteVersion across multiple offline edits until synced.
 */
export async function saveLocalEncryptedEntryAndQueue(
  db: VaultDatabase,
  entry: LocalEncryptedEntry,
  operation: 'upsert' | 'delete'
): Promise<void> {
  await db.transaction('rw', db.vaultEntries, db.syncQueue, async () => {
    await db.vaultEntries.put(entry);

    const existingQueueItems = await db.syncQueue
      .where('entryId')
      .equals(entry.id)
      .filter((item) => item.userId === entry.userId)
      .toArray();

    const now = new Date().toISOString();
    if (existingQueueItems.length > 0) {
      const primary = existingQueueItems[0];
      await db.syncQueue.update(primary.id!, {
        operation,
        queuedAt: now,
        lastError: null,
      });
      for (let i = 1; i < existingQueueItems.length; i++) {
        await db.syncQueue.delete(existingQueueItems[i].id!);
      }
    } else {
      await db.syncQueue.add({
        entryId: entry.id,
        userId: entry.userId,
        operation,
        baseRemoteVersion: entry.baseRemoteVersion,
        queuedAt: now,
        retryCount: 0,
        lastError: null,
      });
    }
  });
}

export interface PreparedIndependentMergeEntry {
  replaceFromId: string;
  entry: LocalEncryptedEntry;
}

/**
 * Atomically commits the prepared independent-setup merge after all crypto
 * operations and cloud fetches have completed in memory.
 */
export async function commitIndependentSetupMerge(
  db: VaultDatabase,
  params: {
    userId: string;
    remoteMetadata: VaultMetadataRecord;
    preparedEntries: PreparedIndependentMergeEntry[];
    tombstoneIdsToPurge: string[];
  }
): Promise<void> {
  const now = new Date().toISOString();
  await db.transaction(
    'rw',
    [db.vaultMetadata, db.vaultEntries, db.syncQueue, db.entryUsageStats],
    async () => {
      for (const tombstoneId of params.tombstoneIdsToPurge) {
        await db.vaultEntries.delete(tombstoneId);
        await db.entryUsageStats.delete(tombstoneId);
        await db.syncQueue
          .where('entryId')
          .equals(tombstoneId)
          .filter((item) => item.userId === params.userId)
          .delete();
      }

      for (const { replaceFromId, entry } of params.preparedEntries) {
        if (replaceFromId !== entry.id) {
          const oldStat = await db.entryUsageStats.get(replaceFromId);
          if (oldStat) {
            await db.entryUsageStats.put({ ...oldStat, entryId: entry.id });
            await db.entryUsageStats.delete(replaceFromId);
          }
          await db.vaultEntries.delete(replaceFromId);
          await db.syncQueue
            .where('entryId')
            .equals(replaceFromId)
            .filter((item) => item.userId === params.userId)
            .delete();
        }

        await db.syncQueue
          .where('entryId')
          .equals(entry.id)
          .filter((item) => item.userId === params.userId)
          .delete();

        await db.vaultEntries.put(entry);
        await db.syncQueue.add({
          entryId: entry.id,
          userId: params.userId,
          operation: 'upsert',
          baseRemoteVersion: 0,
          queuedAt: now,
          retryCount: 0,
          lastError: null,
        });
      }

      await db.vaultMetadata.put(params.remoteMetadata);
    }
  );
}

export async function getLocalEntriesForUser(
  db: VaultDatabase,
  userId: string,
  includeDeleted = false
): Promise<LocalEncryptedEntry[]> {
  const rows = await db.vaultEntries.where('userId').equals(userId).toArray();
  return includeDeleted ? rows : rows.filter((row) => row.deletedAt === null);
}

/**
 * Returns active entries AND any deleted entries that currently have an unresolved
 * sync conflict so delete-vs-edit conflicts remain visible to the user.
 */
export async function getActiveOrConflictedEntriesForUser(
  db: VaultDatabase,
  userId: string
): Promise<LocalEncryptedEntry[]> {
  const rows = await db.vaultEntries.where('userId').equals(userId).toArray();
  return rows.filter(
    (row) => row.deletedAt === null || row.syncStatus === 'conflict'
  );
}

export async function getPendingSyncCount(
  db: VaultDatabase,
  userId: string
): Promise<number> {
  return db.syncQueue.where('userId').equals(userId).count();
}

export async function getSyncQueueForUser(
  db: VaultDatabase,
  userId: string
): Promise<SyncQueueItem[]> {
  return db.syncQueue.where('userId').equals(userId).sortBy('queuedAt');
}

export async function incrementEntryUsageStat(
  db: VaultDatabase,
  userId: string,
  entryId: string
): Promise<EntryUsageStat> {
  const existing = await db.entryUsageStats.get(entryId);
  const updated: EntryUsageStat = {
    entryId,
    userId,
    accessCount: (existing?.accessCount ?? 0) + 1,
    lastAccessedAt: new Date().toISOString(),
  };
  await db.entryUsageStats.put(updated);
  return updated;
}

export async function getUsageStatsForUser(
  db: VaultDatabase,
  userId: string
): Promise<Map<string, EntryUsageStat>> {
  const rows = await db.entryUsageStats.where('userId').equals(userId).toArray();
  const map = new Map<string, EntryUsageStat>();
  for (const row of rows) {
    map.set(row.entryId, row);
  }
  return map;
}
