import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import {
  createVaultKeyBundle,
  decryptCredentialPayload,
  encryptCredentialPayload,
  rewrapVaultKey,
  unlockVaultKey,
} from '../crypto/vaultCrypto';
import {
  getLocalEntriesForUser,
  saveLocalEncryptedEntryAndQueue,
  VaultDatabase,
} from '../db/vaultDb';
import {
  mapRemoteMetadataToLocal,
  resolveEntryConflict,
  runCloudSync,
  type CloudVaultAdapter,
  type MetadataUpsertResult,
  type RemoteDeviceRow,
  type RemoteVaultEntryRow,
  type RemoteVaultMetadataRow,
} from '../sync/syncEngine';
import type { KdfParameters, VaultMetadataRecord } from '../types/vault';

const FAST_TEST_KDF: KdfParameters = {
  algorithm: 'argon2id',
  memoryKiB: 1024,
  iterations: 1,
  parallelism: 1,
  hashLength: 32,
};

/**
 * Simulated Supabase backend enforcing user ownership & atomic optimistic concurrency
 * matching supabase/migrations/001_initial_schema.sql.
 */
class InMemorySupabaseCloud implements CloudVaultAdapter {
  metadataByUser = new Map<string, RemoteVaultMetadataRow>();
  entries = new Map<string, RemoteVaultEntryRow>();
  devices = new Map<string, RemoteDeviceRow>();

  async fetchVaultMetadata(
    userId: string
  ): Promise<RemoteVaultMetadataRow | null> {
    return this.metadataByUser.get(userId) ?? null;
  }

  async upsertVaultMetadata(
    metadata: VaultMetadataRecord
  ): Promise<MetadataUpsertResult> {
    const existing = this.metadataByUser.get(metadata.userId);
    const expectedBase = metadata.baseRemoteVersion ?? 0;

    if (!existing) {
      if (expectedBase !== 0) {
        throw new Error(
          'METADATA_VERSION_INVALID: Initial vault setup requires expected base version 0.'
        );
      }
      const created: RemoteVaultMetadataRow = {
        id: metadata.id,
        user_id: metadata.userId,
        wrapped_vault_key: metadata.wrappedVaultKey,
        key_wrap_nonce: metadata.keyWrapNonce,
        key_derivation_salt: metadata.keyDerivationSalt,
        key_derivation_parameters: metadata.keyDerivationParameters,
        encryption_version: metadata.encryptionVersion,
        metadata_version: 1,
        created_at: metadata.createdAt,
        updated_at: metadata.updatedAt,
      };
      this.metadataByUser.set(metadata.userId, created);
      return { status: 'synced', metadata: created };
    }

    // Exact equality check matching 003_vault_metadata_optimistic_concurrency.sql
    if (expectedBase !== existing.metadata_version) {
      return { status: 'conflict', metadata: existing };
    }

    const updated: RemoteVaultMetadataRow = {
      ...existing,
      wrapped_vault_key: metadata.wrappedVaultKey,
      key_wrap_nonce: metadata.keyWrapNonce,
      key_derivation_salt: metadata.keyDerivationSalt,
      key_derivation_parameters: metadata.keyDerivationParameters,
      encryption_version: metadata.encryptionVersion,
      metadata_version: existing.metadata_version + 1,
      updated_at: metadata.updatedAt,
    };
    this.metadataByUser.set(metadata.userId, updated);
    return { status: 'synced', metadata: updated };
  }

  async fetchAllEntries(userId: string): Promise<RemoteVaultEntryRow[]> {
    return Array.from(this.entries.values()).filter(
      (e) => e.user_id === userId
    );
  }

  async syncUpsertEntry(params: {
    id: string;
    userId: string;
    encryptedPayload: string;
    encryptionNonce: string;
    expectedBaseVersion: number;
    newVersion: number;
    deletedAt: string | null;
  }): Promise<{ status: 'synced' | 'conflict'; entry: RemoteVaultEntryRow }> {
    const existing = this.entries.get(params.id);
    const now = new Date().toISOString();

    if (!existing) {
      const saved: RemoteVaultEntryRow = {
        id: params.id,
        user_id: params.userId,
        encrypted_payload: params.encryptedPayload,
        encryption_nonce: params.encryptionNonce,
        record_version: Math.max(params.newVersion, 1),
        created_at: now,
        updated_at: now,
        deleted_at: params.deletedAt,
      };
      this.entries.set(params.id, saved);
      return { status: 'synced', entry: saved };
    }

    if (existing.user_id !== params.userId) {
      throw new Error('RLS violation: cannot access another user record');
    }

    if (existing.record_version > params.expectedBaseVersion) {
      return { status: 'conflict', entry: existing };
    }

    const updated: RemoteVaultEntryRow = {
      ...existing,
      encrypted_payload: params.encryptedPayload,
      encryption_nonce: params.encryptionNonce,
      record_version: Math.max(existing.record_version + 1, params.newVersion),
      updated_at: now,
      deleted_at: params.deletedAt,
    };
    this.entries.set(params.id, updated);
    return { status: 'synced', entry: updated };
  }

  async upsertDeviceSync(params: {
    userId: string;
    deviceIdentifier: string;
    deviceName: string;
    lastKnownVersion: number;
  }): Promise<RemoteDeviceRow> {
    const key = `${params.userId}:${params.deviceIdentifier}`;
    const existing = this.devices.get(key);
    const now = new Date().toISOString();
    const row: RemoteDeviceRow = {
      id: existing?.id ?? crypto.randomUUID(),
      user_id: params.userId,
      device_identifier: params.deviceIdentifier,
      device_name: params.deviceName,
      last_synced_at: now,
      last_known_version: params.lastKnownVersion,
      revoked_at: existing?.revoked_at ?? null,
      created_at: existing?.created_at ?? now,
    };
    this.devices.set(key, row);
    return row;
  }

  async fetchDevices(userId: string): Promise<RemoteDeviceRow[]> {
    return Array.from(this.devices.values()).filter(
      (d) => d.user_id === userId
    );
  }

  async revokeDevice(userId: string, deviceId: string): Promise<void> {
    for (const [key, dev] of this.devices.entries()) {
      if (dev.user_id === userId && dev.id === deviceId) {
        this.devices.set(key, {
          ...dev,
          revoked_at: new Date().toISOString(),
        });
      }
    }
  }
}

describe('Hybrid IndexedDB + Cloud Synchronization Engine', () => {
  it('stores encrypted records offline, syncs on reconnect, and restores on a second device', async () => {
    const userId = 'user-sync-1';
    const masterPassword = 'FamilyVaultPassword22!';
    const cloud = new InMemorySupabaseCloud();

    const dbDeviceA = new VaultDatabase(`test_db_a_${crypto.randomUUID()}`);
    const dbDeviceB = new VaultDatabase(`test_db_b_${crypto.randomUUID()}`);

    // 1. Device A creates vault & saves Facebook password while offline
    const { vaultKey: keyA, metadata } = await createVaultKeyBundle(
      masterPassword,
      userId,
      FAST_TEST_KDF
    );
    await dbDeviceA.vaultMetadata.put(metadata);

    const fbId = crypto.randomUUID();
    const now = new Date().toISOString();
    const fbEnc = await encryptCredentialPayload(keyA, userId, fbId, {
      title: 'Facebook',
      url: 'https://facebook.com',
      username: 'mom@example.com',
      password: 'GardenFlowers88!',
      category: 'Social Media',
      notes: 'Family photos account',
      accessCount: 0,
      lastAccessedAt: null,
    });

    await saveLocalEncryptedEntryAndQueue(
      dbDeviceA,
      {
        id: fbId,
        userId,
        encryptedPayload: fbEnc.encryptedPayload,
        encryptionNonce: fbEnc.encryptionNonce,
        recordVersion: 1,
        baseRemoteVersion: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        syncStatus: 'offline',
        lastSyncError: null,
      },
      'upsert'
    );

    // Verify IndexedDB holds ZERO plaintext credentials
    const rawLocalRows = await getLocalEntriesForUser(dbDeviceA, userId);
    expect(rawLocalRows).toHaveLength(1);
    expect(JSON.stringify(rawLocalRows)).not.toContain('GardenFlowers88!');
    expect(JSON.stringify(rawLocalRows)).not.toContain('Facebook');

    // Offline sync returns offline status without discarding queue
    const offlineSync = await runCloudSync(dbDeviceA, cloud, userId, false);
    expect(offlineSync.overallStatus).toBe('offline');
    expect(offlineSync.pendingCount).toBe(1);

    // 2. Device A reconnects to internet -> pushes encrypted entry to cloud
    const onlineSyncA = await runCloudSync(dbDeviceA, cloud, userId, true);
    expect(onlineSyncA.overallStatus).toBe('synced');
    expect(onlineSyncA.pushedCount).toBe(1);
    expect(onlineSyncA.pendingCount).toBe(0);

    // Verify cloud holds encrypted payload only
    const cloudEntries = await cloud.fetchAllEntries(userId);
    expect(cloudEntries).toHaveLength(1);
    expect(cloudEntries[0].encrypted_payload).not.toContain(
      'GardenFlowers88!'
    );

    // 3. Device B (fresh laptop) logs in, pulls metadata & entries, unlocks locally
    const syncB = await runCloudSync(dbDeviceB, cloud, userId, true);
    expect(syncB.pulledCount).toBe(1);

    const metaB = await dbDeviceB.vaultMetadata.get(userId);
    expect(metaB).toBeDefined();
    const keyB = await unlockVaultKey(
      masterPassword,
      metaB ?? mapRemoteMetadataToLocal((await cloud.fetchVaultMetadata(userId))!),
      userId
    );

    const entriesB = await getLocalEntriesForUser(dbDeviceB, userId);
    expect(entriesB).toHaveLength(1);
    const decryptedOnB = await decryptCredentialPayload(
      keyB,
      userId,
      entriesB[0].id,
      entriesB[0].encryptedPayload,
      entriesB[0].encryptionNonce
    );
    expect(decryptedOnB.title).toBe('Facebook');
    expect(decryptedOnB.password).toBe('GardenFlowers88!');
  });

  it('detects concurrent edits across two devices and resolves conflicts safely without silent overwrites', async () => {
    const userId = 'user-conflict-1';
    const masterPassword = 'ConflictTestPassword9!';
    const cloud = new InMemorySupabaseCloud();

    const dbA = new VaultDatabase(`test_conf_a_${crypto.randomUUID()}`);
    const dbB = new VaultDatabase(`test_conf_b_${crypto.randomUUID()}`);

    const { vaultKey, metadata } = await createVaultKeyBundle(
      masterPassword,
      userId,
      FAST_TEST_KDF
    );
    await dbA.vaultMetadata.put(metadata);

    const entryId = crypto.randomUUID();
    const t0 = new Date().toISOString();
    const encV1 = await encryptCredentialPayload(vaultKey, userId, entryId, {
      title: 'Gmail',
      url: 'https://mail.google.com',
      username: 'user@gmail.com',
      password: 'PasswordV1!',
      category: 'Email',
      notes: '',
      accessCount: 0,
      lastAccessedAt: null,
    });

    await saveLocalEncryptedEntryAndQueue(
      dbA,
      {
        id: entryId,
        userId,
        encryptedPayload: encV1.encryptedPayload,
        encryptionNonce: encV1.encryptionNonce,
        recordVersion: 1,
        baseRemoteVersion: 0,
        createdAt: t0,
        updatedAt: t0,
        deletedAt: null,
        syncStatus: 'pending',
        lastSyncError: null,
      },
      'upsert'
    );

    // Sync initial v1 to both devices
    await runCloudSync(dbA, cloud, userId, true);
    await runCloudSync(dbB, cloud, userId, true);

    // Device B edits offline and syncs first (cloud becomes v2)
    const rowB = (await dbB.vaultEntries.get(entryId))!;
    const encB = await encryptCredentialPayload(vaultKey, userId, entryId, {
      title: 'Gmail',
      url: 'https://mail.google.com',
      username: 'user@gmail.com',
      password: 'PasswordFromPhoneV2!',
      category: 'Email',
      notes: 'Changed on phone',
      accessCount: 0,
      lastAccessedAt: null,
    });
    await saveLocalEncryptedEntryAndQueue(
      dbB,
      {
        ...rowB,
        encryptedPayload: encB.encryptedPayload,
        encryptionNonce: encB.encryptionNonce,
        recordVersion: 2,
        updatedAt: new Date().toISOString(),
        syncStatus: 'pending',
      },
      'upsert'
    );
    const syncB = await runCloudSync(dbB, cloud, userId, true);
    expect(syncB.overallStatus).toBe('synced');

    // Device A ALSO edits while still based on v1
    const rowA = (await dbA.vaultEntries.get(entryId))!;
    const encA = await encryptCredentialPayload(vaultKey, userId, entryId, {
      title: 'Gmail',
      url: 'https://mail.google.com',
      username: 'user@gmail.com',
      password: 'PasswordFromLaptopV2!',
      category: 'Email',
      notes: 'Changed on laptop',
      accessCount: 0,
      lastAccessedAt: null,
    });
    await saveLocalEncryptedEntryAndQueue(
      dbA,
      {
        ...rowA,
        encryptedPayload: encA.encryptedPayload,
        encryptionNonce: encA.encryptionNonce,
        recordVersion: 2,
        updatedAt: new Date().toISOString(),
        syncStatus: 'pending',
      },
      'upsert'
    );

    // Device A syncs -> MUST detect conflict instead of silently overwriting phone's change
    const syncA = await runCloudSync(dbA, cloud, userId, true);
    expect(syncA.overallStatus).toBe('conflict');
    expect(syncA.conflictCount).toBe(1);

    const conflictedRow = (await dbA.vaultEntries.get(entryId))!;
    expect(conflictedRow.syncStatus).toBe('conflict');
    expect(conflictedRow.conflictRemoteVersion).toBe(2);

    // Resolve using 'keep-both' so neither password is lost
    const duplicateId = crypto.randomUUID();
    const dupEnc = await encryptCredentialPayload(
      vaultKey,
      userId,
      duplicateId,
      {
        title: 'Gmail (This Device Copy)',
        url: 'https://mail.google.com',
        username: 'user@gmail.com',
        password: 'PasswordFromLaptopV2!',
        category: 'Email',
        notes: 'Changed on laptop',
        accessCount: 0,
        lastAccessedAt: null,
      }
    );
    const nowIso = new Date().toISOString();
    await resolveEntryConflict(dbA, userId, entryId, 'keep-both', {
      id: duplicateId,
      encryptedPayload: dupEnc.encryptedPayload,
      encryptionNonce: dupEnc.encryptionNonce,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const afterResolveSync = await runCloudSync(dbA, cloud, userId, true);
    expect(afterResolveSync.overallStatus).toBe('synced');
    expect(afterResolveSync.conflictCount).toBe(0);

    const allOnA = await getLocalEntriesForUser(dbA, userId);
    expect(allOnA).toHaveLength(2);
  });

  it('propagates tombstone deletions reliably so deleted records are not resurrected', async () => {
    const userId = 'user-delete-1';
    const masterPassword = 'DeleteSyncPassword5!';
    const cloud = new InMemorySupabaseCloud();

    const dbA = new VaultDatabase(`test_del_a_${crypto.randomUUID()}`);
    const dbB = new VaultDatabase(`test_del_b_${crypto.randomUUID()}`);

    const { vaultKey, metadata } = await createVaultKeyBundle(
      masterPassword,
      userId,
      FAST_TEST_KDF
    );
    await dbA.vaultMetadata.put(metadata);

    const entryId = crypto.randomUUID();
    const enc = await encryptCredentialPayload(vaultKey, userId, entryId, {
      title: 'Old Shopping Site',
      url: '',
      username: 'shopper@example.com',
      password: 'TempPassword12!',
      category: 'Shopping',
      notes: '',
      accessCount: 0,
      lastAccessedAt: null,
    });

    await saveLocalEncryptedEntryAndQueue(
      dbA,
      {
        id: entryId,
        userId,
        encryptedPayload: enc.encryptedPayload,
        encryptionNonce: enc.encryptionNonce,
        recordVersion: 1,
        baseRemoteVersion: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        deletedAt: null,
        syncStatus: 'pending',
        lastSyncError: null,
      },
      'upsert'
    );

    await runCloudSync(dbA, cloud, userId, true);
    await runCloudSync(dbB, cloud, userId, true);
    expect(await getLocalEntriesForUser(dbB, userId)).toHaveLength(1);

    // Device A deletes with tombstone
    const rowA = (await dbA.vaultEntries.get(entryId))!;
    await saveLocalEncryptedEntryAndQueue(
      dbA,
      {
        ...rowA,
        recordVersion: 2,
        deletedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        syncStatus: 'pending',
      },
      'delete'
    );
    await runCloudSync(dbA, cloud, userId, true);

    // Device B syncs -> entry is marked deleted locally and NOT resurrected
    await runCloudSync(dbB, cloud, userId, true);
    expect(await getLocalEntriesForUser(dbB, userId, false)).toHaveLength(0);
    // Syncing Device B again keeps it deleted
    await runCloudSync(dbB, cloud, userId, true);
    expect(await getLocalEntriesForUser(dbB, userId, false)).toHaveLength(0);
  });

  it('rejects stale offline vault_metadata rotations, handles simultaneous rotations, and orders by metadata_version instead of timestamps', async () => {
    const userId = 'user-meta-occ-1';
    const cloud = new InMemorySupabaseCloud();
    const dbA = new VaultDatabase(`test_meta_a_${crypto.randomUUID()}`);
    const dbB = new VaultDatabase(`test_meta_b_${crypto.randomUUID()}`);

    const { metadata: initialMeta } = await createVaultKeyBundle(
      'InitialMaster1!',
      userId,
      FAST_TEST_KDF
    );
    await dbA.vaultMetadata.put(initialMeta);

    // Sync v1 to both devices
    expect((await runCloudSync(dbA, cloud, userId, true)).overallStatus).toBe(
      'synced'
    );
    expect((await runCloudSync(dbB, cloud, userId, true)).overallStatus).toBe(
      'synced'
    );
    expect((await dbA.vaultMetadata.get(userId))?.metadataVersion).toBe(1);
    expect((await dbB.vaultMetadata.get(userId))?.metadataVersion).toBe(1);

    // Device B rotates Master Password first (cloud becomes v2), with an older timestamp
    // to verify metadata_version (NOT updated_at) is authoritative
    const metaB1 = (await dbB.vaultMetadata.get(userId))!;
    const rotB = await rewrapVaultKey(
      'InitialMaster1!',
      'DeviceBMaster2!',
      metaB1,
      userId,
      FAST_TEST_KDF
    );
    const metaBWithOlderTs: VaultMetadataRecord = {
      ...rotB.metadata,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const resB = await cloud.upsertVaultMetadata(metaBWithOlderTs);
    expect(resB.status).toBe('synced');
    expect(resB.metadata.metadata_version).toBe(2);

    // Device A offline rotates Master Password expecting baseRemoteVersion = 1, even with a newer timestamp
    const metaA1 = (await dbA.vaultMetadata.get(userId))!;
    const rotA = await rewrapVaultKey(
      'InitialMaster1!',
      'DeviceAMaster2!',
      metaA1,
      userId,
      FAST_TEST_KDF
    );
    // Even if client tries passing spoofed metadataVersion 99, server ignores it
    await dbA.vaultMetadata.put({
      ...rotA.metadata,
      metadataVersion: 99,
      updatedAt: '2099-01-01T00:00:00.000Z',
    });

    // When Device A reconnects, runCloudSync MUST detect conflict and refuse overwriting v2
    const syncA = await runCloudSync(dbA, cloud, userId, true);
    expect(syncA.metadataConflict).toBe(true);
    expect(syncA.overallStatus).toBe('conflict');
    expect((await cloud.fetchVaultMetadata(userId))?.metadata_version).toBe(2);
    expect(
      (await cloud.fetchVaultMetadata(userId))?.wrapped_vault_key
    ).toBe(resB.metadata.wrapped_vault_key);

    const localAfterConflict = (await dbA.vaultMetadata.get(userId))!;
    expect(localAfterConflict.syncStatus).toBe('conflict');
    expect(localAfterConflict.conflictRemoteMetadata?.metadataVersion).toBe(2);

    // Simultaneous rotation attempt on two synced v2 devices: first succeeds (v3), second conflicts
    const rotSim1 = await rewrapVaultKey(
      'DeviceBMaster2!',
      'SimMasterOne3!',
      mapRemoteMetadataToLocal(resB.metadata),
      userId,
      FAST_TEST_KDF
    );
    const rotSim2 = await rewrapVaultKey(
      'DeviceBMaster2!',
      'SimMasterTwo3!',
      mapRemoteMetadataToLocal(resB.metadata),
      userId,
      FAST_TEST_KDF
    );
    const [sim1, sim2] = await Promise.all([
      cloud.upsertVaultMetadata(rotSim1.metadata),
      cloud.upsertVaultMetadata(rotSim2.metadata),
    ]);
    expect([sim1.status, sim2.status].sort()).toEqual(['conflict', 'synced']);
    expect((await cloud.fetchVaultMetadata(userId))?.metadata_version).toBe(3);

    // Non-zero initial setup with invalid baseRemoteVersion must fail server validation
    const otherDb = cloud;
    await expect(
      otherDb.upsertVaultMetadata({
        ...initialMeta,
        userId: 'brand-new-user',
        baseRemoteVersion: 5,
      })
    ).rejects.toThrow('METADATA_VERSION_INVALID');
  });

  it('upgrades Dexie v2 schema to v3 safely while preserving entries, indexes, and pending vs synced metadata lineage', async () => {
    const dbName = `test_dexie_v2_to_v3_${crypto.randomUUID()}`;
    const syncedUser = 'user-v2-synced';
    const pendingUser = 'user-v2-pending';

    const { vaultKey: syncedKey, metadata: syncedMeta } =
      await createVaultKeyBundle('SyncedV2Master1!', syncedUser, FAST_TEST_KDF);
    const { metadata: pendingMeta } = await createVaultKeyBundle(
      'PendingV2Master1!',
      pendingUser,
      FAST_TEST_KDF
    );

    const entryId = crypto.randomUUID();
    const enc = await encryptCredentialPayload(syncedKey, syncedUser, entryId, {
      title: 'Legacy v2 Entry',
      url: 'https://legacy.example',
      username: 'legacy@example.com',
      password: 'LegacyPassword9!',
      category: 'Banking',
      notes: 'Stored under Dexie v2',
      accessCount: 3,
      lastAccessedAt: '2026-11-15T12:00:00.000Z',
    });

    // 1. Seed a genuine Dexie v2 database (legacy records lack metadataVersion/baseRemoteVersion/conflictRemoteMetadata)
    const legacyDb = new Dexie(dbName);
    legacyDb.version(1).stores({
      vaultEntries: '&id, userId, updatedAt, syncStatus, deletedAt',
      syncQueue: '++id, entryId, userId, queuedAt',
      vaultMetadata: '&userId, id',
      deviceState: '&userId, deviceIdentifier',
      userPreferences: '&userId',
    });
    legacyDb.version(2).stores({
      vaultEntries: '&id, userId, updatedAt, syncStatus, deletedAt',
      syncQueue: '++id, entryId, userId, queuedAt',
      vaultMetadata: '&userId, id',
      deviceState: '&userId, deviceIdentifier',
      userPreferences: '&userId',
      entryUsageStats: '&entryId, userId',
    });

    await legacyDb.open();
    const {
      metadataVersion: _m1,
      baseRemoteVersion: _b1,
      conflictRemoteMetadata: _c1,
      ...legacySyncedMeta
    } = syncedMeta;
    const {
      metadataVersion: _m2,
      baseRemoteVersion: _b2,
      conflictRemoteMetadata: _c2,
      ...legacyPendingMeta
    } = pendingMeta;

    await legacyDb.table('vaultMetadata').bulkPut([
      { ...legacySyncedMeta, syncStatus: 'synced' },
      { ...legacyPendingMeta, syncStatus: 'pending' },
    ]);
    await legacyDb.table('vaultEntries').put({
      id: entryId,
      userId: syncedUser,
      encryptedPayload: enc.encryptedPayload,
      encryptionNonce: enc.encryptionNonce,
      recordVersion: 2,
      baseRemoteVersion: 2,
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-15T12:00:00.000Z',
      deletedAt: null,
      syncStatus: 'synced',
      lastSyncError: null,
    });
    await legacyDb.table('syncQueue').add({
      entryId,
      userId: pendingUser,
      operation: 'upsert',
      baseRemoteVersion: 0,
      queuedAt: '2026-11-16T10:00:00.000Z',
      retryCount: 1,
      lastError: null,
    });
    await legacyDb.table('entryUsageStats').put({
      entryId,
      userId: syncedUser,
      accessCount: 3,
      lastAccessedAt: '2026-11-15T12:00:00.000Z',
    });
    legacyDb.close();

    // 2. Open with production VaultDatabase (v3) to trigger real Dexie .upgrade(...)
    const upgradedDb = new VaultDatabase(dbName);
    try {
      await upgradedDb.open();
      expect(upgradedDb.verno).toBe(3);

      const upgradedSynced = await upgradedDb.vaultMetadata.get(syncedUser);
      expect(upgradedSynced?.syncStatus).toBe('synced');
      expect(upgradedSynced?.metadataVersion).toBe(1);
      expect(upgradedSynced?.baseRemoteVersion).toBe(1);
      expect(upgradedSynced?.conflictRemoteMetadata).toBeNull();
      expect(upgradedSynced?.wrappedVaultKey).toBe(syncedMeta.wrappedVaultKey);

      const upgradedPending = await upgradedDb.vaultMetadata.get(pendingUser);
      expect(upgradedPending?.syncStatus).toBe('pending');
      expect(upgradedPending?.metadataVersion).toBe(1);
      expect(upgradedPending?.baseRemoteVersion).toBe(0);
      expect(upgradedPending?.conflictRemoteMetadata).toBeNull();
      expect(upgradedPending?.wrappedVaultKey).toBe(
        pendingMeta.wrappedVaultKey
      );

      // Indexed queries & surviving entries/stats/queue rows remain intact
      const preservedEntries = await upgradedDb.vaultEntries
        .where('userId')
        .equals(syncedUser)
        .toArray();
      expect(preservedEntries).toHaveLength(1);
      const decrypted = await decryptCredentialPayload(
        syncedKey,
        syncedUser,
        entryId,
        preservedEntries[0].encryptedPayload,
        preservedEntries[0].encryptionNonce
      );
      expect(decrypted.password).toBe('LegacyPassword9!');

      expect(
        await upgradedDb.syncQueue.where('userId').equals(pendingUser).count()
      ).toBe(1);
      expect(
        await upgradedDb.entryUsageStats
          .where('userId')
          .equals(syncedUser)
          .count()
      ).toBe(1);
    } finally {
      upgradedDb.close();
      await Dexie.delete(dbName);
    }
  });
});
