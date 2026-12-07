import { describe, expect, it } from 'vitest';
import { deriveKeyEncryptionKeyBytes } from '../crypto/kdf';
import {
  createEncryptedBackup,
  createVaultKeyBundle,
  decryptCredentialPayload,
  encryptCredentialPayload,
  restoreEncryptedBackup,
  rewrapVaultKey,
  unlockVaultKey,
} from '../crypto/vaultCrypto';
import { base64ToBytes, bytesToBase64, randomBytes } from '../crypto/encoding';
import type { CredentialPayload, KdfParameters } from '../types/vault';

// Lighter KDF parameters used only inside fast unit test iterations;
// one full production-strength Argon2id test is also explicitly verified below.
const FAST_TEST_KDF: KdfParameters = {
  algorithm: 'argon2id',
  memoryKiB: 1024,
  iterations: 1,
  parallelism: 1,
  hashLength: 32,
};

const SAMPLE_CREDENTIAL: CredentialPayload = {
  title: 'Example Bank',
  url: 'https://examplebank.test',
  username: 'parent@example.com',
  password: 'Correct-Horse-Battery-99!',
  category: 'Banking',
  notes: 'Customer ID 12345',
  accessCount: 0,
  lastAccessedAt: null,
};

describe('VAULT End-to-End Cryptography', () => {
  it('derives deterministic 256-bit keys with production Argon2id parameters', async () => {
    const salt = randomBytes(16);
    const key1 = await deriveKeyEncryptionKeyBytes('BlueRiverTea42', salt);
    const key2 = await deriveKeyEncryptionKeyBytes('BlueRiverTea42', salt);
    const different = await deriveKeyEncryptionKeyBytes('DifferentPass99', salt);

    expect(key1.byteLength).toBe(32);
    expect(Array.from(key1)).toEqual(Array.from(key2));
    expect(Array.from(key1)).not.toEqual(Array.from(different));
  });

  it('creates wrapped VEK, unlocks with correct master password, and rejects wrong password', async () => {
    const userId = 'user-1111-2222';
    const masterPassword = 'MySafeMasterPhrase7!';
    const { vaultKey, metadata } = await createVaultKeyBundle(
      masterPassword,
      userId,
      FAST_TEST_KDF
    );

    // Metadata must never contain the plaintext master password
    expect(JSON.stringify(metadata)).not.toContain(masterPassword);

    const unlockedKey = await unlockVaultKey(masterPassword, metadata, userId);

    const recordId = crypto.randomUUID();
    const encrypted = await encryptCredentialPayload(
      vaultKey,
      userId,
      recordId,
      SAMPLE_CREDENTIAL
    );

    // Ciphertext must never expose plaintext credential values
    expect(encrypted.encryptedPayload).not.toContain(SAMPLE_CREDENTIAL.password);
    expect(encrypted.encryptedPayload).not.toContain(SAMPLE_CREDENTIAL.username);
    expect(encrypted.encryptedPayload).not.toContain(SAMPLE_CREDENTIAL.title);

    const decrypted = await decryptCredentialPayload(
      unlockedKey,
      userId,
      recordId,
      encrypted.encryptedPayload,
      encrypted.encryptionNonce
    );
    expect(decrypted).toEqual(SAMPLE_CREDENTIAL);

    await expect(
      unlockVaultKey('WrongMasterPassword1!', metadata, userId)
    ).rejects.toThrow(/Incorrect master password/i);

    // Malformed metadata must NOT be reported as an incorrect password
    await expect(
      unlockVaultKey(
        masterPassword,
        { ...metadata, keyWrapNonce: bytesToBase64(new Uint8Array(8)) },
        userId
      )
    ).rejects.toThrow(/malformed or corrupted/i);
    await expect(
      unlockVaultKey(
        masterPassword,
        { ...metadata, keyWrapNonce: '!!!not-base64!!!' },
        userId
      )
    ).rejects.toThrow(/malformed or corrupted/i);
    await expect(
      unlockVaultKey(
        masterPassword,
        { ...metadata, encryptionVersion: 0 },
        userId
      )
    ).rejects.toThrow(/incomplete or corrupted/i);
  });

  it('rejects tampered ciphertext and mismatched record/user AAD bindings', async () => {
    const userA = 'user-aaaa';
    const userB = 'user-bbbb';
    const { vaultKey } = await createVaultKeyBundle(
      'MasterPhrase88!',
      userA,
      FAST_TEST_KDF
    );

    const record1 = crypto.randomUUID();
    const record2 = crypto.randomUUID();
    const encrypted = await encryptCredentialPayload(
      vaultKey,
      userA,
      record1,
      SAMPLE_CREDENTIAL
    );

    // Tamper 1 byte in ciphertext
    const bytes = base64ToBytes(encrypted.encryptedPayload);
    bytes[0] = bytes[0] ^ 0xff;
    const tamperedCiphertext = bytesToBase64(bytes);

    await expect(
      decryptCredentialPayload(
        vaultKey,
        userA,
        record1,
        tamperedCiphertext,
        encrypted.encryptionNonce
      )
    ).rejects.toThrow(/corrupted or encrypted with a different key/i);

    // Transplant ciphertext to another record ID (AAD mismatch)
    await expect(
      decryptCredentialPayload(
        vaultKey,
        userA,
        record2,
        encrypted.encryptedPayload,
        encrypted.encryptionNonce
      )
    ).rejects.toThrow();

    // Transplant ciphertext to another user ID (AAD mismatch)
    await expect(
      decryptCredentialPayload(
        vaultKey,
        userB,
        record1,
        encrypted.encryptedPayload,
        encrypted.encryptionNonce
      )
    ).rejects.toThrow();
  });

  it('rewraps the VEK when changing master password without re-encrypting entries', async () => {
    const userId = 'user-rewrap';
    const oldPassword = 'OldMasterPhrase12!';
    const newPassword = 'NewMasterPhrase99!';

    const { vaultKey, metadata } = await createVaultKeyBundle(
      oldPassword,
      userId,
      FAST_TEST_KDF
    );

    const recordId = crypto.randomUUID();
    const encrypted = await encryptCredentialPayload(
      vaultKey,
      userId,
      recordId,
      SAMPLE_CREDENTIAL
    );

    // Wrong current password must fail
    await expect(
      rewrapVaultKey(
        'WrongCurrentPass1!',
        newPassword,
        metadata,
        userId,
        FAST_TEST_KDF
      )
    ).rejects.toThrow(/did not match/i);

    // Rewrap with correct current password
    const { metadata: updatedMeta } = await rewrapVaultKey(
      oldPassword,
      newPassword,
      metadata,
      userId,
      FAST_TEST_KDF
    );

    // Old password can no longer unlock updated metadata
    await expect(
      unlockVaultKey(oldPassword, updatedMeta, userId)
    ).rejects.toThrow();

    // New password unlocks and decrypts the original entry directly
    const unlockedWithNew = await unlockVaultKey(
      newPassword,
      updatedMeta,
      userId
    );
    const decrypted = await decryptCredentialPayload(
      unlockedWithNew,
      userId,
      recordId,
      encrypted.encryptedPayload,
      encrypted.encryptionNonce
    );
    expect(decrypted.password).toBe(SAMPLE_CREDENTIAL.password);
  });

  it('exports encrypted backup without plaintext and detects corrupted/wrong-password restores', async () => {
    const backupPassword = 'BackupMasterPhrase77!';
    const recordId = crypto.randomUUID();
    const now = new Date().toISOString();

    const bundle = await createEncryptedBackup(
      [
        {
          id: recordId,
          createdAt: now,
          updatedAt: now,
          payload: SAMPLE_CREDENTIAL,
        },
      ],
      backupPassword,
      FAST_TEST_KDF
    );

    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain(SAMPLE_CREDENTIAL.password);
    expect(serialized).not.toContain(SAMPLE_CREDENTIAL.username);
    expect(serialized).not.toContain(SAMPLE_CREDENTIAL.title);

    // Valid restore
    const restored = await restoreEncryptedBackup(serialized, backupPassword);
    expect(restored).toHaveLength(1);
    expect(restored[0].payload.password).toBe(SAMPLE_CREDENTIAL.password);

    // Wrong password
    await expect(
      restoreEncryptedBackup(serialized, 'WrongBackupPass1!')
    ).rejects.toThrow(/incorrect or the backup file was modified/i);

    // Corrupted JSON
    await expect(
      restoreEncryptedBackup('{not-valid-json', backupPassword)
    ).rejects.toThrow(/valid VAULT backup file/i);
  });
});
