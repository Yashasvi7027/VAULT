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
  deviceName: string;
  lastKnownVersion: number;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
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
    return existing;
  }

  const state: LocalDeviceState = {
    userId,
    deviceIdentifier: crypto.randomUUID(),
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
