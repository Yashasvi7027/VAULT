import { createContext, useContext } from 'react';
import type { Session } from '@supabase/supabase-js';
import type {
  CredentialPayload,
  DecryptedCredential,
  DeviceSyncRecord,
  EncryptedBackupFile,
  SyncQueueItem,
  SyncStatus,
  UserPreferences,
  VaultMetadataRecord,
} from '../types/vault';

export interface ToastNotification {
  id: string;
  message: string;
  tone: 'success' | 'info' | 'error';
}

export interface AccessibilityContextValue {
  largeText: boolean;
  setLargeText: (enabled: boolean) => void;
  voiceGuidance: boolean;
  setVoiceGuidance: (enabled: boolean) => void;
  announcement: string;
  toasts: ToastNotification[];
  announce: (
    message: string,
    options?: {
      tone?: 'success' | 'info' | 'error';
      speak?: boolean;
      showToast?: boolean;
    }
  ) => void;
  dismissToast: (id: string) => void;
  speakGuidance: (text: string) => void;
  stopVoice: () => void;
}

export const AccessibilityReactContext =
  createContext<AccessibilityContextValue | null>(null);

export function useAccessibility(): AccessibilityContextValue {
  const ctx = useContext(AccessibilityReactContext);
  if (!ctx) {
    throw new Error(
      'useAccessibility must be used inside AccessibilityProvider'
    );
  }
  return ctx;
}

export interface AuthUserSummary {
  id: string;
  email: string;
  emailConfirmedAt: string | null;
  createdAt: string;
}

export interface AuthContextValue {
  user: AuthUserSummary | null;
  session: Session | null;
  loading: boolean;
  isOfflineSession: boolean;
  sessionExpiredNotice: string | null;
  clearSessionExpiredNotice: () => void;
  isPasswordRecovery: boolean;
  clearPasswordRecovery: () => void;
  pendingVerificationEmail: string | null;
  isConfigured: boolean;
  register: (
    email: string,
    accountPassword: string
  ) => Promise<{ needsEmailVerification: boolean; error?: string }>;
  resendVerificationEmail: (
    email: string
  ) => Promise<{ ok: boolean; error?: string }>;
  login: (
    email: string,
    accountPassword: string
  ) => Promise<{ ok: boolean; needsVerification?: boolean; error?: string }>;
  sendPasswordReset: (
    email: string
  ) => Promise<{ ok: boolean; error?: string }>;
  updateAccountPassword: (
    newPassword: string
  ) => Promise<{ ok: boolean; error?: string }>;
  logout: (notice?: string) => Promise<void>;
  refreshSession: () => Promise<void>;
}

export const AuthReactContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthReactContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}

export interface NewCredentialInput {
  title: string;
  url: string;
  username: string;
  password: string;
  category: CredentialPayload['category'];
  notes: string;
}

export interface BackupRestorePreviewItem {
  id: string;
  title: string;
  username: string;
  category: CredentialPayload['category'];
  deletedAt: string | null;
  status: 'new' | 'previously-deleted' | 'newer-exists' | 'duplicate';
}

export interface BackupRestorePreview {
  totalEntries: number;
  items: BackupRestorePreviewItem[];
}

export interface VaultContextValue {
  vaultMetadata: VaultMetadataRecord | null;
  hasVaultSetup: boolean;
  checkingMetadata: boolean;
  isUnlocked: boolean;
  isOnline: boolean;
  isSyncing: boolean;
  syncStatus: SyncStatus;
  pendingSyncCount: number;
  conflictCount: number;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  deviceIdentifier: string | null;
  deviceName: string | null;
  credentials: DecryptedCredential[];
  conflictCredentials: DecryptedCredential[];
  syncQueueItems: SyncQueueItem[];
  preferences: UserPreferences;
  lockReason: string | null;
  setupMasterPassword: (masterPassword: string) => Promise<void>;
  unlockVault: (masterPassword: string) => Promise<void>;
  lockVault: (reason?: string) => void;
  verifyMasterPassword: (masterPassword: string) => Promise<boolean>;
  changeMasterPassword: (
    currentMasterPassword: string,
    newMasterPassword: string
  ) => Promise<void>;
  addCredential: (input: NewCredentialInput) => Promise<DecryptedCredential>;
  updateCredential: (
    id: string,
    input: NewCredentialInput
  ) => Promise<DecryptedCredential>;
  deleteCredential: (id: string) => Promise<void>;
  recordCredentialAccess: (id: string) => Promise<void>;
  resolveConflict: (
    id: string,
    strategy: 'keep-local' | 'keep-remote' | 'keep-both'
  ) => Promise<void>;
  resolveMetadataConflict: (
    strategy: 'keep-local' | 'keep-remote',
    cloudMasterPassword?: string
  ) => Promise<void>;
  resolveIndependentSetupConflict: (
    cloudMasterPassword: string
  ) => Promise<{ mergedCount: number }>;
  syncNow: () => Promise<void>;
  updatePreferences: (patch: Partial<UserPreferences>) => Promise<void>;
  exportEncryptedBackup: (
    masterPassword: string
  ) => Promise<EncryptedBackupFile>;
  previewEncryptedBackup: (
    rawBackupJson: string,
    backupMasterPassword: string
  ) => Promise<BackupRestorePreview>;
  importEncryptedBackup: (
    rawBackupJson: string,
    backupMasterPassword: string,
    options?: { restoreDeletedIds?: string[] }
  ) => Promise<{
    restoredCount: number;
    skippedDuplicates: number;
    skippedDeleted: number;
  }>;
  fetchConnectedDevices: () => Promise<DeviceSyncRecord[]>;
  revokeConnectedDevice: (deviceId: string) => Promise<void>;
}

export const VaultReactContext = createContext<VaultContextValue | null>(null);

export function useVault(): VaultContextValue {
  const ctx = useContext(VaultReactContext);
  if (!ctx) {
    throw new Error('useVault must be used inside VaultProvider');
  }
  return ctx;
}
