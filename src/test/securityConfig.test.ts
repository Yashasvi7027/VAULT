import { describe, expect, it, vi } from 'vitest';
import migrationSql from '../../supabase/migrations/002_device_revocation_enforcement.sql?raw';
import migration003Sql from '../../supabase/migrations/003_vault_metadata_optimistic_concurrency.sql?raw';
import vercelConfig from '../../vercel.json';
import {
  createVaultKeyBundle,
  decryptCredentialPayload,
  encryptCredentialPayload,
  encryptTombstonePayload,
} from '../crypto/vaultCrypto';
import {
  getActiveOrConflictedEntriesForUser,
  getSyncQueueForUser,
  incrementEntryUsageStat,
  saveLocalEncryptedEntryAndQueue,
  VaultDatabase,
} from '../db/vaultDb';
import {
  createSupabaseCloudAdapter,
  runCloudSync,
  type CloudVaultAdapter,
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

describe('Security Headers, Tombstone Scrubbing & Sync Queue Retries', () => {
  it('configures strict Content Security Policy and security headers in vercel.json', () => {
    const config = vercelConfig as {
      headers: Array<{ headers: Array<{ key: string; value: string }> }>;
    };

    const headerList = config.headers[0]?.headers ?? [];
    const byKey = new Map(headerList.map((h) => [h.key, h.value]));

    const csp = byKey.get('Content-Security-Policy');
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('https://*.supabase.co');

    expect(byKey.get('X-Content-Type-Options')).toBe('nosniff');
    expect(byKey.get('X-Frame-Options')).toBe('DENY');
    expect(byKey.get('Referrer-Policy')).toBe(
      'strict-origin-when-cross-origin'
    );
  });

  it('scrubs deleted credential ciphertext via minimal encrypted tombstones', async () => {
    const userId = 'user-tombstone';
    const recordId = crypto.randomUUID();
    const { vaultKey } = await createVaultKeyBundle(
      'TombstoneMaster1!',
      userId,
      FAST_TEST_KDF
    );

    const original = await encryptCredentialPayload(
      vaultKey,
      userId,
      recordId,
      {
        title: 'My Secret Bank',
        url: 'https://bank.example',
        username: 'secretuser@example.com',
        password: 'VeryLongSecretPassword123456!',
        category: 'Banking',
        notes: 'Long private notes about routing numbers',
        accessCount: 0,
        lastAccessedAt: null,
      }
    );

    const tombstone = await encryptTombstonePayload(
      vaultKey,
      userId,
      recordId
    );

    expect(tombstone.encryptedPayload).not.toBe(original.encryptedPayload);
    expect(tombstone.encryptedPayload.length).toBeLessThan(
      original.encryptedPayload.length
    );
    await expect(
      decryptCredentialPayload(
        vaultKey,
        userId,
        recordId,
        tombstone.encryptedPayload,
        tombstone.encryptionNonce
      )
    ).rejects.toThrow();
  });

  it('tracks per-item retryCount and lastError in syncQueue without dropping failed items', async () => {
    const userId = 'user-retry';
    const db = new VaultDatabase(`test_retry_${crypto.randomUUID()}`);
    const { vaultKey, metadata } = await createVaultKeyBundle(
      'RetryMaster1!',
      userId,
      FAST_TEST_KDF
    );
    await db.vaultMetadata.put(metadata);

    const entryId = crypto.randomUUID();
    const enc = await encryptCredentialPayload(vaultKey, userId, entryId, {
      title: 'Test Site',
      url: '',
      username: 'u@example.com',
      password: 'Password1!',
      category: 'Personal',
      notes: '',
      accessCount: 0,
      lastAccessedAt: null,
    });

    await saveLocalEncryptedEntryAndQueue(
      db,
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

    const failingCloud: CloudVaultAdapter = {
      async fetchVaultMetadata(): Promise<RemoteVaultMetadataRow | null> {
        return null;
      },
      async upsertVaultMetadata(
        m: VaultMetadataRecord
      ) {
        const meta: RemoteVaultMetadataRow = {
          id: m.id,
          user_id: m.userId,
          wrapped_vault_key: m.wrappedVaultKey,
          key_wrap_nonce: m.keyWrapNonce,
          key_derivation_salt: m.keyDerivationSalt,
          key_derivation_parameters: m.keyDerivationParameters,
          encryption_version: m.encryptionVersion,
          metadata_version: 1,
          created_at: m.createdAt,
          updated_at: m.updatedAt,
        };
        return { status: 'synced' as const, metadata: meta };
      },
      async fetchAllEntries(): Promise<RemoteVaultEntryRow[]> {
        return [];
      },
      async syncUpsertEntry() {
        throw new Error('Temporary cloud timeout');
      },
      async upsertDeviceSync(): Promise<RemoteDeviceRow> {
        return {
          id: 'dev-1',
          user_id: userId,
          device_identifier: 'id-1',
          device_name: 'Test',
          last_synced_at: new Date().toISOString(),
          last_known_version: 0,
          revoked_at: null,
          created_at: new Date().toISOString(),
        };
      },
      async fetchDevices(): Promise<RemoteDeviceRow[]> {
        return [];
      },
      async revokeDevice() {},
    };

    const res1 = await runCloudSync(db, failingCloud, userId, true);
    expect(res1.overallStatus).toBe('failed');
    expect(res1.pendingCount).toBe(1);

    let queue = await getSyncQueueForUser(db, userId);
    expect(queue).toHaveLength(1);
    expect(queue[0].retryCount).toBe(1);
    expect(queue[0].lastError).toContain('Temporary cloud timeout');

    const res2 = await runCloudSync(db, failingCloud, userId, true);
    expect(res2.overallStatus).toBe('failed');
    queue = await getSyncQueueForUser(db, userId);
    expect(queue[0].retryCount).toBe(2);
  });

  it('keeps offline delete-vs-remote-edit conflicts visible and isolates accessCount from recordVersion', async () => {
    const userId = 'user-del-conflict';
    const db = new VaultDatabase(`test_del_conf_${crypto.randomUUID()}`);
    const { vaultKey, metadata } = await createVaultKeyBundle(
      'DeleteConfMaster1!',
      userId,
      FAST_TEST_KDF
    );
    await db.vaultMetadata.put(metadata);

    const entryId = crypto.randomUUID();
    const enc = await encryptCredentialPayload(vaultKey, userId, entryId, {
      title: 'Utility Bill',
      url: '',
      username: 'home@example.com',
      password: 'PasswordV1!',
      category: 'Personal',
      notes: '',
      accessCount: 0,
      lastAccessedAt: null,
    });

    await saveLocalEncryptedEntryAndQueue(
      db,
      {
        id: entryId,
        userId,
        encryptedPayload: enc.encryptedPayload,
        encryptionNonce: enc.encryptionNonce,
        recordVersion: 1,
        baseRemoteVersion: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        deletedAt: new Date().toISOString(),
        syncStatus: 'conflict',
        lastSyncError: 'Conflict',
        conflictRemotePayload: enc.encryptedPayload,
        conflictRemoteNonce: enc.encryptionNonce,
        conflictRemoteVersion: 2,
        conflictRemoteUpdatedAt: new Date().toISOString(),
        conflictRemoteDeletedAt: null,
      },
      'delete'
    );

    const visibleOrConflicted = await getActiveOrConflictedEntriesForUser(
      db,
      userId
    );
    expect(visibleOrConflicted).toHaveLength(1);
    expect(visibleOrConflicted[0].syncStatus).toBe('conflict');

    // Local usage tracking must NOT add to syncQueue or change vaultEntries
    const beforeQueue = await getSyncQueueForUser(db, userId);
    await incrementEntryUsageStat(db, userId, entryId);
    const afterQueue = await getSyncQueueForUser(db, userId);
    expect(afterQueue.length).toBe(beforeQueue.length);
  });

  it('omits primary key id on sync_upsert_vault_metadata RPC and enforces server-side revocation & metadata version SQL rules', async () => {
    const rpcSpy = vi.fn();
    const fakeSupabase = {
      async rpc(fnName: string, payload: Record<string, unknown>) {
        rpcSpy(fnName, payload);
        return {
          data: {
            status: 'synced',
            metadata: {
              id: 'existing-db-uuid',
              user_id: 'user-meta-1',
              wrapped_vault_key: payload.p_wrapped_vault_key,
              key_wrap_nonce: payload.p_key_wrap_nonce,
              key_derivation_salt: payload.p_key_derivation_salt,
              key_derivation_parameters: payload.p_key_derivation_parameters,
              encryption_version: payload.p_encryption_version,
              metadata_version: 2,
              created_at: '2026-12-01T00:00:00.000Z',
              updated_at: payload.p_updated_at,
            },
          },
          error: null,
        };
      },
    };

    const adapter = createSupabaseCloudAdapter(
      fakeSupabase as unknown as Parameters<typeof createSupabaseCloudAdapter>[0]
    );
    const { metadata } = await createVaultKeyBundle(
      'MetaUpsertMaster1!',
      'user-meta-1',
      FAST_TEST_KDF
    );

    const saved = await adapter.upsertVaultMetadata(
      { ...metadata, baseRemoteVersion: 1 },
      {
        deviceIdentifier: 'device-uuid-1234',
        deviceToken: 'a'.repeat(64),
        deviceName: 'Mac (Chrome)',
      }
    );
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    const [fnName, sentPayload] = rpcSpy.mock.calls[0];
    expect(fnName).toBe('sync_upsert_vault_metadata');
    expect(sentPayload).not.toHaveProperty('id');
    expect(sentPayload).not.toHaveProperty('p_id');
    expect(sentPayload).not.toHaveProperty('p_new_version');
    expect(sentPayload.p_expected_base_version).toBe(1);
    expect(sentPayload.p_device_identifier).toBe('device-uuid-1234');
    expect(sentPayload.p_device_token).toBe('a'.repeat(64));
    expect(saved.status).toBe('synced');
    expect(saved.metadata.id).toBe('existing-db-uuid');
    expect(saved.metadata.metadata_version).toBe(2);

    expect(migrationSql).toContain(
      'REVOKE ALL ON TABLE public.vault_entries FROM PUBLIC, anon, authenticated'
    );
    expect(migrationSql).toContain(
      'REVOKE ALL ON TABLE public.vault_metadata FROM PUBLIC, anon, authenticated'
    );
    expect(migrationSql).toContain(
      'REVOKE INSERT, UPDATE, DELETE ON TABLE public.device_sync_metadata FROM PUBLIC, anon, authenticated'
    );
    expect(migrationSql).toContain(
      'DROP FUNCTION IF EXISTS public.sync_upsert_vault_entry(UUID, TEXT, TEXT, INTEGER, INTEGER, TIMESTAMPTZ)'
    );
    expect(migrationSql).toContain('CREATE TRIGGER trg_prevent_device_unrevoke');
    expect(migrationSql).toContain('assert_active_vault_device');
    expect(migrationSql).toContain('SESSION_AUTH_REQUIRED');
    expect(migrationSql).toContain('DEVICE_AUTH_MISSING');
    expect(migrationSql).toContain('pg_advisory_xact_lock');
    expect(migrationSql).not.toContain('ON CONFLICT (user_id, device_identifier) DO UPDATE');

    expect(migration003Sql).toContain('ADD COLUMN IF NOT EXISTS metadata_version');
    expect(migration003Sql).toContain('p_expected_base_version IS DISTINCT FROM 0');
    expect(migration003Sql).toContain(
      'p_expected_base_version IS DISTINCT FROM v_existing.metadata_version'
    );
    expect(migration003Sql).toContain('metadata_version = v_existing.metadata_version + 1');
    expect(migration003Sql).not.toContain('p_new_version');
    expect(migration003Sql).toContain('assert_active_vault_device');
    expect(migration003Sql).toContain('pg_advisory_xact_lock');
  });
});
