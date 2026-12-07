export const CREDENTIAL_CATEGORIES = [
  'Social Media',
  'Banking',
  'Email',
  'Shopping',
  'Work',
  'Personal',
  'Other',
] as const;

export type CredentialCategory = (typeof CREDENTIAL_CATEGORIES)[number];

export type SyncStatus =
  | 'synced'
  | 'pending'
  | 'offline'
  | 'failed'
  | 'conflict';

export interface KdfParameters {
  algorithm: 'argon2id';
  memoryKiB: number;
  iterations: number;
  parallelism: number;
  hashLength: number;
}

export interface RemoteVaultMetadataConflictSnapshot {
  wrappedVaultKey: string;
  keyWrapNonce: string;
  keyDerivationSalt: string;
  keyDerivationParameters: KdfParameters;
  encryptionVersion: number;
  metadataVersion: number;
  updatedAt: string;
}

export interface VaultMetadataRecord {
  id: string;
  userId: string;
  wrappedVaultKey: string;
  keyWrapNonce: string;
  keyDerivationSalt: string;
  keyDerivationParameters: KdfParameters;
  encryptionVersion: number;
  metadataVersion: number;
  baseRemoteVersion: number;
  conflictRemoteMetadata?: RemoteVaultMetadataConflictSnapshot | null;
  createdAt: string;
  updatedAt: string;
  syncStatus: SyncStatus;
}

export interface CredentialPayload {
  title: string;
  url: string;
  username: string;
  password: string;
  category: CredentialCategory;
  notes: string;
  accessCount: number;
  lastAccessedAt: string | null;
}

export interface LocalEncryptedEntry {
  id: string;
  userId: string;
  encryptedPayload: string;
  encryptionNonce: string;
  recordVersion: number;
  baseRemoteVersion: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  syncStatus: SyncStatus;
  lastSyncError: string | null;
  // Populated only when two devices modified the same record concurrently
  conflictRemotePayload?: string | null;
  conflictRemoteNonce?: string | null;
  conflictRemoteVersion?: number | null;
  conflictRemoteUpdatedAt?: string | null;
  conflictRemoteDeletedAt?: string | null;
}

export interface DecryptedCredential extends CredentialPayload {
  id: string;
  userId: string;
  recordVersion: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  syncStatus: SyncStatus;
  lastSyncError: string | null;
  hasConflict: boolean;
  conflictRemote?: {
    payload: CredentialPayload | null;
    recordVersion: number;
    updatedAt: string;
    deletedAt: string | null;
  } | null;
}

export interface SyncQueueItem {
  id?: number;
  entryId: string;
  userId: string;
  operation: 'upsert' | 'delete';
  baseRemoteVersion: number;
  queuedAt: string;
  retryCount: number;
  lastError: string | null;
}

export interface DeviceSyncRecord {
  id: string;
  userId: string;
  deviceIdentifier: string;
  deviceName: string;
  lastSyncedAt: string;
  lastKnownVersion: number;
  revokedAt: string | null;
  createdAt: string;
}

export interface UserPreferences {
  userId: string;
  autoLockMinutes: number;
  clipboardClearSeconds: number;
  voiceEnabled: boolean;
  largeTextMode: boolean;
  onboardingCompleted: boolean;
  biometricEnabled: boolean;
  biometricCredentialId: string | null;
}

export interface EncryptedBackupFile {
  app: 'VAULT';
  formatVersion: 1;
  createdAt: string;
  entryCount: number;
  kdf: KdfParameters;
  salt: string;
  nonce: string;
  ciphertext: string;
}
