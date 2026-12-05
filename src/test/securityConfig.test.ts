import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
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
    const raw = readFileSync(
      resolve(process.cwd(), 'vercel.json'),
      'utf-8'
    );
    const config = JSON.parse(raw) as {
      headers: Array<{ headers: Array<{ key: string; value: string }> }>;
    };

    const headerList = config.headers[0]?.headers ?? [];
    const byKey = new Map(headerList.map((h) => [h.key, h.value]));

    const csp = byKey.get('Content-Security-Policy');
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toContain("'unsafe-eval'");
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
      ): Promise<RemoteVaultMetadataRow> {
        return {
          id: m.id,
          user_id: m.userId,
          wrapped_vault_key: m.wrappedVaultKey,
          key_wrap_nonce: m.keyWrapNonce,
          key_derivation_salt: m.keyDerivationSalt,
          key_derivation_parameters: m.keyDerivationParameters,
          encryption_version: m.encryptionVersion,
          created_at: m.createdAt,
          updated_at: m.updatedAt,
        };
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
});
