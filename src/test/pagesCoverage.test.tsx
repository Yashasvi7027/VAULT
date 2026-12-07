import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VaultRoutes } from '../App';
import { AccessibilityProvider } from '../context/AccessibilityContext';
import { AuthProvider } from '../context/AuthContext';
import { VaultProvider } from '../context/VaultContext';
import {
  createVaultKeyBundle,
  encryptCredentialPayload,
  unlockVaultKey,
} from '../crypto/vaultCrypto';
import {
  createDefaultPreferences,
  saveLocalEncryptedEntryAndQueue,
  saveUserPreferences,
  vaultDb,
} from '../db/vaultDb';
import {
  mapRemoteMetadataToLocal,
  type CloudVaultAdapter,
  type RemoteDeviceRow,
  type RemoteVaultEntryRow,
  type RemoteVaultMetadataRow,
} from '../sync/syncEngine';
import type { VaultMetadataRecord } from '../types/vault';

const mockUser = {
  id: '00000000-0000-4000-8000-000000000099',
  email: 'family@example.com',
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
const resendSpy = vi.fn().mockResolvedValue({ error: null });
const updateUserSpy = vi
  .fn()
  .mockResolvedValue({ data: { user: mockUser }, error: null });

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
    resend: resendSpy,
    updateUser: updateUserSpy,
    async signOut() {
      currentSession = null;
      return { error: null };
    },
  },
};

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: true,
  toFriendlyAuthError: (err: unknown) =>
    err instanceof Error ? err.message : 'Auth error',
  getSupabaseClient: () => mockSupabaseClient,
}));

function createMockCloud(options?: { failSync?: boolean }) {
  let metadata: RemoteVaultMetadataRow | null = null;
  const entries = new Map<string, RemoteVaultEntryRow>();
  const devices: RemoteDeviceRow[] = [
    {
      id: 'dev-remote-phone',
      user_id: mockUser.id,
      device_identifier: 'phone-xyz-999',
      device_name: 'iPhone (Safari)',
      last_synced_at: '2026-12-05T18:00:00.000Z',
      last_known_version: 2,
      revoked_at: null,
      created_at: '2026-12-01T10:00:00.000Z',
    },
  ];
  const revokeSpy = vi.fn(async (_userId: string, deviceId: string) => {
    const target = devices.find((d) => d.id === deviceId);
    if (target) target.revoked_at = new Date().toISOString();
  });

  const adapter: CloudVaultAdapter = {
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
      if (options?.failSync) {
        throw new Error('Temporary cloud outage');
      }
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
      const existing = devices.find(
        (d) => d.device_identifier === params.deviceIdentifier
      );
      if (existing) {
        existing.last_synced_at = new Date().toISOString();
        existing.last_known_version = params.lastKnownVersion;
        return existing;
      }
      const row: RemoteDeviceRow = {
        id: `dev-${crypto.randomUUID()}`,
        user_id: params.userId,
        device_identifier: params.deviceIdentifier,
        device_name: params.deviceName,
        last_synced_at: new Date().toISOString(),
        last_known_version: params.lastKnownVersion,
        revoked_at: null,
        created_at: new Date().toISOString(),
      };
      devices.push(row);
      return row;
    },
    async fetchDevices(userId: string) {
      return devices.filter((d) => d.user_id === userId);
    },
    revokeDevice: revokeSpy,
  };

  return { adapter, revokeSpy };
}

async function seedUnlockedVaultData(
  masterPassword: string,
  cloud: CloudVaultAdapter
) {
  const { vaultKey, metadata } = await createVaultKeyBundle(
    masterPassword,
    mockUser.id
  );
  const savedMeta = await cloud.upsertVaultMetadata(metadata);
  await vaultDb.vaultMetadata.put(mapRemoteMetadataToLocal(savedMeta.metadata));
  await saveUserPreferences(vaultDb, {
    ...createDefaultPreferences(mockUser.id),
    onboardingCompleted: true,
  });

  const items = [
    {
      id: crypto.randomUUID(),
      title: 'City National Bank',
      url: 'https://citybank.example',
      username: 'dad.bank@example.com',
      password: 'BankPassword1!',
      category: 'Banking' as const,
      notes: 'Checking account',
    },
    {
      id: crypto.randomUUID(),
      title: 'Family Gmail',
      url: 'https://mail.google.com',
      username: 'family.mail@gmail.com',
      password: 'EmailPassword2!',
      category: 'Email' as const,
      notes: '',
    },
  ];

  for (const item of items) {
    const enc = await encryptCredentialPayload(vaultKey, mockUser.id, item.id, {
      title: item.title,
      url: item.url,
      username: item.username,
      password: item.password,
      category: item.category,
      notes: item.notes,
      accessCount: 0,
      lastAccessedAt: null,
    });
    const now = new Date().toISOString();
    await saveLocalEncryptedEntryAndQueue(
      vaultDb,
      {
        id: item.id,
        userId: mockUser.id,
        encryptedPayload: enc.encryptedPayload,
        encryptionNonce: enc.encryptionNonce,
        recordVersion: 1,
        baseRemoteVersion: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        syncStatus: 'pending',
        lastSyncError: null,
      },
      'upsert'
    );
  }
}

function renderRoutes(initialEntries: string[], cloud: CloudVaultAdapter) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AccessibilityProvider>
        <AuthProvider>
          <VaultProvider cloudAdapterOverride={cloud}>
            <VaultRoutes />
          </VaultProvider>
        </AuthProvider>
      </AccessibilityProvider>
    </MemoryRouter>
  );
}

describe('VAULT Remaining UI Pages Coverage', () => {
  beforeEach(async () => {
    currentSession = mockSession;
    localStorage.clear();
    resendSpy.mockClear();
    updateUserSpy.mockClear();
    await Promise.all([
      vaultDb.vaultEntries.clear(),
      vaultDb.syncQueue.clear(),
      vaultDb.vaultMetadata.clear(),
      vaultDb.deviceState.clear(),
      vaultDb.userPreferences.clear(),
      vaultDb.entryUsageStats.clear(),
    ]);
  });

  it('VerifyEmailPage handles resend validation, resend action, and check-verified feedback', async () => {
    const user = userEvent.setup();
    currentSession = null;
    const { adapter } = createMockCloud();

    const { container } = renderRoutes(['/verify-email'], adapter);
    expect(
      await screen.findByRole('heading', { name: /Check Your Email Inbox/i })
    ).toBeInTheDocument();

    // Blank email validation
    await user.click(screen.getByRole('button', { name: /Resend Link/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/enter your email/i);

    // Valid resend
    await user.type(
      screen.getByLabelText(/Did not receive the email\?/i),
      'parent@example.com'
    );
    await user.click(screen.getByRole('button', { name: /Resend Link/i }));
    await waitFor(() =>
      expect(resendSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'signup', email: 'parent@example.com' })
      )
    );
    expect(
      await screen.findByText(/sent a fresh verification email/i)
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /I Verified My Email/i })
    );
    expect(
      await screen.findByText(/already clicked the confirmation link/i)
    ).toBeInTheDocument();

    const axeRes = await axe.run(container);
    expect(
      axeRes.violations.filter(
        (v) => v.impact === 'critical' || v.impact === 'serious'
      )
    ).toHaveLength(0);
  });

  it('SearchPage and CategoryPage filter, search, and browse saved credentials', async () => {
    const user = userEvent.setup();
    const { adapter } = createMockCloud();
    await seedUnlockedVaultData('FamilyVaultMaster99!', adapter);

    renderRoutes(['/unlock'], adapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'FamilyVaultMaster99!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Navigate to SearchPage
    await user.click(screen.getByRole('link', { name: /^Search$/i }));
    await screen.findByRole('heading', { name: /Search Your Passwords/i });
    expect(screen.getByText('City National Bank')).toBeInTheDocument();
    expect(screen.getByText('Family Gmail')).toBeInTheDocument();

    // Filter by query
    await user.type(screen.getByLabelText(/Search by website/i), 'City');
    expect(screen.getByText('City National Bank')).toBeInTheDocument();
    expect(screen.queryByText('Family Gmail')).not.toBeInTheDocument();

    // Filter by category dropdown
    await user.clear(screen.getByLabelText(/Search by website/i));
    await user.selectOptions(screen.getByLabelText(/Folder:/i), 'Email');
    expect(screen.getByText('Family Gmail')).toBeInTheDocument();
    expect(screen.queryByText('City National Bank')).not.toBeInTheDocument();

    // Navigate to CategoryPage
    await user.click(screen.getByRole('link', { name: /^Categories$/i }));
    await screen.findByRole('heading', { name: /^Categories$/i });
    await user.click(screen.getByRole('link', { name: /Banking/i }));
    await screen.findByRole('heading', { name: /^Banking$/i });
    expect(screen.getByText('City National Bank')).toBeInTheDocument();
    expect(screen.queryByText('Family Gmail')).not.toBeInTheDocument();
  });

  it('SecuritySettingsPage updates auto-lock/accessibility preferences and re-wraps Master Password', async () => {
    const user = userEvent.setup();
    const { adapter } = createMockCloud();
    await seedUnlockedVaultData('OldMasterPass11!', adapter);

    renderRoutes(['/unlock'], adapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'OldMasterPass11!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    await user.click(screen.getByRole('link', { name: /^Settings$/i }));
    await screen.findByRole('heading', {
      name: /Security & Comfort Settings/i,
    });

    // Update auto-lock and large text preferences
    await user.selectOptions(
      screen.getByLabelText(/Lock vault automatically after inactivity/i),
      '5'
    );
    await user.click(screen.getByLabelText(/Larger Text Size/i));
    await waitFor(() =>
      expect(
        document.documentElement.classList.contains('vault-large-text')
      ).toBe(true)
    );

    // Change Master Password (re-wrap VEK)
    await user.type(
      screen.getByLabelText(/^Current master password$/i),
      'OldMasterPass11!'
    );
    await user.type(
      screen.getByLabelText(/^New master password$/i),
      'NewMasterPass22!'
    );
    await user.type(
      screen.getByLabelText(/^Confirm new master password$/i),
      'NewMasterPass22!'
    );
    await user.click(
      screen.getByRole('button', { name: /Update Master Password/i })
    );
    await screen.findByText(/master password was updated/i);

    // Verify updated metadata unlocks with NEW password and rejects OLD password
    const updatedMeta = (await vaultDb.vaultMetadata.get(mockUser.id))!;
    await expect(
      unlockVaultKey('OldMasterPass11!', updatedMeta, mockUser.id)
    ).rejects.toThrow();
    const key = await unlockVaultKey(
      'NewMasterPass22!',
      updatedMeta,
      mockUser.id
    );
    expect(key).toBeDefined();
  });

  it('AccountSettingsPage updates account password and ConnectedDevicesPage revokes a remote device', async () => {
    const user = userEvent.setup();
    const { adapter, revokeSpy } = createMockCloud();
    await seedUnlockedVaultData('DeviceAccountPass1!', adapter);

    renderRoutes(['/unlock'], adapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'DeviceAccountPass1!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Open Account Settings via Menu
    await user.click(screen.getByRole('button', { name: /Menu/i }));
    await user.click(screen.getByRole('menuitem', { name: /Account Settings/i }));
    await screen.findByRole('heading', { name: /Account Settings/i });
    expect(screen.getByText('family@example.com')).toBeInTheDocument();

    await user.type(
      screen.getByLabelText(/^New account password$/i),
      'UpdatedAccountPw99!'
    );
    await user.type(
      screen.getByLabelText(/^Confirm new account password$/i),
      'UpdatedAccountPw99!'
    );
    await user.click(
      screen.getByRole('button', { name: /Update Account Password/i })
    );
    await waitFor(() =>
      expect(updateUserSpy).toHaveBeenCalledWith({
        password: 'UpdatedAccountPw99!',
      })
    );
    await screen.findByText(/account sign-in password was updated/i);

    // Open Connected Devices via Menu
    await user.click(screen.getByRole('button', { name: /Menu/i }));
    await user.click(
      screen.getByRole('menuitem', { name: /Connected Devices/i })
    );
    await screen.findByRole('heading', { name: /Connected Devices/i });
    await screen.findByText('iPhone (Safari)');

    await user.click(screen.getByRole('button', { name: /Remove Device/i }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/iPhone \(Safari\)/i);
    await user.click(
      within(dialog).getByRole('button', { name: /^Remove Device$/i })
    );
    await waitFor(() =>
      expect(revokeSpy).toHaveBeenCalledWith(
        mockUser.id,
        'dev-remote-phone',
        expect.objectContaining({
          deviceIdentifier: expect.any(String),
          deviceToken: expect.any(String),
        })
      )
    );
  });

  it('SyncStatusPage displays per-item retryCount and lastError when cloud sync fails', async () => {
    const user = userEvent.setup();
    const { adapter } = createMockCloud({ failSync: true });
    await seedUnlockedVaultData('SyncStatusPass77!', adapter);

    renderRoutes(['/unlock'], adapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'SyncStatusPass77!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Open Sync Status via Menu -> Sync Status
    await user.click(screen.getByRole('button', { name: /Menu/i }));
    await user.click(screen.getByRole('menuitem', { name: /Sync Status/i }));
    await screen.findByRole('heading', { name: /Synchronization Status/i });

    // Confirm failed retry tracking is surfaced in UI
    expect(
      await screen.findByText(/Last Sync Encountered a Problem/i)
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Retries: 1/i).length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText(/Temporary cloud outage/i).length
    ).toBeGreaterThanOrEqual(1);
  });
});
