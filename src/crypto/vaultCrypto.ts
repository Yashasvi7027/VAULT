import {
  aesGcmDecryptBytes,
  aesGcmDecryptString,
  aesGcmEncryptBytes,
  aesGcmEncryptString,
  importAesGcmKey,
} from './cipher';
import {
  base64ToBytes,
  bytesToBase64,
  randomBytes,
  zeroizeBytes,
} from './encoding';
import { DEFAULT_KDF_PARAMS, deriveKeyEncryptionKeyBytes } from './kdf';
import {
  backupFileSchema,
  backupPlaintextEntriesSchema,
  credentialPayloadSchema,
} from '../lib/validation';
import type {
  CredentialPayload,
  EncryptedBackupFile,
  KdfParameters,
  VaultMetadataRecord,
} from '../types/vault';

const ENCRYPTION_VERSION = 1;

function vekAad(userId: string, encryptionVersion: number): string {
  return `vault-vek:v${encryptionVersion}:${userId}`;
}

function entryAad(userId: string, recordId: string): string {
  return `vault-entry:v1:${userId}:${recordId}`;
}

function tombstoneAad(userId: string, recordId: string): string {
  return `vault-tombstone:v1:${userId}:${recordId}`;
}

const BACKUP_AAD = 'vault-backup:v1';

/**
 * Creates a brand-new random 256-bit Vault Encryption Key (VEK),
 * derives a Key Encryption Key (KEK) from the master password with Argon2id,
 * wraps the VEK using AES-256-GCM, and returns both the non-extractable
 * in-memory VEK CryptoKey and the cloud-safe metadata record.
 */
export async function createVaultKeyBundle(
  masterPassword: string,
  userId: string,
  kdfParams: KdfParameters = DEFAULT_KDF_PARAMS
): Promise<{ vaultKey: CryptoKey; metadata: VaultMetadataRecord }> {
  const salt = randomBytes(16);
  const rawVek = randomBytes(32);
  let kekBytes: Uint8Array | null = null;

  try {
    kekBytes = await deriveKeyEncryptionKeyBytes(masterPassword, salt, kdfParams);
    const kek = await importAesGcmKey(kekBytes, ['encrypt', 'decrypt'], false);
    const wrapped = await aesGcmEncryptBytes(
      kek,
      rawVek,
      vekAad(userId, ENCRYPTION_VERSION)
    );

    const vaultKey = await importAesGcmKey(
      rawVek,
      ['encrypt', 'decrypt'],
      false
    );

    const now = new Date().toISOString();
    const metadata: VaultMetadataRecord = {
      id: crypto.randomUUID(),
      userId,
      wrappedVaultKey: wrapped.ciphertext,
      keyWrapNonce: wrapped.nonce,
      keyDerivationSalt: bytesToBase64(salt),
      keyDerivationParameters: kdfParams,
      encryptionVersion: ENCRYPTION_VERSION,
      metadataVersion: 1,
      baseRemoteVersion: 0,
      conflictRemoteMetadata: null,
      createdAt: now,
      updatedAt: now,
      syncStatus: 'pending',
    };

    return { vaultKey, metadata };
  } finally {
    zeroizeBytes(rawVek, kekBytes);
  }
}

/**
 * Derives the KEK locally using Argon2id and unwraps the VEK from metadata.
 * Throws a safe, user-friendly error if the master password is incorrect or data was tampered with.
 */
export async function unlockVaultKey(
  masterPassword: string,
  metadata: VaultMetadataRecord,
  userId: string
): Promise<CryptoKey> {
  if (
    !metadata?.keyDerivationSalt ||
    !metadata?.wrappedVaultKey ||
    !metadata?.keyWrapNonce ||
    !metadata?.keyDerivationParameters ||
    !Number.isInteger(metadata.encryptionVersion) ||
    metadata.encryptionVersion < 1
  ) {
    throw new Error(
      'Your saved vault key metadata is incomplete or corrupted and cannot be unlocked safely.'
    );
  }

  let salt: Uint8Array;
  try {
    salt = base64ToBytes(metadata.keyDerivationSalt);
    const nonceBytes = base64ToBytes(metadata.keyWrapNonce);
    const wrappedBytes = base64ToBytes(metadata.wrappedVaultKey);
    if (nonceBytes.byteLength !== 12 || wrappedBytes.byteLength < 17) {
      throw new Error('Malformed metadata lengths');
    }
  } catch {
    throw new Error(
      'Your saved vault key metadata is malformed or corrupted and cannot be unlocked safely.'
    );
  }

  let kekBytes: Uint8Array | null = null;
  let rawVek: Uint8Array | null = null;

  try {
    kekBytes = await deriveKeyEncryptionKeyBytes(
      masterPassword,
      salt,
      metadata.keyDerivationParameters
    );
    const kek = await importAesGcmKey(kekBytes, ['encrypt', 'decrypt'], false);

    try {
      rawVek = await aesGcmDecryptBytes(
        kek,
        metadata.wrappedVaultKey,
        metadata.keyWrapNonce,
        vekAad(userId, metadata.encryptionVersion)
      );
    } catch {
      throw new Error(
        'Incorrect master password. Please double-check your master password and try again.'
      );
    }

    return await importAesGcmKey(rawVek, ['encrypt', 'decrypt'], false);
  } finally {
    zeroizeBytes(kekBytes, rawVek);
  }
}

/**
 * Re-wraps the existing Vault Encryption Key (VEK) under a new master password
 * without needing to re-encrypt every individual credential entry.
 */
export async function rewrapVaultKey(
  currentMasterPassword: string,
  newMasterPassword: string,
  currentMetadata: VaultMetadataRecord,
  userId: string,
  newKdfParams: KdfParameters = DEFAULT_KDF_PARAMS
): Promise<{ vaultKey: CryptoKey; metadata: VaultMetadataRecord }> {
  const oldSalt = base64ToBytes(currentMetadata.keyDerivationSalt);
  const newSalt = randomBytes(16);
  let oldKekBytes: Uint8Array | null = null;
  let newKekBytes: Uint8Array | null = null;
  let rawVek: Uint8Array | null = null;

  try {
    oldKekBytes = await deriveKeyEncryptionKeyBytes(
      currentMasterPassword,
      oldSalt,
      currentMetadata.keyDerivationParameters
    );
    const oldKek = await importAesGcmKey(
      oldKekBytes,
      ['encrypt', 'decrypt'],
      false
    );

    try {
      rawVek = await aesGcmDecryptBytes(
        oldKek,
        currentMetadata.wrappedVaultKey,
        currentMetadata.keyWrapNonce,
        vekAad(userId, currentMetadata.encryptionVersion)
      );
    } catch {
      throw new Error(
        'Your current master password did not match. No changes were made.'
      );
    }

    newKekBytes = await deriveKeyEncryptionKeyBytes(
      newMasterPassword,
      newSalt,
      newKdfParams
    );
    const newKek = await importAesGcmKey(
      newKekBytes,
      ['encrypt', 'decrypt'],
      false
    );

    const wrapped = await aesGcmEncryptBytes(
      newKek,
      rawVek,
      vekAad(userId, currentMetadata.encryptionVersion)
    );

    const vaultKey = await importAesGcmKey(
      rawVek,
      ['encrypt', 'decrypt'],
      false
    );

    const updatedMetadata: VaultMetadataRecord = {
      ...currentMetadata,
      wrappedVaultKey: wrapped.ciphertext,
      keyWrapNonce: wrapped.nonce,
      keyDerivationSalt: bytesToBase64(newSalt),
      keyDerivationParameters: newKdfParams,
      metadataVersion: (currentMetadata.metadataVersion ?? 1) + 1,
      baseRemoteVersion:
        currentMetadata.baseRemoteVersion ??
        currentMetadata.metadataVersion ??
        1,
      conflictRemoteMetadata: null,
      updatedAt: new Date().toISOString(),
      syncStatus: 'pending',
    };

    return { vaultKey, metadata: updatedMetadata };
  } finally {
    zeroizeBytes(oldKekBytes, newKekBytes, rawVek);
  }
}

export async function encryptCredentialPayload(
  vaultKey: CryptoKey,
  userId: string,
  recordId: string,
  payload: CredentialPayload
): Promise<{ encryptedPayload: string; encryptionNonce: string }> {
  const validated = credentialPayloadSchema.parse(payload);
  const serialized = JSON.stringify(validated);
  const { ciphertext, nonce } = await aesGcmEncryptString(
    vaultKey,
    serialized,
    entryAad(userId, recordId)
  );
  return {
    encryptedPayload: ciphertext,
    encryptionNonce: nonce,
  };
}

/**
 * Replaces a deleted entry's payload with a minimal encrypted tombstone so neither
 * local storage nor cloud sync retains the deleted credential ciphertext or length.
 */
export async function encryptTombstonePayload(
  vaultKey: CryptoKey,
  userId: string,
  recordId: string
): Promise<{ encryptedPayload: string; encryptionNonce: string }> {
  const { ciphertext, nonce } = await aesGcmEncryptString(
    vaultKey,
    JSON.stringify({ deleted: true }),
    tombstoneAad(userId, recordId)
  );
  return {
    encryptedPayload: ciphertext,
    encryptionNonce: nonce,
  };
}

export async function decryptCredentialPayload(
  vaultKey: CryptoKey,
  userId: string,
  recordId: string,
  encryptedPayload: string,
  encryptionNonce: string
): Promise<CredentialPayload> {
  let jsonText: string;
  try {
    jsonText = await aesGcmDecryptString(
      vaultKey,
      encryptedPayload,
      encryptionNonce,
      entryAad(userId, recordId)
    );
  } catch {
    throw new Error(
      'This entry could not be unlocked. Its data may be corrupted or encrypted with a different key.'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Decrypted credential data was not in a valid format.');
  }

  return credentialPayloadSchema.parse(parsed);
}

export interface BackupEntryInput {
  id: string;
  createdAt: string;
  updatedAt: string;
  payload: CredentialPayload;
}

/**
 * Exports all credentials into a self-contained, AES-256-GCM authenticated
 * encrypted backup protected by Argon2id(backupPassword).
 */
export async function createEncryptedBackup(
  entries: BackupEntryInput[],
  backupMasterPassword: string,
  kdfParams: KdfParameters = DEFAULT_KDF_PARAMS
): Promise<EncryptedBackupFile> {
  const salt = randomBytes(16);
  let keyBytes: Uint8Array | null = null;

  try {
    keyBytes = await deriveKeyEncryptionKeyBytes(
      backupMasterPassword,
      salt,
      kdfParams
    );
    const key = await importAesGcmKey(keyBytes, ['encrypt', 'decrypt'], false);

    const validatedEntries = backupPlaintextEntriesSchema.parse(entries);
    const { ciphertext, nonce } = await aesGcmEncryptString(
      key,
      JSON.stringify(validatedEntries),
      BACKUP_AAD
    );

    return {
      app: 'VAULT',
      formatVersion: 1,
      createdAt: new Date().toISOString(),
      entryCount: validatedEntries.length,
      kdf: kdfParams,
      salt: bytesToBase64(salt),
      nonce,
      ciphertext,
    };
  } finally {
    zeroizeBytes(keyBytes);
  }
}

/**
 * Verifies backup file structure, decrypts with the backup master password,
 * verifies AES-GCM integrity tag, and validates every restored credential record.
 */
export async function restoreEncryptedBackup(
  rawBackupJson: string,
  backupMasterPassword: string
): Promise<BackupEntryInput[]> {
  let rawObject: unknown;
  try {
    rawObject = JSON.parse(rawBackupJson);
  } catch {
    throw new Error(
      'This file does not look like a valid VAULT backup file. Please choose a .vault.json backup file.'
    );
  }

  const parsedBackup = backupFileSchema.safeParse(rawObject);
  if (!parsedBackup.success) {
    throw new Error(
      'This backup file is incomplete or corrupted and cannot be read.'
    );
  }

  const backup = parsedBackup.data;
  const salt = base64ToBytes(backup.salt);
  let keyBytes: Uint8Array | null = null;

  try {
    keyBytes = await deriveKeyEncryptionKeyBytes(
      backupMasterPassword,
      salt,
      backup.kdf
    );
    const key = await importAesGcmKey(keyBytes, ['encrypt', 'decrypt'], false);

    let plaintextJson: string;
    try {
      plaintextJson = await aesGcmDecryptString(
        key,
        backup.ciphertext,
        backup.nonce,
        BACKUP_AAD
      );
    } catch {
      throw new Error(
        'Could not open this backup. Either the master password is incorrect or the backup file was modified.'
      );
    }

    const decoded = JSON.parse(plaintextJson);
    return backupPlaintextEntriesSchema.parse(decoded);
  } finally {
    zeroizeBytes(keyBytes);
  }
}
