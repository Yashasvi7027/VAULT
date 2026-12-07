import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VaultRoutes } from '../App';
import { AccessibilityProvider } from '../context/AccessibilityContext';
import { AuthProvider } from '../context/AuthContext';
import { VaultProvider } from '../context/VaultContext';
import {
  createEncryptedBackup,
  createVaultKeyBundle,
  decryptCredentialPayload,
  encryptCredentialPayload,
  encryptTombstonePayload,
} from '../crypto/vaultCrypto';
import {
  createDefaultPreferences,
  saveLocalEncryptedEntryAndQueue,
  saveUserPreferences,
  vaultDb,
} from '../db/vaultDb';
import { notifyPwaNeedRefresh } from '../lib/pwa';
import {
  mapRemoteMetadataToLocal,
  type CloudVaultAdapter,
  type RemoteDeviceRow,
  type RemoteVaultEntryRow,
  type RemoteVaultMetadataRow,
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
      const nextVersion = metadata ? metadata.metadata_version + 1 : 1;
      metadata = {
        id: metadata?.id ?? m.id,
        user_id: m.userId,
        wrapped_vault_key: m.wrappedVaultKey,
        key_wrap_nonce: m.keyWrapNonce,
        key_derivation_salt: m.keyDerivationSalt,
        key_derivation_parameters: m.keyDerivationParameters,
        encryption_version: m.encryptionVersion,
        metadata_version: nextVersion,
        created_at: metadata?.created_at ?? m.createdAt,
        updated_at: m.updatedAt,
      };
      return { status: 'synced' as const, metadata };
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
    await new Promise((resolve) => setTimeout(resolve, 0));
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

    const { unmount } = renderFullApp(['/setup-master-password']);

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
    await screen.findByRole('heading', { name: /^Home Insurance Updated$/i });

    // Delete credential and verify scrubbed tombstone in IndexedDB
    await user.click(await screen.findByRole('button', { name: /Delete/i }));
    await user.click(
      screen.getByRole('button', { name: /Yes, Delete Password/i })
    );
    await screen.findByRole('heading', { name: /My Vault/i });

    const allStored = await vaultDb.vaultEntries.toArray();
    expect(allStored).toHaveLength(1);
    expect(allStored[0].deletedAt).not.toBeNull();
    unmount();
  });

  it('supports Backup & Restore UI, Unlock failure & success, Conflict Resolution UI, and PWA update banner', async () => {
    const user = userEvent.setup();
    const cloud = createTestCloudAdapter();
    const { unmount } = renderFullApp(['/setup-master-password'], cloud);

    // Setup vault & add one credential
    await screen.findByRole('heading', { name: /Create Your Master Password/i });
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
    await screen.findByRole('heading', { name: /My Vault/i });

    await user.click(screen.getByRole('link', { name: /Settings/i }));
    await user.click(
      await screen.findByRole('link', { name: /Backup & Restore/i })
    );

    const fileInput = await screen.findByLabelText(/1\. Choose your backup file/i);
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

    // Since Library Card was previously deleted, VAULT asks for confirmation first
    await screen.findByText(/Some passwords in this backup were deleted earlier/i);
    const restoreCheckbox = screen.getByRole('checkbox', {
      name: /Restore “Library Card”/i,
    });
    expect(restoreCheckbox).not.toBeChecked();
    await user.click(restoreCheckbox);
    await user.click(screen.getByRole('button', { name: /Confirm Restore/i }));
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
      screen.getAllByText(/locked automatically because there was no activity/i)
        .length
    ).toBeGreaterThanOrEqual(1);
  });

  it('supports account registration, sign out, and sign back in with separate master password unlock', async () => {
    const user = userEvent.setup();
    const cloud = createTestCloudAdapter();
    currentSession = null;

    renderFullApp(['/register'], cloud);

    await user.type(
      await screen.findByLabelText(/Email address/i),
      'grandma@example.com'
    );
    await user.type(
      screen.getByLabelText(/^Account sign-in password/i),
      'AccountLogin123!'
    );
    await user.type(
      screen.getByLabelText(/Confirm account password/i),
      'AccountLogin123!'
    );
    await user.click(screen.getByRole('button', { name: /Create Account/i }));

    // Proceeds to Master Password setup
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'SeparateMaster99!'
    );
    await user.type(
      screen.getByLabelText(/Confirm master password/i),
      'SeparateMaster99!'
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(
      screen.getByRole('button', { name: /Create Master Password/i })
    );

    await screen.findByRole('heading', { name: /1\. Your Account Is Ready/i });
    await user.click(screen.getByRole('button', { name: /Skip tutorial/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Sign out via header Menu -> Sign Out
    await user.click(screen.getByRole('button', { name: /Menu/i }));
    await user.click(screen.getByRole('menuitem', { name: /Sign Out/i }));
    await screen.findByRole('heading', { name: /VAULT/i });

    // Sign back in on /login -> lands on /unlock -> unlocks with separate Master Password
    await user.click(
      screen.getByRole('link', { name: /I Already Have an Account/i })
    );
    await user.type(
      await screen.findByLabelText(/Email address/i),
      'grandma@example.com'
    );
    await user.type(
      screen.getByLabelText(/Account password/i),
      'AccountLogin123!'
    );
    await user.click(screen.getByRole('button', { name: /^Sign In$/i }));

    await screen.findByRole('heading', { name: /Unlock Your Vault/i });
    await user.type(
      screen.getByLabelText(/^Master password$/i),
      'SeparateMaster99!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });
  });

  it('prevents tombstone conflicts and newer-password overwrites when Phone A deletes/edits and new Laptop B restores an encrypted backup', async () => {
    const user = userEvent.setup();
    const cloud = createTestCloudAdapter();
    const masterPw = 'PhoneLaptopSync99!';

    // 1. Phone A sets up vault, saves Family Bank & Grandma Email, and creates an encrypted backup
    const { vaultKey: phoneKey, metadata } = await createVaultKeyBundle(
      masterPw,
      mockUser.id
    );
    await cloud.upsertVaultMetadata(metadata);

    const idBank = crypto.randomUUID();
    const idEmail = crypto.randomUUID();
    const tBackup = '2026-12-01T10:00:00.000Z';
    const tLater = '2026-12-02T12:00:00.000Z';

    const bankPayload = {
      title: 'Family Bank',
      url: 'https://familybank.example',
      username: 'mom@family.org',
      password: 'BankPassV1!',
      category: 'Banking' as const,
      notes: 'Joint savings',
      accessCount: 0,
      lastAccessedAt: null,
    };
    const emailV1Payload = {
      title: 'Grandma Email',
      url: 'https://mail.example',
      username: 'grandma@family.org',
      password: 'EmailPassV1!',
      category: 'Email' as const,
      notes: 'Primary email',
      accessCount: 0,
      lastAccessedAt: null,
    };

    const backupBundle = await createEncryptedBackup(
      [
        {
          id: idBank,
          createdAt: tBackup,
          updatedAt: tBackup,
          payload: bankPayload,
        },
        {
          id: idEmail,
          createdAt: tBackup,
          updatedAt: tBackup,
          payload: emailV1Payload,
        },
      ],
      masterPw
    );
    const backupJson = JSON.stringify(backupBundle);

    // 2. Phone A updates Grandma Email to EmailPassV2! and deletes Family Bank (tombstone) in the cloud
    const encEmailV2 = await encryptCredentialPayload(
      phoneKey,
      mockUser.id,
      idEmail,
      { ...emailV1Payload, password: 'EmailPassV2!' }
    );
    await cloud.syncUpsertEntry({
      id: idEmail,
      userId: mockUser.id,
      encryptedPayload: encEmailV2.encryptedPayload,
      encryptionNonce: encEmailV2.encryptionNonce,
      expectedBaseVersion: 0,
      newVersion: 2,
      deletedAt: null,
    });

    const bankTombstone = await encryptTombstonePayload(
      phoneKey,
      mockUser.id,
      idBank
    );
    await cloud.syncUpsertEntry({
      id: idBank,
      userId: mockUser.id,
      encryptedPayload: bankTombstone.encryptedPayload,
      encryptionNonce: bankTombstone.encryptionNonce,
      expectedBaseVersion: 0,
      newVersion: 2,
      deletedAt: tLater,
    });

    // 3. Brand-new Laptop B (empty local IndexedDB!) unlocks and syncs cloud state, then restores Phone A's backup
    await saveUserPreferences(vaultDb, {
      ...createDefaultPreferences(mockUser.id),
      onboardingCompleted: true,
    });
    renderFullApp(['/unlock'], cloud);

    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      masterPw
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Laptop B now has Grandma Email (newer v2) and Family Bank tombstone locally
    await user.click(screen.getByRole('link', { name: /^Settings$/i }));
    await user.click(
      await screen.findByRole('link', { name: /Backup & Restore/i })
    );

    const fileInput = await screen.findByLabelText(
      /1\. Choose your backup file/i
    );
    await user.upload(
      fileInput,
      new File([backupJson], 'phone-backup.vault.json', {
        type: 'application/json',
      })
    );
    await user.type(
      screen.getByLabelText(/2\. Enter the Master Password/i),
      masterPw
    );
    await user.click(
      screen.getByRole('button', { name: /Restore Passwords/i })
    );

    // 1) VAULT informs the user that Family Bank was previously deleted & leaves it unchecked by default
    await screen.findByText(/Some passwords in this backup were deleted earlier/i);
    const familyBankBox = screen.getByRole('checkbox', {
      name: /Restore “Family Bank”/i,
    });
    expect(familyBankBox).not.toBeChecked();

    // Confirm WITHOUT checking Family Bank -> deleted password stays deleted, newer Grandma Email kept safe
    await user.click(screen.getByRole('button', { name: /Confirm Restore/i }));
    await screen.findByText(
      /Restored 0 passwords \(1 already in your vault were skipped; 1 previously deleted stayed deleted\)/i
    );

    // 2) Now re-open and intentionally check Family Bank to bring it back safely under a fresh ID
    await user.type(
      screen.getByLabelText(/2\. Enter the Master Password/i),
      masterPw
    );
    await user.click(
      screen.getByRole('button', { name: /Restore Passwords/i })
    );
    await screen.findByText(/Some passwords in this backup were deleted earlier/i);
    await user.click(
      screen.getByRole('checkbox', { name: /Restore “Family Bank”/i })
    );
    await user.click(screen.getByRole('button', { name: /Confirm Restore/i }));

    // Grandma Email is skipped (newer password preserved), Family Bank is restored with a fresh UUID
    await screen.findByText(
      /Restored 1 password \(1 already in your vault were skipped\)/i
    );

    // Sync status must remain clean with zero conflicts!
    await user.click(screen.getByRole('link', { name: /My Vault/i }));
    await screen.findByText('Family Bank');
    await screen.findByText('Grandma Email');
    expect(
      screen.queryByText(/changed on two devices/i)
    ).not.toBeInTheDocument();

    // Verify in IndexedDB and Cloud that:
    // - idBank tombstone is still deleted (never resurrected)
    // - restored Family Bank got a fresh UUID !== idBank with Banking category & notes preserved
    // - Grandma Email still holds newer EmailPassV2!
    const allLocalRows = await vaultDb.vaultEntries.toArray();
    const oldBankTombstone = allLocalRows.find((r) => r.id === idBank);
    expect(oldBankTombstone?.deletedAt).toBe(tLater);

    const activeBankRow = allLocalRows.find(
      (r) => r.id !== idBank && r.id !== idEmail && r.deletedAt === null
    );
    expect(activeBankRow).toBeDefined();
    expect(activeBankRow!.id).not.toBe(idBank);

    const restoredBankDecrypted = await decryptCredentialPayload(
      phoneKey,
      mockUser.id,
      activeBankRow!.id,
      activeBankRow!.encryptedPayload,
      activeBankRow!.encryptionNonce
    );
    expect(restoredBankDecrypted.title).toBe('Family Bank');
    expect(restoredBankDecrypted.password).toBe('BankPassV1!');
    expect(restoredBankDecrypted.category).toBe('Banking');
    expect(restoredBankDecrypted.notes).toBe('Joint savings');

    const activeEmailRow = allLocalRows.find((r) => r.id === idEmail)!;
    const emailDecrypted = await decryptCredentialPayload(
      phoneKey,
      mockUser.id,
      idEmail,
      activeEmailRow.encryptedPayload,
      activeEmailRow.encryptionNonce
    );
    expect(emailDecrypted.password).toBe('EmailPassV2!');

    await waitFor(async () => {
      const cloudEntries = await cloud.fetchAllEntries(mockUser.id);
      expect(cloudEntries).toHaveLength(3);
      expect(
        cloudEntries.find((e) => e.id === idBank)?.deleted_at
      ).toBe(tLater);
      expect(
        cloudEntries.find((e) => e.id === activeBankRow!.id)?.deleted_at
      ).toBeNull();
    });
  });

  it('prevents conflicts when Phone A deletes offline and new Laptop B restores backup offline before both sync', async () => {
    const user = userEvent.setup();
    const cloud = createTestCloudAdapter();
    const masterPw = 'OfflinePhoneLaptop7!';

    const { vaultKey: phoneKey, metadata } = await createVaultKeyBundle(
      masterPw,
      mockUser.id
    );
    const cloudInitMeta = await cloud.upsertVaultMetadata(metadata);

    const idBank = crypto.randomUUID();
    const tBackup = '2026-12-01T10:00:00.000Z';
    const backupBundle = await createEncryptedBackup(
      [
        {
          id: idBank,
          createdAt: tBackup,
          updatedAt: tBackup,
          payload: {
            title: 'Offline Deleted Bank',
            url: 'https://bank.example',
            username: 'dad@family.org',
            password: 'OfflineBankPass1!',
            category: 'Banking',
            notes: 'Keep safe',
            accessCount: 0,
            lastAccessedAt: null,
          },
        },
      ],
      masterPw
    );

    // Phone A already deleted idBank and synced tombstone to cloud before Laptop B pulls
    const bankTombstone = await encryptTombstonePayload(
      phoneKey,
      mockUser.id,
      idBank
    );
    await cloud.syncUpsertEntry({
      id: idBank,
      userId: mockUser.id,
      encryptedPayload: bankTombstone.encryptedPayload,
      encryptionNonce: bankTombstone.encryptionNonce,
      expectedBaseVersion: 0,
      newVersion: 2,
      deletedAt: '2026-12-03T09:00:00.000Z',
    });

    // Laptop B is offline during restore (so it has NOT pulled idBank tombstone yet!)
    const originalOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', {
      value: false,
      configurable: true,
    });

    try {
      await vaultDb.vaultMetadata.put(
        mapRemoteMetadataToLocal(cloudInitMeta.metadata)
      );
      await saveUserPreferences(vaultDb, {
        ...createDefaultPreferences(mockUser.id),
        onboardingCompleted: true,
      });

      renderFullApp(['/unlock'], cloud);
      await user.type(
        await screen.findByLabelText(/^Master password$/i),
        masterPw
      );
      await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
      await screen.findByRole('heading', { name: /Your Password Vault/i });

      await user.click(screen.getByRole('link', { name: /^Settings$/i }));
      await user.click(
        await screen.findByRole('link', { name: /Backup & Restore/i })
      );

      await user.upload(
        await screen.findByLabelText(/1\. Choose your backup file/i),
        new File([JSON.stringify(backupBundle)], 'offline-backup.vault.json', {
          type: 'application/json',
        })
      );
      await user.type(
        screen.getByLabelText(/2\. Enter the Master Password/i),
        masterPw
      );
      await user.click(
        screen.getByRole('button', { name: /Restore Passwords/i })
      );
      await screen.findByText(/Restored 1 password/i);

      // Reconnect Laptop B to internet and sync
      Object.defineProperty(navigator, 'onLine', {
        value: true,
        configurable: true,
      });
      act(() => {
        window.dispatchEvent(new Event('online'));
      });

      await waitFor(async () => {
        const rows = await vaultDb.vaultEntries.toArray();
        const tombstone = rows.find((r) => r.id === idBank);
        const restored = rows.find((r) => r.id !== idBank && r.deletedAt === null);
        expect(tombstone?.deletedAt).not.toBeNull();
        expect(restored?.syncStatus).toBe('synced');
        expect(rows.some((r) => r.syncStatus === 'conflict')).toBe(false);
      });
    } finally {
      Object.defineProperty(navigator, 'onLine', {
        value: originalOnLine,
        configurable: true,
      });
    }
  });
});
