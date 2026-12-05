import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VaultRoutes } from '../App';
import { AccessibilityProvider } from '../context/AccessibilityContext';
import { AuthProvider } from '../context/AuthContext';
import { VaultProvider } from '../context/VaultContext';
import { encryptCredentialPayload } from '../crypto/vaultCrypto';
import {
  saveLocalEncryptedEntryAndQueue,
  vaultDb,
} from '../db/vaultDb';
import { notifyPwaNeedRefresh } from '../lib/pwa';
import type {
  CloudVaultAdapter,
  RemoteDeviceRow,
  RemoteVaultEntryRow,
  RemoteVaultMetadataRow,
} from '../sync/syncEngine';
import type { VaultMetadataRecord } from '../types/vault';

const mockUser = {
  id: '00000000-0000-4000-8000-000000000042',
  email: 'parent@example.com',
  email_confirmed_at: '2026-12-01T10:00:00.000Z',
  created_at: '2026-12-01T10:00:00.000Z',
};

const mockSession = {
  access_token: 'test-access-token',
  refresh_token: 'test-refresh-token',
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: mockUser,
};

let currentSession: typeof mockSession | null = mockSession;

const mockSupabaseClient = {
  auth: {
    async getSession() {
      return { data: { session: currentSession }, error: null };
    },
    onAuthStateChange() {
      return {
        data: {
          subscription: {
            unsubscribe() {},
          },
        },
      };
    },
    async signInWithPassword({ email }: { email: string }) {
      currentSession = {
        ...mockSession,
        user: { ...mockUser, email },
      };
      return {
        data: { user: currentSession.user, session: currentSession },
        error: null,
      };
    },
    async signUp({ email }: { email: string }) {
      currentSession = {
        ...mockSession,
        user: { ...mockUser, email },
      };
      return {
        data: { user: currentSession.user, session: currentSession },
        error: null,
      };
    },
    async signOut() {
      currentSession = null;
      return { error: null };
    },
    async updateUser() {
      return { data: { user: mockUser }, error: null };
    },
  },
};

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: true,
  toFriendlyAuthError: (err: unknown) =>
    err instanceof Error ? err.message : 'Auth error',
  getSupabaseClient: () => mockSupabaseClient,
}));

function createTestCloudAdapter(): CloudVaultAdapter {
  let metadata: RemoteVaultMetadataRow | null = null;
  const entries = new Map<string, RemoteVaultEntryRow>();
  const devices = new Map<string, RemoteDeviceRow>();

  return {
    async fetchVaultMetadata() {
      return metadata;
    },
    async upsertVaultMetadata(m: VaultMetadataRecord) {
      metadata = {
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
      return metadata;
    },
    async fetchAllEntries(userId: string) {
      return Array.from(entries.values()).filter((e) => e.user_id === userId);
    },
    async syncUpsertEntry(params) {
      const existing = entries.get(params.id);
      const now = new Date().toISOString();
      if (!existing) {
        const created: RemoteVaultEntryRow = {
          id: params.id,
          user_id: params.userId,
          encrypted_payload: params.encryptedPayload,
          encryption_nonce: params.encryptionNonce,
          record_version: Math.max(params.newVersion, 1),
          created_at: now,
          updated_at: now,
          deleted_at: params.deletedAt,
        };
        entries.set(params.id, created);
        return { status: 'synced', entry: created };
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
      entries.set(params.id, updated);
      return { status: 'synced', entry: updated };
    },
    async upsertDeviceSync(params) {
      const row: RemoteDeviceRow = {
        id: 'device-row-1',
        user_id: params.userId,
        device_identifier: params.deviceIdentifier,
        device_name: params.deviceName,
        last_synced_at: new Date().toISOString(),
        last_known_version: params.lastKnownVersion,
        revoked_at: null,
        created_at: new Date().toISOString(),
      };
      devices.set(params.deviceIdentifier, row);
      return row;
    },
    async fetchDevices(userId: string) {
      return Array.from(devices.values()).filter((d) => d.user_id === userId);
    },
    async revokeDevice() {},
  };
}

function renderFullApp(
  initialEntries: string[] = ['/'],
  cloudAdapter = createTestCloudAdapter()
) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AccessibilityProvider>
        <AuthProvider>
          <VaultProvider cloudAdapterOverride={cloudAdapter}>
            <VaultRoutes />
          </VaultProvider>
        </AuthProvider>
      </AccessibilityProvider>
    </MemoryRouter>
  );
}

describe('VAULT End-to-End UI Flows', () => {
  beforeEach(async () => {
    currentSession = mockSession;
    localStorage.clear();
    await Promise.all([
      vaultDb.vaultEntries.clear(),
      vaultDb.syncQueue.clear(),
      vaultDb.vaultMetadata.clear(),
      vaultDb.deviceState.clear(),
      vaultDb.userPreferences.clear(),
      vaultDb.entryUsageStats.clear(),
    ]);
  });

  it('completes Master Password setup, onboarding, add credential, re-authenticated Show/Copy Password, edit, and tombstone delete', async () => {
    const user = userEvent.setup();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    renderFullApp(['/setup-master-password']);

    // Wait for Master Password Setup screen
    const masterInput = await screen.findByLabelText(/^Master password$/i);
    await user.type(masterInput, 'BlueRiverTea42!');
    await user.type(
      screen.getByLabelText(/Confirm master password/i),
      'BlueRiverTea42!'
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(
      screen.getByRole('button', { name: /Create Master Password/i })
    );

    // Lands on Onboarding -> skip tutorial to Dashboard
    await screen.findByRole('heading', { name: /1\. Your Account Is Ready/i });
    await user.click(screen.getByRole('button', { name: /Skip tutorial/i }));

    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Add a credential
    await user.click(screen.getByRole('link', { name: /Add Password/i }));
    await screen.findByRole('heading', { name: /Add a New Password/i });

    await user.type(
      screen.getByLabelText(/Website or app name/i),
      'Home Insurance'
    );
    await user.type(
      screen.getByLabelText(/Username or email/i),
      'mom@home.org'
    );
    await user.type(screen.getByLabelText(/^Password/i), 'PolicySecret99!');
    await user.click(screen.getByRole('button', { name: /Personal/i }));
    await user.click(screen.getByRole('button', { name: /Save Password/i }));

    // Lands on Credential Details screen (password hidden by default)
    await screen.findByRole('heading', { name: /Home Insurance/i });
    expect(screen.queryByText('PolicySecret99!')).not.toBeInTheDocument();

    // Clicking Show Password prompts for master password re-authentication
    await user.click(screen.getByRole('button', { name: /Show Password/i }));
    const showDialog = await screen.findByRole('dialog');

    // Wrong master password is rejected
    await user.type(
      within(showDialog).getByLabelText(/^Master password$/i),
      'WrongPassword1!'
    );
    await user.click(
      within(showDialog).getByRole('button', { name: /^Show Password$/i })
    );
    await screen.findByText(/did not match/i);

    // Correct master password reveals the password
    const reauthInput = within(showDialog).getByLabelText(/^Master password$/i);
    await user.clear(reauthInput);
    await user.type(reauthInput, 'BlueRiverTea42!');
    await user.click(
      within(showDialog).getByRole('button', { name: /^Show Password$/i })
    );
    await screen.findByText('PolicySecret99!');

    // Clicking Copy Password also requires re-authentication and copies to clipboard
    await user.click(screen.getByRole('button', { name: /Copy Password/i }));
    const copyDialog = await screen.findByRole('dialog');
    await user.type(
      within(copyDialog).getByLabelText(/^Master password$/i),
      'BlueRiverTea42!'
    );
    await user.click(
      within(copyDialog).getByRole('button', { name: /^Copy Password$/i })
    );
    await waitFor(() =>
      expect(writeTextMock).toHaveBeenCalledWith('PolicySecret99!')
    );

    // Edit credential
    await user.click(screen.getByRole('link', { name: /Edit/i }));
    const titleEdit = await screen.findByLabelText(/Website or app name/i);
    await user.clear(titleEdit);
    await user.type(titleEdit, 'Home Insurance Updated');
    await user.click(screen.getByRole('button', { name: /Save Changes/i }));
    await screen.findByRole('heading', { name: /Home Insurance Updated/i });

    // Delete credential and verify scrubbed tombstone in IndexedDB
    await user.click(screen.getByRole('button', { name: /Delete/i }));
    await user.click(
      screen.getByRole('button', { name: /Yes, Delete Password/i })
    );
    await screen.findByRole('heading', { name: /My Vault/i });

    const allStored = await vaultDb.vaultEntries.toArray();
    expect(allStored).toHaveLength(1);
    expect(allStored[0].deletedAt).not.toBeNull();
  });

  it('supports Backup & Restore UI, Unlock failure & success, Conflict Resolution UI, and PWA update banner', async () => {
    const user = userEvent.setup();
    const cloud = createTestCloudAdapter();
    const { unmount } = renderFullApp(['/setup-master-password'], cloud);

    // Setup vault & add one credential
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'GardenPath55!'
    );
    await user.type(
      screen.getByLabelText(/Confirm master password/i),
      'GardenPath55!'
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(
      screen.getByRole('button', { name: /Create Master Password/i })
    );
    await screen.findByRole('heading', { name: /1\. Your Account Is Ready/i });
    await user.click(screen.getByRole('button', { name: /Skip tutorial/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Trigger PWA update notification banner
    act(() => {
      notifyPwaNeedRefresh(async () => {});
    });
    expect(
      await screen.findByRole('button', { name: /Update App/i })
    ).toBeInTheDocument();

    // Add a credential
    await user.click(screen.getByRole('link', { name: /Add Password/i }));
    await user.type(
      await screen.findByLabelText(/Website or app name/i),
      'Library Card'
    );
    await user.type(
      screen.getByLabelText(/Username or email/i),
      'reader42'
    );
    await user.type(screen.getByLabelText(/^Password/i), 'BookWorm42!');
    await user.click(screen.getByRole('button', { name: /Save Password/i }));
    await screen.findByRole('heading', { name: /Library Card/i });

    // Capture exported backup JSON by intercepting Blob/anchor click
    let capturedBackupJson = '';
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      void blob.text().then((txt) => {
        capturedBackupJson = txt;
      });
      return 'blob:mock-backup';
    });
    URL.revokeObjectURL = vi.fn();

    await user.click(screen.getByRole('link', { name: /Settings/i }));
    await user.click(
      await screen.findByRole('link', { name: /Backup & Restore/i })
    );
    await user.type(
      await screen.findByLabelText(/Confirm your Master Password/i),
      'GardenPath55!'
    );
    await user.click(
      screen.getByRole('button', { name: /Download Backup File/i })
    );
    await screen.findByText(/Saved encrypted backup file with 1 password/i);
    await waitFor(() => expect(capturedBackupJson).toContain('"app": "VAULT"'));
    expect(capturedBackupJson).not.toContain('BookWorm42!');

    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;

    // Delete the entry, then restore from the encrypted backup file!
    await user.click(screen.getByRole('link', { name: /My Vault/i }));
    await user.click(await screen.findByText('Library Card'));
    await user.click(await screen.findByRole('button', { name: /Delete/i }));
    await user.click(
      screen.getByRole('button', { name: /Yes, Delete Password/i })
    );

    await user.click(screen.getByRole('link', { name: /Settings/i }));
    await user.click(
      await screen.findByRole('link', { name: /Backup & Restore/i })
    );

    const fileInput = screen.getByLabelText(/1\. Choose your backup file/i);
    const backupFile = new File([capturedBackupJson], 'backup.vault.json', {
      type: 'application/json',
    });
    await user.upload(fileInput, backupFile);
    await user.type(
      screen.getByLabelText(/2\. Enter the Master Password/i),
      'GardenPath55!'
    );
    await user.click(
      screen.getByRole('button', { name: /Restore Passwords/i })
    );
    await screen.findByText(/Restored 1 password/i);

    // Lock vault manually and test wrong vs right unlock
    await user.click(screen.getByRole('button', { name: /Lock Vault/i }));
    await screen.findByRole('heading', { name: /Unlock Your Vault/i });

    await user.type(
      screen.getByLabelText(/^Master password$/i),
      'WrongUnlock1!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByText(/Incorrect master password/i);

    const unlockInput = screen.getByLabelText(/^Master password$/i);
    await user.clear(unlockInput);
    await user.type(unlockInput, 'GardenPath55!');
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Simulate another device editing the entry in the cloud FIRST, while this device deletes it offline
    const activeEntries = await vaultDb.vaultEntries
      .filter((e) => e.deletedAt === null)
      .toArray();
    const restoredEntry = activeEntries[0];

    const { encryptTombstonePayload, unlockVaultKey } = await import(
      '../crypto/vaultCrypto'
    );
    const meta = (await vaultDb.vaultMetadata.get(mockUser.id))!;
    const vek = await unlockVaultKey('GardenPath55!', meta, mockUser.id);
    const remoteEditEnc = await encryptCredentialPayload(
      vek,
      mockUser.id,
      restoredEntry.id,
      {
        title: 'Library Card Remote Edit',
        url: '',
        username: 'reader42',
        password: 'RemoteNewPassword99!',
        category: 'Personal',
        notes: '',
        accessCount: 0,
        lastAccessedAt: null,
      }
    );

    await cloud.syncUpsertEntry({
      id: restoredEntry.id,
      userId: mockUser.id,
      encryptedPayload: remoteEditEnc.encryptedPayload,
      encryptionNonce: remoteEditEnc.encryptionNonce,
      expectedBaseVersion: restoredEntry.recordVersion,
      newVersion: restoredEntry.recordVersion + 1,
      deletedAt: null,
    });

    const tombstoneEnc = await encryptTombstonePayload(
      vek,
      mockUser.id,
      restoredEntry.id
    );
    await saveLocalEncryptedEntryAndQueue(
      vaultDb,
      {
        ...restoredEntry,
        encryptedPayload: tombstoneEnc.encryptedPayload,
        encryptionNonce: tombstoneEnc.encryptionNonce,
        recordVersion: restoredEntry.recordVersion + 1,
        baseRemoteVersion: restoredEntry.recordVersion,
        deletedAt: new Date().toISOString(),
        syncStatus: 'pending',
      },
      'delete'
    );

    unmount();
    renderFullApp(['/unlock'], cloud);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'GardenPath55!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));

    // Dashboard alert banner MUST show the delete-vs-remote-edit conflict detected during sync
    await screen.findByText(/1 password changed on two devices/i);
    await user.click(screen.getByRole('button', { name: /Review Now/i }));

    await screen.findByText(/You deleted this password on this device/i);
    await user.click(
      screen.getByRole('button', { name: /Restore Other Device’s Version/i })
    );

    await waitFor(() =>
      expect(
        screen.queryByText(/changed on two devices/i)
      ).not.toBeInTheDocument()
    );
    expect(
      await screen.findByText('Library Card Remote Edit')
    ).toBeInTheDocument();
  });

  it('automatically locks the vault after inactivity timeout', async () => {
    const user = userEvent.setup();
    const cloud = createTestCloudAdapter();
    renderFullApp(['/setup-master-password'], cloud);

    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'AutoLockTest88!'
    );
    await user.type(
      screen.getByLabelText(/Confirm master password/i),
      'AutoLockTest88!'
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(
      screen.getByRole('button', { name: /Create Master Password/i })
    );
    await screen.findByRole('heading', { name: /1\. Your Account Is Ready/i });
    await user.click(screen.getByRole('button', { name: /Skip tutorial/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Enable fake timers and trigger activity event so the auto-lock timer is scheduled on fake timers
    vi.useFakeTimers();
    try {
      act(() => {
        fireEvent.keyDown(window, { key: 'Shift' });
      });
      await act(async () => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 500);
      });
    } finally {
      vi.useRealTimers();
    }

    await screen.findByRole('heading', { name: /Unlock Your Vault/i });
    expect(
      screen.getByText(/locked automatically because there was no activity/i)
    ).toBeInTheDocument();
  });
});
