import { act, render, screen, waitFor } from '@testing-library/react';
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
  rewrapVaultKey,
  unlockVaultKey,
} from '../crypto/vaultCrypto';
import {
  createDefaultPreferences,
  getLocalEntriesForUser,
  getOrCreateDeviceState,
  saveLocalEncryptedEntryAndQueue,
  saveUserPreferences,
  VaultDatabase,
  vaultDb,
} from '../db/vaultDb';
import {
  createSupabaseCloudAdapter,
  mapRemoteMetadataToLocal,
  runCloudSync,
  type CloudVaultAdapter,
  type RemoteDeviceRow,
  type RemoteVaultEntryRow,
  type RemoteVaultMetadataRow,
} from '../sync/syncEngine';
import type { VaultMetadataRecord } from '../types/vault';

const mockUser = {
  id: '00000000-0000-4000-8000-000000000777',
  email: 'recovery@example.com',
  email_confirmed_at: '2026-12-01T10:00:00.000Z',
  created_at: '2026-12-01T10:00:00.000Z',
};

const mockSession = {
  access_token: 'token-1',
  refresh_token: 'refresh-1',
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: mockUser,
};

let currentSession: typeof mockSession | null = mockSession;
let authStateCallback:
  | ((event: string, session: typeof mockSession | null) => void)
  | null = null;

const updateUserSpy = vi
  .fn()
  .mockResolvedValue({ data: { user: mockUser }, error: null });
const signOutSpy = vi.fn().mockResolvedValue({ error: null });

const mockSupabaseClient = {
  auth: {
    async getSession() {
      return { data: { session: currentSession }, error: null };
    },
    onAuthStateChange(
      cb: (event: string, session: typeof mockSession | null) => void
    ) {
      authStateCallback = cb;
      return {
        data: {
          subscription: {
            unsubscribe() {
              authStateCallback = null;
            },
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
    updateUser: updateUserSpy,
    async signOut(options?: { scope?: 'global' | 'local' | 'others' }) {
      await signOutSpy(options);
      currentSession = null;
      authStateCallback?.('SIGNED_OUT', null);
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

function createRevocableCloudAdapter() {
  let metadata: RemoteVaultMetadataRow | null = null;
  const entries = new Map<string, RemoteVaultEntryRow>();
  const devices = new Map<string, RemoteDeviceRow>();

  const adapter: CloudVaultAdapter = {
    async fetchVaultMetadata() {
      return metadata;
    },
    async upsertVaultMetadata(m: VaultMetadataRecord) {
      const expectedBase = m.baseRemoteVersion ?? 0;
      if (!metadata) {
        if (expectedBase !== 0) {
          throw new Error(
            'METADATA_VERSION_INVALID: Initial vault setup requires expected base version 0.'
          );
        }
        metadata = {
          id: 'db-generated-meta-uuid',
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
        return { status: 'synced' as const, metadata };
      }

      if (expectedBase !== metadata.metadata_version) {
        return { status: 'conflict' as const, metadata };
      }

      metadata = {
        ...metadata,
        wrapped_vault_key: m.wrappedVaultKey,
        key_wrap_nonce: m.keyWrapNonce,
        key_derivation_salt: m.keyDerivationSalt,
        key_derivation_parameters: m.keyDerivationParameters,
        encryption_version: m.encryptionVersion,
        metadata_version: metadata.metadata_version + 1,
        updated_at: m.updatedAt,
      };
      return { status: 'synced' as const, metadata };
    },
    async fetchAllEntries(userId: string) {
      return Array.from(entries.values()).filter((e) => e.user_id === userId);
    },
    async syncUpsertEntry(params) {
      const now = new Date().toISOString();
      const row: RemoteVaultEntryRow = {
        id: params.id,
        user_id: params.userId,
        encrypted_payload: params.encryptedPayload,
        encryption_nonce: params.encryptionNonce,
        record_version: params.newVersion,
        created_at: now,
        updated_at: now,
        deleted_at: params.deletedAt,
      };
      entries.set(params.id, row);
      return { status: 'synced', entry: row };
    },
    async upsertDeviceSync(params) {
      const existing = devices.get(params.deviceIdentifier);
      const row: RemoteDeviceRow = {
        id: existing?.id ?? `row-${params.deviceIdentifier}`,
        user_id: params.userId,
        device_identifier: params.deviceIdentifier,
        device_name: params.deviceName,
        last_synced_at: new Date().toISOString(),
        last_known_version: params.lastKnownVersion,
        revoked_at: existing?.revoked_at ?? null,
        created_at: existing?.created_at ?? new Date().toISOString(),
      };
      devices.set(params.deviceIdentifier, row);
      return row;
    },
    async fetchDevices(userId: string) {
      return Array.from(devices.values()).filter((d) => d.user_id === userId);
    },
    async revokeDevice(_userId: string, deviceId: string) {
      for (const [k, dev] of devices.entries()) {
        if (dev.id === deviceId) {
          devices.set(k, { ...dev, revoked_at: new Date().toISOString() });
        }
      }
    },
  };

  return { adapter, devices };
}

function renderApp(initialEntries: string[], cloud: CloudVaultAdapter) {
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

describe('Supabase Auth Events, Password Recovery & Revoked Device Re-login', () => {
  beforeEach(async () => {
    currentSession = mockSession;
    authStateCallback = null;
    updateUserSpy.mockClear();
    signOutSpy.mockClear();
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

  it('keeps session active on TOKEN_REFRESHED and shows expiration notice on unexpected SIGNED_OUT', async () => {
    const user = userEvent.setup();
    const { adapter } = createRevocableCloudAdapter();
    const masterPw = 'AuthEventMaster99!';
    const { metadata } = await createVaultKeyBundle(masterPw, mockUser.id);
    const savedMeta = await adapter.upsertVaultMetadata(metadata);
    await vaultDb.vaultMetadata.put(
      mapRemoteMetadataToLocal(savedMeta.metadata)
    );
    await saveUserPreferences(vaultDb, {
      ...createDefaultPreferences(mockUser.id),
      onboardingCompleted: true,
    });

    renderApp(['/unlock'], adapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      masterPw
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Successful TOKEN_REFRESHED must NOT show an expiration warning or sign user out
    act(() => {
      authStateCallback?.('TOKEN_REFRESHED', {
        ...mockSession,
        access_token: 'refreshed-token-2',
      });
    });
    expect(
      screen.getByRole('heading', { name: /Your Password Vault/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/sign-in session expired/i)
    ).not.toBeInTheDocument();

    // Unexpected SIGNED_OUT must lock vault and show session-expired notice on Login page
    act(() => {
      currentSession = null;
      authStateCallback?.('SIGNED_OUT', null);
    });

    await screen.findByRole('heading', { name: /Sign In to VAULT/i });
    expect(
      screen.getByText(/cloud sign-in session expired/i)
    ).toBeInTheDocument();
  });

  it('handles PASSWORD_RECOVERY flow on AccountSettingsPage without affecting Master Password', async () => {
    const user = userEvent.setup();
    const { adapter } = createRevocableCloudAdapter();
    const masterPw = 'RecoveryVaultMaster55!';
    const { metadata } = await createVaultKeyBundle(masterPw, mockUser.id);
    const savedMeta = await adapter.upsertVaultMetadata(metadata);
    await vaultDb.vaultMetadata.put(
      mapRemoteMetadataToLocal(savedMeta.metadata)
    );

    renderApp(['/settings/account'], adapter);
    await screen.findByRole('heading', { name: /Account Settings/i });

    act(() => {
      authStateCallback?.('PASSWORD_RECOVERY', mockSession);
    });

    expect(
      await screen.findByText(/Password reset link opened:/i)
    ).toBeInTheDocument();

    await user.type(
      screen.getByLabelText(/^New account password$/i),
      'NewAccountLogin99!'
    );
    await user.type(
      screen.getByLabelText(/^Confirm new account password$/i),
      'NewAccountLogin99!'
    );
    await user.click(
      screen.getByRole('button', { name: /Update Account Password/i })
    );

    await waitFor(() =>
      expect(updateUserSpy).toHaveBeenCalledWith({
        password: 'NewAccountLogin99!',
      })
    );
    await screen.findByText(/account sign-in password was updated/i);
    expect(
      screen.queryByText(/Password reset link opened:/i)
    ).not.toBeInTheDocument();

    // Master Password still unlocks the existing vault metadata untouched
    const localAfterRecovery = (await vaultDb.vaultMetadata.get(mockUser.id))!;
    const key = await unlockVaultKey(masterPw, localAfterRecovery, mockUser.id);
    expect(key).toBeDefined();
  });

  it('locks and signs out a revoked device while allowing legitimate re-login with a fresh device ID', async () => {
    const user = userEvent.setup();
    const { adapter, devices } = createRevocableCloudAdapter();
    const masterPw = 'RevokeReloginMaster77!';
    const { metadata } = await createVaultKeyBundle(masterPw, mockUser.id);
    const savedMeta = await adapter.upsertVaultMetadata(metadata);
    await vaultDb.vaultMetadata.put(
      mapRemoteMetadataToLocal(savedMeta.metadata)
    );
    await saveUserPreferences(vaultDb, {
      ...createDefaultPreferences(mockUser.id),
      onboardingCompleted: true,
    });

    const initialDevice = await getOrCreateDeviceState(vaultDb, mockUser.id);
    const oldDeviceId = initialDevice.deviceIdentifier;

    renderApp(['/unlock'], adapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      masterPw
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Confirm old device registered in cloud, then revoke it remotely
    await waitFor(() => expect(devices.has(oldDeviceId)).toBe(true));
    await adapter.revokeDevice(mockUser.id, devices.get(oldDeviceId)!.id);

    // Trigger sync -> revoked device must immediately lock, sign out, and show notice on Login
    await user.click(await screen.findByRole('link', { name: /Synced/i }));
    await screen.findByRole('heading', { name: /Synchronization Status/i });
    await user.click(screen.getByRole('button', { name: /Sync Now/i }));

    await screen.findByRole('heading', { name: /Sign In to VAULT/i });
    expect(signOutSpy).toHaveBeenCalledWith({ scope: 'local' });
    expect(
      screen.getAllByText(/removed from your trusted devices list/i).length
    ).toBeGreaterThanOrEqual(1);

    // Old device row in cloud stays revoked, and local deviceState was cleared
    expect(devices.get(oldDeviceId)?.revoked_at).not.toBeNull();
    expect(await vaultDb.deviceState.get(mockUser.id)).toBeUndefined();

    // Legitimate owner signs back in and unlocks -> receives a fresh deviceIdentifier and syncs cleanly!
    await user.type(
      screen.getByLabelText(/Email address/i),
      mockUser.email
    );
    await user.type(
      screen.getByLabelText(/Account password/i),
      'ValidAccountPass123!'
    );
    await user.click(screen.getByRole('button', { name: /^Sign In$/i }));

    await screen.findByRole('heading', { name: /Unlock Your Vault/i });
    await user.type(
      screen.getByLabelText(/^Master password$/i),
      masterPw
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    await waitFor(async () => {
      const newDeviceState = await vaultDb.deviceState.get(mockUser.id);
      expect(newDeviceState).toBeDefined();
      expect(newDeviceState!.deviceIdentifier).not.toBe(oldDeviceId);
      expect(devices.get(newDeviceState!.deviceIdentifier)?.revoked_at).toBeNull();
      expect(devices.get(oldDeviceId)?.revoked_at).not.toBeNull();
    });
  });

  it('enforces server-side revocation against direct DB/RPC bypasses while keeping Device B signed in and active', async () => {
    // Simulated Supabase server implementing 002_device_revocation_enforcement.sql
    const userId = mockUser.id;
    const activeAuthSessions = new Set<string>(['session-a-1', 'session-b-1']);
    let metadataRow: RemoteVaultMetadataRow | null = null;
    const entryRows = new Map<string, RemoteVaultEntryRow>();
    const deviceRows = new Map<string, RemoteDeviceRow>();
    const deviceCreds = new Map<
      string,
      { token: string; authSessionId: string }
    >();

    function makeSupabaseClientForSession(initialSessionId: string) {
      let sessionId = initialSessionId;
      let signedIn = true;

      const assertActiveSession = () => {
        if (!signedIn || !activeAuthSessions.has(sessionId)) {
          throw new Error('Authentication required');
        }
      };

      const assertServerActiveDevice = (
        devId: unknown,
        devToken: unknown,
        devName: unknown,
        allowRegister: boolean
      ) => {
        assertActiveSession();
        if (typeof devId !== 'string' || devId.trim().length < 8) {
          throw new Error('DEVICE_AUTH_REQUIRED: Valid device identifier is required.');
        }
        if (typeof devToken !== 'string' || devToken.length < 32) {
          throw new Error('DEVICE_AUTH_REQUIRED: Valid device authorization token is required.');
        }
        // Reject revoked session_id even if attacker invents a brand-new device_identifier
        for (const [k, dev] of deviceRows.entries()) {
          if (
            dev.revoked_at &&
            deviceCreds.get(k)?.authSessionId === sessionId
          ) {
            throw new Error(
              'DEVICE_REVOKED: This device session was removed from your trusted devices list.'
            );
          }
        }
        const key = `${userId}:${devId}`;
        const existing = deviceRows.get(key);
        if (!existing) {
          if (!allowRegister) {
            throw new Error(
              'DEVICE_NOT_REGISTERED: Device must be registered before accessing cloud vault.'
            );
          }
          const now = new Date().toISOString();
          const row: RemoteDeviceRow = {
            id: `dev-${crypto.randomUUID()}`,
            user_id: userId,
            device_identifier: devId,
            device_name:
              typeof devName === 'string' && devName ? devName : 'Web Browser',
            last_synced_at: now,
            last_known_version: 0,
            revoked_at: null,
            created_at: now,
          };
          deviceRows.set(key, row);
          deviceCreds.set(key, { token: devToken, authSessionId: sessionId });
          return row;
        }
        if (existing.revoked_at) {
          throw new Error(
            'DEVICE_REVOKED: This device was removed from your trusted devices list.'
          );
        }
        const cred = deviceCreds.get(key);
        if (!cred || cred.token !== devToken) {
          throw new Error(
            'DEVICE_AUTH_INVALID: Device authorization token does not match.'
          );
        }
        cred.authSessionId = sessionId;
        return existing;
      };

      return {
        get isSignedIn() {
          return signedIn;
        },
        reloginNewSession(newSessionId: string) {
          sessionId = newSessionId;
          activeAuthSessions.add(newSessionId);
          signedIn = true;
        },
        auth: {
          async signOut(options?: { scope?: 'global' | 'local' | 'others' }) {
            if (options?.scope === 'local') {
              // Local scope ends ONLY this browser session, never Device B!
              signedIn = false;
              activeAuthSessions.delete(sessionId);
            } else {
              activeAuthSessions.clear();
              signedIn = false;
            }
            return { error: null };
          },
        },
        from(table: string) {
          assertActiveSession();
          if (table === 'vault_entries' || table === 'vault_metadata') {
            return {
              select() {
                return Promise.resolve({
                  data: null,
                  error: {
                    code: '42501',
                    message: `permission denied for table ${table}`,
                  },
                });
              },
              insert() {
                return Promise.resolve({
                  data: null,
                  error: {
                    code: '42501',
                    message: `permission denied for table ${table}`,
                  },
                });
              },
            };
          }
          if (table === 'device_sync_metadata') {
            return {
              select() {
                return {
                  eq() {
                    return {
                      async order() {
                        return {
                          data: Array.from(deviceRows.values()),
                          error: null,
                        };
                      },
                    };
                  },
                };
              },
              update() {
                return {
                  eq() {
                    return Promise.resolve({
                      data: null,
                      error: {
                        code: '42501',
                        message: 'permission denied for table device_sync_metadata',
                      },
                    });
                  },
                };
              },
              delete() {
                return {
                  eq() {
                    return Promise.resolve({
                      data: null,
                      error: {
                        code: '42501',
                        message: 'permission denied for table device_sync_metadata',
                      },
                    });
                  },
                };
              },
            };
          }
          throw new Error(`Unexpected table ${table}`);
        },
        async rpc(fnName: string, params: Record<string, unknown>) {
          try {
            if (fnName === 'sync_upsert_device') {
              const row = assertServerActiveDevice(
                params.p_device_identifier,
                params.p_device_token,
                params.p_device_name,
                true
              );
              row.last_synced_at = new Date().toISOString();
              row.last_known_version = Math.max(
                row.last_known_version,
                Number(params.p_last_known_version ?? 0)
              );
              return { data: row, error: null };
            }
            if (fnName === 'sync_fetch_vault_metadata') {
              assertServerActiveDevice(
                params.p_device_identifier,
                params.p_device_token,
                params.p_device_name,
                true
              );
              return { data: metadataRow, error: null };
            }
            if (fnName === 'sync_upsert_vault_metadata') {
              assertServerActiveDevice(
                params.p_device_identifier,
                params.p_device_token,
                params.p_device_name,
                true
              );
              const expectedBase = Number(params.p_expected_base_version ?? 0);
              if (!metadataRow) {
                if (expectedBase !== 0) {
                  throw new Error(
                    'METADATA_VERSION_INVALID: Initial vault setup requires expected base version 0.'
                  );
                }
                metadataRow = {
                  id: 'db-meta-uuid-1',
                  user_id: userId,
                  wrapped_vault_key: String(params.p_wrapped_vault_key),
                  key_wrap_nonce: String(params.p_key_wrap_nonce),
                  key_derivation_salt: String(params.p_key_derivation_salt),
                  key_derivation_parameters:
                    params.p_key_derivation_parameters as VaultMetadataRecord['keyDerivationParameters'],
                  encryption_version: Number(params.p_encryption_version),
                  metadata_version: 1,
                  created_at: new Date().toISOString(),
                  updated_at: String(params.p_updated_at),
                };
                return {
                  data: { status: 'synced', metadata: metadataRow },
                  error: null,
                };
              }
              if (expectedBase !== metadataRow.metadata_version) {
                return {
                  data: { status: 'conflict', metadata: metadataRow },
                  error: null,
                };
              }
              metadataRow = {
                ...metadataRow,
                wrapped_vault_key: String(params.p_wrapped_vault_key),
                key_wrap_nonce: String(params.p_key_wrap_nonce),
                key_derivation_salt: String(params.p_key_derivation_salt),
                key_derivation_parameters:
                  params.p_key_derivation_parameters as VaultMetadataRecord['keyDerivationParameters'],
                encryption_version: Number(params.p_encryption_version),
                metadata_version: metadataRow.metadata_version + 1,
                updated_at: String(params.p_updated_at),
              };
              return {
                data: { status: 'synced', metadata: metadataRow },
                error: null,
              };
            }
            if (fnName === 'sync_fetch_vault_entries') {
              assertServerActiveDevice(
                params.p_device_identifier,
                params.p_device_token,
                params.p_device_name,
                false
              );
              return {
                data: Array.from(entryRows.values()),
                error: null,
              };
            }
            if (fnName === 'sync_upsert_vault_entry') {
              assertServerActiveDevice(
                params.p_device_identifier,
                params.p_device_token,
                params.p_device_name,
                false
              );
              const id = String(params.p_id);
              const existing = entryRows.get(id);
              const now = new Date().toISOString();
              if (!existing) {
                const created: RemoteVaultEntryRow = {
                  id,
                  user_id: userId,
                  encrypted_payload: String(params.p_encrypted_payload),
                  encryption_nonce: String(params.p_encryption_nonce),
                  record_version: Math.max(Number(params.p_new_version), 1),
                  created_at: now,
                  updated_at: now,
                  deleted_at: (params.p_deleted_at as string | null) ?? null,
                };
                entryRows.set(id, created);
                return {
                  data: { status: 'synced', entry: created },
                  error: null,
                };
              }
              if (
                existing.record_version > Number(params.p_expected_base_version)
              ) {
                return {
                  data: { status: 'conflict', entry: existing },
                  error: null,
                };
              }
              const updated: RemoteVaultEntryRow = {
                ...existing,
                encrypted_payload: String(params.p_encrypted_payload),
                encryption_nonce: String(params.p_encryption_nonce),
                record_version: Math.max(
                  existing.record_version + 1,
                  Number(params.p_new_version)
                ),
                updated_at: now,
                deleted_at: (params.p_deleted_at as string | null) ?? null,
              };
              entryRows.set(id, updated);
              return {
                data: { status: 'synced', entry: updated },
                error: null,
              };
            }
            if (fnName === 'revoke_vault_device') {
              assertServerActiveDevice(
                params.p_caller_device_identifier,
                params.p_caller_device_token,
                params.p_caller_device_name,
                true
              );
              for (const dev of deviceRows.values()) {
                if (dev.id === params.p_device_id) {
                  dev.revoked_at = dev.revoked_at ?? new Date().toISOString();
                }
              }
              return { data: null, error: null };
            }
            throw new Error(`Unknown RPC ${fnName}`);
          } catch (err) {
            return {
              data: null,
              error: {
                code: '42501',
                message: err instanceof Error ? err.message : String(err),
              },
            };
          }
        },
      };
    }

    const clientA = makeSupabaseClientForSession('session-a-1');
    const clientB = makeSupabaseClientForSession('session-b-1');
    const cloudA = createSupabaseCloudAdapter(
      clientA as unknown as Parameters<typeof createSupabaseCloudAdapter>[0]
    );
    const cloudB = createSupabaseCloudAdapter(
      clientB as unknown as Parameters<typeof createSupabaseCloudAdapter>[0]
    );

    const dbA = new VaultDatabase(`test_srv_a_${crypto.randomUUID()}`);
    const dbB = new VaultDatabase(`test_srv_b_${crypto.randomUUID()}`);

    const masterPw = 'TwoDeviceRevokeMaster1!';
    const { vaultKey, metadata } = await createVaultKeyBundle(masterPw, userId);
    await dbA.vaultMetadata.put(metadata);

    const entry1Id = crypto.randomUUID();
    const enc1 = await encryptCredentialPayload(vaultKey, userId, entry1Id, {
      title: 'Shared Bank',
      url: 'https://bank.example',
      username: 'family@example.com',
      password: 'BankSecret1!',
      category: 'Banking',
      notes: '',
      accessCount: 0,
      lastAccessedAt: null,
    });
    const t0 = new Date().toISOString();
    await saveLocalEncryptedEntryAndQueue(
      dbA,
      {
        id: entry1Id,
        userId,
        encryptedPayload: enc1.encryptedPayload,
        encryptionNonce: enc1.encryptionNonce,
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

    // Both Device A and Device B register and sync cleanly
    expect((await runCloudSync(dbA, cloudA, userId, true)).overallStatus).toBe(
      'synced'
    );
    expect((await runCloudSync(dbB, cloudB, userId, true)).overallStatus).toBe(
      'synced'
    );

    const devAState = await getOrCreateDeviceState(dbA, userId);
    const devBState = await getOrCreateDeviceState(dbB, userId);
    const devARemoteRow = deviceRows.get(
      `${userId}:${devAState.deviceIdentifier}`
    )!;

    // Device A goes offline and adds a local encrypted entry
    const entry2Id = crypto.randomUUID();
    const enc2 = await encryptCredentialPayload(vaultKey, userId, entry2Id, {
      title: 'Offline Entry A',
      url: '',
      username: 'offline@example.com',
      password: 'OfflinePassword2!',
      category: 'Personal',
      notes: '',
      accessCount: 0,
      lastAccessedAt: null,
    });
    await saveLocalEncryptedEntryAndQueue(
      dbA,
      {
        id: entry2Id,
        userId,
        encryptedPayload: enc2.encryptedPayload,
        encryptionNonce: enc2.encryptionNonce,
        recordVersion: 1,
        baseRemoteVersion: 0,
        createdAt: t0,
        updatedAt: t0,
        deletedAt: null,
        syncStatus: 'offline',
        lastSyncError: null,
      },
      'upsert'
    );

    // Meanwhile Device B revokes Device A and uploads Entry #3
    await cloudB.revokeDevice(userId, devARemoteRow.id, {
      deviceIdentifier: devBState.deviceIdentifier,
      deviceToken: devBState.deviceSecret!,
      deviceName: devBState.deviceName,
    });
    const entry3Id = crypto.randomUUID();
    const enc3 = await encryptCredentialPayload(vaultKey, userId, entry3Id, {
      title: 'Added On B After Revoke',
      url: '',
      username: 'b@example.com',
      password: 'DeviceBOnly3!',
      category: 'Email',
      notes: '',
      accessCount: 0,
      lastAccessedAt: null,
    });
    await saveLocalEncryptedEntryAndQueue(
      dbB,
      {
        id: entry3Id,
        userId,
        encryptedPayload: enc3.encryptedPayload,
        encryptionNonce: enc3.encryptionNonce,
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
    expect((await runCloudSync(dbB, cloudB, userId, true)).overallStatus).toBe(
      'synced'
    );
    expect(clientB.isSignedIn).toBe(true);
    expect(activeAuthSessions.has('session-b-1')).toBe(true);

    // Attacker / revoked Device A tries direct table & RPC bypasses BEFORE local sign-out:
    // 1. Direct table queries must be denied
    const directSelect = (await clientA
      .from('vault_entries')
      .select()) as unknown as { error?: { code?: string } };
    expect(directSelect.error?.code).toBe('42501');
    const directUnrevoke = (await clientA
      .from('device_sync_metadata')
      .update?.()
      .eq()) as unknown as { error?: { code?: string } };
    expect(directUnrevoke.error?.code).toBe('42501');

    // 2. Direct RPCs with Device A's credentials must be rejected with DEVICE_REVOKED
    const rpcFetch = await clientA.rpc('sync_fetch_vault_entries', {
      p_device_identifier: devAState.deviceIdentifier,
      p_device_token: devAState.deviceSecret!,
      p_device_name: devAState.deviceName,
    });
    expect(rpcFetch.error?.message).toContain('DEVICE_REVOKED');

    const rpcUpsert = await clientA.rpc('sync_upsert_vault_entry', {
      p_id: entry2Id,
      p_encrypted_payload: enc2.encryptedPayload,
      p_encryption_nonce: enc2.encryptionNonce,
      p_expected_base_version: 0,
      p_new_version: 1,
      p_deleted_at: null,
      p_device_identifier: devAState.deviceIdentifier,
      p_device_token: devAState.deviceSecret!,
      p_device_name: devAState.deviceName,
    });
    expect(rpcUpsert.error?.message).toContain('DEVICE_REVOKED');
    expect(entryRows.has(entry2Id)).toBe(false);

    // 3. Spoofing Device B's identifier without Device B's token is rejected
    const spoofB = await clientA.rpc('sync_fetch_vault_entries', {
      p_device_identifier: devBState.deviceIdentifier,
      p_device_token: devAState.deviceSecret!,
      p_device_name: 'Spoofed B',
    });
    expect(spoofB.error?.message).toContain('DEVICE_REVOKED');

    // 4. Registering a brand-new fake device ID using Device A's old revoked session_id is rejected
    const fakeNew = await clientA.rpc('sync_upsert_device', {
      p_device_identifier: crypto.randomUUID(),
      p_device_name: 'Fake New Device',
      p_last_known_version: 0,
      p_device_token: 'f'.repeat(64),
    });
    expect(fakeNew.error?.message).toContain('DEVICE_REVOKED');

    // When Device A comes back online, runCloudSync forces revalidation, uploads 0, downloads 0!
    const reconnectSyncA = await runCloudSync(dbA, cloudA, userId, true);
    expect(reconnectSyncA.deviceRevoked).toBe(true);
    expect(reconnectSyncA.pushedCount).toBe(0);
    expect(reconnectSyncA.pulledCount).toBe(0);
    expect(entryRows.has(entry2Id)).toBe(false);
    expect(await dbA.vaultEntries.get(entry3Id)).toBeUndefined();

    // Device A signs out locally (scope: 'local'), deletes revoked deviceState, preserves offline entries
    await clientA.auth.signOut({ scope: 'local' });
    await dbA.deviceState.delete(userId);
    expect(clientA.isSignedIn).toBe(false);
    // Device B MUST remain signed in and able to sync!
    expect(clientB.isSignedIn).toBe(true);
    expect(activeAuthSessions.has('session-b-1')).toBe(true);
    expect((await runCloudSync(dbB, cloudB, userId, true)).overallStatus).toBe(
      'synced'
    );

    // Offline entry #2 on Device A is still preserved locally in IndexedDB
    expect(await dbA.vaultEntries.get(entry2Id)).toBeDefined();

    // Legitimate owner re-authenticates on Device A (gets new auth session 'session-a-2')
    clientA.reloginNewSession('session-a-2');
    const reSyncA = await runCloudSync(dbA, cloudA, userId, true);
    expect(reSyncA.deviceRevoked).toBe(false);
    expect(reSyncA.overallStatus).toBe('synced');
    expect(reSyncA.pushedCount).toBe(1);
    expect(reSyncA.pulledCount).toBe(1);

    const newDevAState = await dbA.deviceState.get(userId);
    expect(newDevAState).toBeDefined();
    expect(newDevAState!.deviceIdentifier).not.toBe(devAState.deviceIdentifier);
    expect(devARemoteRow.revoked_at).not.toBeNull();
    expect(entryRows.has(entry2Id)).toBe(true);

    const aEntries = await getLocalEntriesForUser(dbA, userId);
    expect(aEntries).toHaveLength(3);
    const syncedBEntryOnA = aEntries.find((e) => e.id === entry3Id)!;
    const decB = await decryptCredentialPayload(
      vaultKey,
      userId,
      syncedBEntryOnA.id,
      syncedBEntryOnA.encryptedPayload,
      syncedBEntryOnA.encryptionNonce
    );
    expect(decB.title).toBe('Added On B After Revoke');
  });

  it('requires valid UUID session_id, blocks uncredentialed TOFU claiming, and handles concurrent device registration', async () => {
    const userId = mockUser.id;
    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const deviceRows = new Map<string, RemoteDeviceRow>();
    const deviceCreds = new Map<
      string,
      { token: string; authSessionId: string }
    >();
    const locks = new Set<string>();

    // Strict server mirror of hardened 002_device_revocation_enforcement.sql assert_active_vault_device
    async function serverAssertActiveDevice(params: {
      sessionId?: string | null;
      deviceId: string;
      deviceToken: string;
      deviceName?: string;
      allowRegister: boolean;
    }): Promise<RemoteDeviceRow> {
      const rawSession = (params.sessionId ?? '').trim();
      if (!rawSession || !uuidRegex.test(rawSession)) {
        throw new Error(
          'SESSION_AUTH_REQUIRED: Valid authenticated session ID is required.'
        );
      }

      for (const [k, dev] of deviceRows.entries()) {
        if (dev.revoked_at && deviceCreds.get(k)?.authSessionId === rawSession) {
          throw new Error(
            'DEVICE_REVOKED: This device session was removed from your trusted devices list.'
          );
        }
      }

      const key = `${userId}:${params.deviceId}`;
      while (locks.has(key)) {
        await new Promise((r) => setTimeout(r, 1));
      }
      locks.add(key);

      try {
        // Yield once inside lock to simulate realistic async DB latency during concurrent calls
        await Promise.resolve();
        const existing = deviceRows.get(key);
        if (!existing) {
          if (!params.allowRegister) {
            throw new Error(
              'DEVICE_NOT_REGISTERED: Device must be registered before accessing cloud vault.'
            );
          }
          const now = new Date().toISOString();
          const created: RemoteDeviceRow = {
            id: `dev-${crypto.randomUUID()}`,
            user_id: userId,
            device_identifier: params.deviceId,
            device_name: params.deviceName || 'Web Browser',
            last_synced_at: now,
            last_known_version: 0,
            revoked_at: null,
            created_at: now,
          };
          deviceRows.set(key, created);
          deviceCreds.set(key, {
            token: params.deviceToken,
            authSessionId: rawSession,
          });
          return created;
        }

        if (existing.revoked_at) {
          throw new Error(
            'DEVICE_REVOKED: This device was removed from your trusted devices list.'
          );
        }

        const cred = deviceCreds.get(key);
        if (!cred) {
          throw new Error(
            'DEVICE_AUTH_MISSING: Device credentials are missing; please re-authorize this device by signing in again.'
          );
        }
        if (cred.token !== params.deviceToken) {
          throw new Error(
            'DEVICE_AUTH_INVALID: Device authorization token does not match.'
          );
        }
        cred.authSessionId = rawSession;
        return existing;
      } finally {
        locks.delete(key);
      }
    }

    const validSession1 = crypto.randomUUID();
    const validSession2 = crypto.randomUUID();
    const tokenA = 'a'.repeat(64);
    const tokenHijack = 'h'.repeat(64);

    // 1. Missing session_id rejected even when p_allow_register = true
    await expect(
      serverAssertActiveDevice({
        sessionId: '',
        deviceId: 'dev-missing-sess',
        deviceToken: tokenA,
        allowRegister: true,
      })
    ).rejects.toThrow('SESSION_AUTH_REQUIRED');

    // 2. Malformed session_id rejected even when p_allow_register = true
    await expect(
      serverAssertActiveDevice({
        sessionId: 'not-a-valid-uuid',
        deviceId: 'dev-bad-sess',
        deviceToken: tokenA,
        allowRegister: true,
      })
    ).rejects.toThrow('SESSION_AUTH_REQUIRED');

    // 3. Valid new device registration succeeds
    const dev1 = await serverAssertActiveDevice({
      sessionId: validSession1,
      deviceId: 'dev-valid-1',
      deviceToken: tokenA,
      allowRegister: true,
    });
    expect(dev1.device_identifier).toBe('dev-valid-1');
    expect(deviceCreds.get(`${userId}:dev-valid-1`)?.token).toBe(tokenA);

    // 4. Existing uncredentialed device (legacy row without credentials) cannot be claimed via TOFU
    deviceRows.set(`${userId}:dev-legacy-uncred`, {
      id: 'dev-legacy-uuid',
      user_id: userId,
      device_identifier: 'dev-legacy-uncred',
      device_name: 'Legacy Browser',
      last_synced_at: new Date().toISOString(),
      last_known_version: 0,
      revoked_at: null,
      created_at: new Date().toISOString(),
    });
    await expect(
      serverAssertActiveDevice({
        sessionId: validSession2,
        deviceId: 'dev-legacy-uncred',
        deviceToken: tokenHijack,
        allowRegister: true,
      })
    ).rejects.toThrow('DEVICE_AUTH_MISSING');
    expect(deviceCreds.has(`${userId}:dev-legacy-uncred`)).toBe(false);

    // 5. Revoked session cannot register a brand-new device identifier
    dev1.revoked_at = new Date().toISOString();
    await expect(
      serverAssertActiveDevice({
        sessionId: validSession1,
        deviceId: 'dev-spoofed-new',
        deviceToken: tokenHijack,
        allowRegister: true,
      })
    ).rejects.toThrow('DEVICE_REVOKED');
    expect(deviceRows.has(`${userId}:dev-spoofed-new`)).toBe(false);

    // 6. Concurrent first-time registration with same credentials serializes cleanly,
    //    while a simultaneous mismatched token hijack is rejected
    const [concurrentA, concurrentB, hijackResult] = await Promise.allSettled([
      serverAssertActiveDevice({
        sessionId: validSession2,
        deviceId: 'dev-concurrent-1',
        deviceToken: tokenA,
        allowRegister: true,
      }),
      serverAssertActiveDevice({
        sessionId: validSession2,
        deviceId: 'dev-concurrent-1',
        deviceToken: tokenA,
        allowRegister: true,
      }),
      serverAssertActiveDevice({
        sessionId: validSession2,
        deviceId: 'dev-concurrent-1',
        deviceToken: tokenHijack,
        allowRegister: true,
      }),
    ]);

    expect(concurrentA.status).toBe('fulfilled');
    expect(concurrentB.status).toBe('fulfilled');
    expect(hijackResult.status).toBe('rejected');
    if (hijackResult.status === 'rejected') {
      expect(String(hijackResult.reason)).toContain('DEVICE_AUTH_INVALID');
    }
    expect(deviceCreds.get(`${userId}:dev-concurrent-1`)?.token).toBe(tokenA);
  });

  it('registers newly initialized devices before backup preview tombstone lookup and refuses silent auth fallback', async () => {
    const user = userEvent.setup();
    const { adapter, devices } = createRevocableCloudAdapter();
    const registeredOrder: string[] = [];
    let forceAuthError = false;

    const origUpsert = adapter.upsertDeviceSync.bind(adapter);
    const origFetchEntries = adapter.fetchAllEntries.bind(adapter);

    const strictAdapter: CloudVaultAdapter = {
      ...adapter,
      async upsertDeviceSync(params) {
        registeredOrder.push(`register:${params.deviceIdentifier}`);
        return origUpsert(params);
      },
      async fetchAllEntries(uid, deviceAuth) {
        registeredOrder.push(`fetchEntries:${deviceAuth?.deviceIdentifier ?? 'none'}`);
        if (forceAuthError) {
          throw new Error('DEVICE_AUTH_REQUIRED: Active device credentials are required.');
        }
        // Strictly reject if device has NOT been registered yet (like SQL p_allow_register => FALSE)
        if (!deviceAuth?.deviceIdentifier || !devices.has(deviceAuth.deviceIdentifier)) {
          throw new Error('DEVICE_NOT_REGISTERED: Device must be registered before accessing cloud vault.');
        }
        return origFetchEntries(uid, deviceAuth);
      },
    };

    const masterPw = 'BackupInitMaster88!';
    const { vaultKey, metadata } = await createVaultKeyBundle(masterPw, mockUser.id);
    const savedStrict = await strictAdapter.upsertVaultMetadata(metadata);
    await vaultDb.vaultMetadata.put(
      mapRemoteMetadataToLocal(savedStrict.metadata)
    );
    await saveUserPreferences(vaultDb, {
      ...createDefaultPreferences(mockUser.id),
      onboardingCompleted: true,
    });

    // Cloud has a tombstone for deletedEntryId, and an encrypted backup still contains it
    const deletedEntryId = crypto.randomUUID();
    const encDeleted = await encryptCredentialPayload(
      vaultKey,
      mockUser.id,
      deletedEntryId,
      {
        title: 'Deleted Cloud Account',
        url: 'https://deleted.example',
        username: 'deleted@example.com',
        password: 'OldBackupPassword1!',
        category: 'Personal',
        notes: '',
        accessCount: 0,
        lastAccessedAt: null,
      }
    );
    await strictAdapter.syncUpsertEntry({
      id: deletedEntryId,
      userId: mockUser.id,
      encryptedPayload: encDeleted.encryptedPayload,
      encryptionNonce: encDeleted.encryptionNonce,
      expectedBaseVersion: 0,
      newVersion: 2,
      deletedAt: new Date().toISOString(),
    });

    const backupObj = await createEncryptedBackup(
      [
        {
          id: deletedEntryId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date(Date.now() - 60000).toISOString(),
          payload: {
            title: 'Deleted Cloud Account',
            url: 'https://deleted.example',
            username: 'deleted@example.com',
            password: 'OldBackupPassword1!',
            category: 'Personal',
            notes: '',
            accessCount: 0,
            lastAccessedAt: null,
          },
        },
      ],
      masterPw
    );

    renderApp(['/unlock'], strictAdapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      masterPw
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });
    await screen.findByRole('link', { name: /Synced/i });

    // Simulate a newly initialized state where cloud device record was not yet registered
    const devState = (await vaultDb.deviceState.get(mockUser.id))!;
    devices.clear();
    registeredOrder.length = 0;

    await user.click(screen.getByRole('button', { name: /Menu/i }));
    await user.click(
      screen.getByRole('menuitem', { name: /Backup & Restore/i })
    );
    await screen.findByRole('heading', { name: /Backup & Restore/i });

    const file = new File([JSON.stringify(backupObj)], 'vault-backup.json', {
      type: 'application/json',
    });
    await user.upload(screen.getByLabelText(/Choose your backup file/i), file);
    await user.type(
      screen.getByLabelText(/Enter the Master Password for this backup/i),
      masterPw
    );
    await user.click(
      screen.getByRole('button', { name: /^Restore Passwords$/i })
    );

    // Must register BEFORE fetchAllEntries, detect tombstone, and pause at selective confirmation!
    await screen.findByText(/Some passwords in this backup were deleted earlier/i);
    expect(registeredOrder[0]).toBe(`register:${devState.deviceIdentifier}`);
    expect(registeredOrder[1]).toBe(`fetchEntries:${devState.deviceIdentifier}`);
    expect(devices.has(devState.deviceIdentifier)).toBe(true);

    // Repeat preview after device is already initialized -> skips duplicate register, still detects tombstone
    await user.click(screen.getByRole('button', { name: /^Cancel$/i }));
    registeredOrder.length = 0;
    await user.click(
      screen.getByRole('button', { name: /^Restore Passwords$/i })
    );
    await screen.findByText(/Some passwords in this backup were deleted earlier/i);
    expect(registeredOrder).toEqual([`fetchEntries:${devState.deviceIdentifier}`]);

    // Authorization failures must NOT silently fall back to local-only preview
    await user.click(screen.getByRole('button', { name: /^Cancel$/i }));
    forceAuthError = true;
    await user.click(
      screen.getByRole('button', { name: /^Restore Passwords$/i })
    );
    await screen.findByText(/DEVICE_AUTH_REQUIRED/i);
  });

  it('passes deviceAuth in setupMasterPassword, changeMasterPassword, and online unlockVault while preserving offline unlock', async () => {
    const user = userEvent.setup();
    let metadataRow: RemoteVaultMetadataRow | null = null;
    const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];
    const registeredDevices = new Map<string, RemoteDeviceRow>();

    const fakeSupabase = {
      from() {
        return {
          select() {
            return {
              eq() {
                return {
                  async order() {
                    return {
                      data: Array.from(registeredDevices.values()),
                      error: null,
                    };
                  },
                };
              },
            };
          },
        };
      },
      async rpc(fn: string, params: Record<string, unknown>) {
        rpcCalls.push({ fn, params });
        if (fn === 'sync_upsert_device') {
          const row: RemoteDeviceRow = {
            id: `dev-${params.p_device_identifier}`,
            user_id: mockUser.id,
            device_identifier: String(params.p_device_identifier),
            device_name: String(params.p_device_name),
            last_synced_at: new Date().toISOString(),
            last_known_version: Number(params.p_last_known_version ?? 0),
            revoked_at: null,
            created_at: new Date().toISOString(),
          };
          registeredDevices.set(row.device_identifier, row);
          return { data: row, error: null };
        }
        if (fn === 'sync_fetch_vault_metadata') {
          return { data: metadataRow, error: null };
        }
        if (fn === 'sync_upsert_vault_metadata') {
          const expectedBase = Number(params.p_expected_base_version ?? 0);
          if (!metadataRow) {
            if (expectedBase !== 0) {
              return {
                data: null,
                error: {
                  code: '22023',
                  message:
                    'METADATA_VERSION_INVALID: Initial vault setup requires expected base version 0.',
                },
              };
            }
            metadataRow = {
              id: 'db-meta-uuid-1',
              user_id: mockUser.id,
              wrapped_vault_key: String(params.p_wrapped_vault_key),
              key_wrap_nonce: String(params.p_key_wrap_nonce),
              key_derivation_salt: String(params.p_key_derivation_salt),
              key_derivation_parameters:
                params.p_key_derivation_parameters as VaultMetadataRecord['keyDerivationParameters'],
              encryption_version: Number(params.p_encryption_version),
              metadata_version: 1,
              created_at: new Date().toISOString(),
              updated_at: String(params.p_updated_at),
            };
            return {
              data: { status: 'synced', metadata: metadataRow },
              error: null,
            };
          }
          if (expectedBase !== metadataRow.metadata_version) {
            return {
              data: { status: 'conflict', metadata: metadataRow },
              error: null,
            };
          }
          metadataRow = {
            ...metadataRow,
            wrapped_vault_key: String(params.p_wrapped_vault_key),
            key_wrap_nonce: String(params.p_key_wrap_nonce),
            key_derivation_salt: String(params.p_key_derivation_salt),
            key_derivation_parameters:
              params.p_key_derivation_parameters as VaultMetadataRecord['keyDerivationParameters'],
            encryption_version: Number(params.p_encryption_version),
            metadata_version: metadataRow.metadata_version + 1,
            updated_at: String(params.p_updated_at),
          };
          return {
            data: { status: 'synced', metadata: metadataRow },
            error: null,
          };
        }
        if (fn === 'sync_fetch_vault_entries') {
          return { data: [], error: null };
        }
        throw new Error(`Unexpected RPC ${fn}`);
      },
    };

    // Real createSupabaseCloudAdapter enforces requireDeviceAuth() on all calls
    const realAdapter = createSupabaseCloudAdapter(
      fakeSupabase as unknown as Parameters<typeof createSupabaseCloudAdapter>[0]
    );

    const view = renderApp(['/setup-master-password'], realAdapter);
    await screen.findByRole('heading', { name: /Create Your Master Password/i });

    await user.type(
      screen.getByLabelText(/^Master password$/i),
      'SetupMasterPass11!'
    );
    await user.type(
      screen.getByLabelText(/^Confirm master password$/i),
      'SetupMasterPass11!'
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(
      screen.getByRole('button', { name: /Create Master Password/i })
    );

    await screen.findByRole('heading', { name: /1\. Your Account Is Ready/i });

    const devState = (await vaultDb.deviceState.get(mockUser.id))!;
    const setupUpsert = rpcCalls.find(
      (c) => c.fn === 'sync_upsert_vault_metadata'
    );
    expect(setupUpsert).toBeDefined();
    expect(setupUpsert!.params.p_device_identifier).toBe(
      devState.deviceIdentifier
    );
    expect(setupUpsert!.params.p_device_token).toBe(devState.deviceSecret);
    expect(JSON.stringify(setupUpsert)).not.toContain('SetupMasterPass11!');
    expect((await vaultDb.vaultMetadata.get(mockUser.id))?.syncStatus).toBe(
      'synced'
    );

    // Finish onboarding -> navigate to Security Settings -> change Master Password
    await user.click(
      screen.getByRole('button', { name: /Skip tutorial/i })
    );
    await screen.findByRole('heading', { name: /Your Password Vault/i });
    await user.click(screen.getByRole('link', { name: /^Settings$/i }));
    await screen.findByRole('heading', {
      name: /Security & Comfort Settings/i,
    });

    rpcCalls.length = 0;
    await user.type(
      screen.getByLabelText(/^Current master password$/i),
      'SetupMasterPass11!'
    );
    await user.type(
      screen.getByLabelText(/^New master password$/i),
      'RotatedMasterPass22!'
    );
    await user.type(
      screen.getByLabelText(/^Confirm new master password$/i),
      'RotatedMasterPass22!'
    );
    await user.click(
      screen.getByRole('button', { name: /Update Master Password/i })
    );

    await screen.findByText(/master password was updated/i);
    const changeUpsert = rpcCalls.find(
      (c) => c.fn === 'sync_upsert_vault_metadata'
    );
    expect(changeUpsert).toBeDefined();
    expect(changeUpsert!.params.p_device_identifier).toBe(
      devState.deviceIdentifier
    );
    expect(changeUpsert!.params.p_device_token).toBe(devState.deviceSecret);
    expect(JSON.stringify(changeUpsert)).not.toContain('RotatedMasterPass22!');
    expect((await vaultDb.vaultMetadata.get(mockUser.id))?.syncStatus).toBe(
      'synced'
    );

    // Simulate another trusted device rotating Master Password in the cloud
    const localBefore = (await vaultDb.vaultMetadata.get(mockUser.id))!;
    const remoteRotated = await rewrapVaultKey(
      'RotatedMasterPass22!',
      'RemoteRotatedPass33!',
      localBefore,
      mockUser.id
    );
    metadataRow = {
      id: metadataRow!.id,
      user_id: mockUser.id,
      wrapped_vault_key: remoteRotated.metadata.wrappedVaultKey,
      key_wrap_nonce: remoteRotated.metadata.keyWrapNonce,
      key_derivation_salt: remoteRotated.metadata.keyDerivationSalt,
      key_derivation_parameters: remoteRotated.metadata.keyDerivationParameters,
      encryption_version: remoteRotated.metadata.encryptionVersion,
      metadata_version: metadataRow!.metadata_version + 1,
      created_at: metadataRow!.created_at,
      updated_at: new Date(Date.now() + 60_000).toISOString(),
    };

    // Remount locked app at /unlock while online -> must pass deviceAuth to fetchVaultMetadata
    // and pull newer cloud metadata BEFORE unlockVaultKey!
    view.unmount();
    rpcCalls.length = 0;
    const view2 = renderApp(['/unlock'], realAdapter);
    const unlockInputField = await screen.findByLabelText(/^Master password$/i);
    expect(unlockInputField).toHaveAttribute('autocomplete', 'off');
    expect(unlockInputField).toHaveAttribute('name', 'vault-master-password');

    // Old Master Password fails against cloud v2 AND shows remote-rotation notice
    await user.type(unlockInputField, 'RotatedMasterPass22!');
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    expect(
      await screen.findByText(/Incorrect master password/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Master Password was updated on another device/i)
    ).toBeInTheDocument();

    const retryUnlockInput = screen.getByLabelText(/^Master password$/i);
    await user.clear(retryUnlockInput);
    await user.type(retryUnlockInput, 'RemoteRotatedPass33!');
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    const unlockFetch = rpcCalls.find(
      (c) => c.fn === 'sync_fetch_vault_metadata'
    );
    expect(unlockFetch).toBeDefined();
    expect(unlockFetch!.params.p_device_identifier).toBe(
      devState.deviceIdentifier
    );
    expect(unlockFetch!.params.p_device_token).toBe(devState.deviceSecret);
    view2.unmount();

    // Verify local-first offline unlock still works when navigator.onLine is false
    const onLineDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'onLine'
    );
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });
    try {
      renderApp(['/unlock'], realAdapter);
      await user.type(
        await screen.findByLabelText(/^Master password$/i),
        'RemoteRotatedPass33!'
      );
      await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
      await screen.findByRole('heading', { name: /Your Password Vault/i });
    } finally {
      if (onLineDescriptor) {
        Object.defineProperty(navigator, 'onLine', onLineDescriptor);
      } else {
        Object.defineProperty(navigator, 'onLine', {
          configurable: true,
          get: () => true,
        });
      }
    }
  });

  it('handles cloud authorization failures explicitly in setupMasterPassword, unlockVault, and changeMasterPassword', async () => {
    const user = userEvent.setup();
    const { adapter } = createRevocableCloudAdapter();

    // 1. Authorization failure in setupMasterPassword must NOT silently mark synced or enter onboarding
    const authFailSetupAdapter: CloudVaultAdapter = {
      ...adapter,
      async upsertVaultMetadata() {
        throw new Error(
          'DEVICE_AUTH_REQUIRED: Active device credentials are required.'
        );
      },
    };

    const view1 = renderApp(['/setup-master-password'], authFailSetupAdapter);
    await screen.findByRole('heading', { name: /Create Your Master Password/i });
    await user.type(
      screen.getByLabelText(/^Master password$/i),
      'AuthFailMaster11!'
    );
    await user.type(
      screen.getByLabelText(/^Confirm master password$/i),
      'AuthFailMaster11!'
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(
      screen.getByRole('button', { name: /Create Master Password/i })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /device authorization/i
    );
    expect(
      screen.queryByRole('heading', { name: /1\. Your Account Is Ready/i })
    ).not.toBeInTheDocument();
    view1.unmount();

    // 2. Authorization failure in unlockVault must fail explicitly (not fall back silently)
    const { metadata } = await createVaultKeyBundle(
      'UnlockAuthMaster22!',
      mockUser.id
    );
    await vaultDb.vaultMetadata.put(metadata);
    const authFailUnlockAdapter: CloudVaultAdapter = {
      ...adapter,
      async fetchVaultMetadata() {
        throw new Error(
          'DEVICE_AUTH_REQUIRED: Active device credentials are required.'
        );
      },
    };
    const view2 = renderApp(['/unlock'], authFailUnlockAdapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'UnlockAuthMaster22!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /device authorization/i
    );
    expect(
      screen.queryByRole('heading', { name: /Your Password Vault/i })
    ).not.toBeInTheDocument();
    view2.unmount();

    // 3. Authorization failure in changeMasterPassword must report explicit error (not claim success)
    await saveUserPreferences(vaultDb, {
      ...createDefaultPreferences(mockUser.id),
      onboardingCompleted: true,
    });
    let rejectChangeUpsert = false;
    const authFailChangeAdapter: CloudVaultAdapter = {
      ...adapter,
      async upsertVaultMetadata(m, deviceAuth) {
        if (rejectChangeUpsert) {
          throw new Error(
            'DEVICE_AUTH_REQUIRED: Active device credentials are required.'
          );
        }
        return adapter.upsertVaultMetadata(m, deviceAuth);
      },
    };
    renderApp(['/unlock'], authFailChangeAdapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'UnlockAuthMaster22!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    await user.click(screen.getByRole('link', { name: /^Settings$/i }));
    await screen.findByRole('heading', {
      name: /Security & Comfort Settings/i,
    });

    rejectChangeUpsert = true;
    await user.type(
      screen.getByLabelText(/^Current master password$/i),
      'UnlockAuthMaster22!'
    );
    await user.type(
      screen.getByLabelText(/^New master password$/i),
      'NewMasterAfterFail33!'
    );
    await user.type(
      screen.getByLabelText(/^Confirm new master password$/i),
      'NewMasterAfterFail33!'
    );
    await user.click(
      screen.getByRole('button', { name: /Update Master Password/i })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /cloud device authorization failed/i
    );
    expect(
      screen.queryByText(/master password was updated and your vault key was re-wrapped safely/i)
    ).not.toBeInTheDocument();
  });

  it('resolves Master Password rotation conflicts explicitly with verification and prevents self-lockout', async () => {
    const user = userEvent.setup();
    const { adapter } = createRevocableCloudAdapter();

    // Seed v1 in cloud & locally
    const { metadata: v1Meta } = await createVaultKeyBundle(
      'OrigRotMaster1!',
      mockUser.id
    );
    const v1Saved = await adapter.upsertVaultMetadata(v1Meta);
    expect(v1Saved.metadata.metadata_version).toBe(1);

    // Another device rotates cloud to v2
    const v1Local = (
      await Promise.resolve({
        ...v1Meta,
        metadataVersion: 1,
        baseRemoteVersion: 1,
        syncStatus: 'synced' as const,
      })
    );
    const rotCloud = await rewrapVaultKey(
      'OrigRotMaster1!',
      'CloudRotMaster2!',
      v1Local,
      mockUser.id
    );
    const v2Saved = await adapter.upsertVaultMetadata(rotCloud.metadata);
    expect(v2Saved.metadata.metadata_version).toBe(2);

    // This device rotates offline based on v1 -> stays pending locally
    const rotLocal = await rewrapVaultKey(
      'OrigRotMaster1!',
      'LocalRotMaster2!',
      v1Local,
      mockUser.id
    );
    await vaultDb.vaultMetadata.put(rotLocal.metadata);
    await saveUserPreferences(vaultDb, {
      ...createDefaultPreferences(mockUser.id),
      onboardingCompleted: true,
    });

    renderApp(['/unlock'], adapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'LocalRotMaster2!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Security Settings must block Master Password rotation while conflict is unresolved
    await user.click(screen.getByRole('link', { name: /^Settings$/i }));
    await screen.findByRole('heading', { name: /Security & Comfort Settings/i });
    expect(
      await screen.findByText(/unresolved Master Password sync conflict/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Update Master Password/i })
    ).toBeDisabled();
    expect((await vaultDb.vaultMetadata.get(mockUser.id))?.syncStatus).toBe(
      'conflict'
    );
    expect(
      (await vaultDb.vaultMetadata.get(mockUser.id))?.conflictRemoteMetadata
    ).toBeTruthy();

    // Open Sync Status -> must show Master Password Change Conflict (NOT overwritten!)
    await user.click(await screen.findByRole('link', { name: /Open Sync Status/i }));
    await screen.findByRole('heading', {
      name: /Master Password Change Conflict/i,
    });

    // Offline state disables conflict resolution buttons safely
    const onLineDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'onLine'
    );
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(
      screen.getByRole('button', { name: /Use Cloud Master Password/i })
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: /Keep This Device’s Master Password/i })
    ).toBeDisabled();
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => true,
    });
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /Use Cloud Master Password/i })
      ).not.toBeDisabled()
    );

    // Wrong cloud password when choosing Keep Remote MUST fail safely instead of locking user out
    await user.type(
      screen.getByLabelText(/Other device’s cloud Master Password/i),
      'WrongCloudPass!'
    );
    await user.click(
      screen.getByRole('button', { name: /Use Cloud Master Password/i })
    );
    expect(
      await screen.findByText(/Incorrect master password/i)
    ).toBeInTheDocument();
    expect((await vaultDb.vaultMetadata.get(mockUser.id))?.syncStatus).toBe(
      'conflict'
    );

    // Keep Local Master Password rebases onto v2 -> pushes v3 cleanly
    await user.click(
      screen.getByRole('button', { name: /Keep This Device’s Master Password/i })
    );
    await waitFor(async () => {
      const m = await vaultDb.vaultMetadata.get(mockUser.id);
      expect(m?.syncStatus).toBe('synced');
      expect(m?.metadataVersion).toBe(3);
      expect(m?.baseRemoteVersion).toBe(3);
    });
    const finalCloud = await adapter.fetchVaultMetadata(mockUser.id);
    expect(finalCloud?.metadata_version).toBe(3);

    if (onLineDescriptor) {
      Object.defineProperty(navigator, 'onLine', onLineDescriptor);
    }
  });

  it('handles baseRemoteVersion = 0 independent offline setup conflicts atomically, purges VEK_A tombstones, and preserves data on failures', async () => {
    const user = userEvent.setup();
    const { adapter } = createRevocableCloudAdapter();
    let failEntryUploadOnce = false;
    const origSyncUpsertEntry = adapter.syncUpsertEntry.bind(adapter);
    const instrumentedAdapter: CloudVaultAdapter = {
      ...adapter,
      async syncUpsertEntry(params) {
        if (failEntryUploadOnce) {
          failEntryUploadOnce = false;
          throw new Error('Simulated upload outage during merge');
        }
        return origSyncUpsertEntry(params);
      },
    };

    // Device B already created an independent cloud vault (VEK_B) + Cloud Entry B with shared UUID
    const cloudPw = 'CloudSetupVaultB1!';
    const { vaultKey: cloudKey, metadata: cloudMeta } =
      await createVaultKeyBundle(cloudPw, mockUser.id);
    const cloudInit = await instrumentedAdapter.upsertVaultMetadata(cloudMeta);
    expect(cloudInit.metadata.metadata_version).toBe(1);

    const sharedCollisionId = crypto.randomUUID();
    const encCloudEntry = await encryptCredentialPayload(
      cloudKey,
      mockUser.id,
      sharedCollisionId,
      {
        title: 'Cloud Entry B',
        url: 'https://cloud-b.example',
        username: 'b@example.com',
        password: 'CloudEntryPasswordB!',
        category: 'Email',
        notes: 'Created on Device B',
        accessCount: 0,
        lastAccessedAt: null,
      }
    );
    await origSyncUpsertEntry({
      id: sharedCollisionId,
      userId: mockUser.id,
      encryptedPayload: encCloudEntry.encryptedPayload,
      encryptionNonce: encCloudEntry.encryptionNonce,
      expectedBaseVersion: 0,
      newVersion: 1,
      deletedAt: null,
    });

    // Meanwhile Device A offline created its OWN independent vault (VEK_A, baseRemoteVersion = 0)
    // with: (1) an active entry colliding on sharedCollisionId, (2) a corrupted row that breaks first run,
    // and (3) an offline-deleted VEK_A tombstone that MUST be purged and NEVER uploaded to VEK_B cloud.
    const localPw = 'LocalSetupVaultA1!';
    const { vaultKey: localKey, metadata: localMeta } =
      await createVaultKeyBundle(localPw, mockUser.id);
    await vaultDb.vaultMetadata.put(localMeta);
    await saveUserPreferences(vaultDb, {
      ...createDefaultPreferences(mockUser.id),
      onboardingCompleted: true,
    });

    const encLocalEntry = await encryptCredentialPayload(
      localKey,
      mockUser.id,
      sharedCollisionId,
      {
        title: 'Local Entry A',
        url: 'https://local-a.example',
        username: 'a@example.com',
        password: 'LocalEntryPasswordA!',
        category: 'Banking',
        notes: 'Created offline on Device A',
        accessCount: 0,
        lastAccessedAt: null,
      }
    );
    const now = new Date().toISOString();
    await saveLocalEncryptedEntryAndQueue(
      vaultDb,
      {
        id: sharedCollisionId,
        userId: mockUser.id,
        encryptedPayload: encLocalEntry.encryptedPayload,
        encryptionNonce: encLocalEntry.encryptionNonce,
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

    const localTombstoneId = crypto.randomUUID();
    const encLocalTombstone = await encryptTombstonePayload(
      localKey,
      mockUser.id,
      localTombstoneId
    );
    await saveLocalEncryptedEntryAndQueue(
      vaultDb,
      {
        id: localTombstoneId,
        userId: mockUser.id,
        encryptedPayload: encLocalTombstone.encryptedPayload,
        encryptionNonce: encLocalTombstone.encryptionNonce,
        recordVersion: 2,
        baseRemoteVersion: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: now,
        syncStatus: 'pending',
        lastSyncError: null,
      },
      'delete'
    );

    // Corrupted active entry to test Phase 1 atomicity (rollback before any Dexie mutations!)
    const corruptedId = crypto.randomUUID();
    await vaultDb.vaultEntries.put({
      id: corruptedId,
      userId: mockUser.id,
      encryptedPayload: 'corrupted-ciphertext',
      encryptionNonce: 'corrupted-nonce',
      recordVersion: 1,
      baseRemoteVersion: 0,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      syncStatus: 'pending',
      lastSyncError: null,
    });

    renderApp(['/unlock'], instrumentedAdapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      localPw
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    // Cloud VEK_B MUST remain untouched, and entries from VEK_A & VEK_B must NOT mix!
    const remoteMetaAfterSync = await instrumentedAdapter.fetchVaultMetadata(
      mockUser.id
    );
    expect(remoteMetaAfterSync?.wrapped_vault_key).toBe(
      cloudInit.metadata.wrapped_vault_key
    );
    expect(await vaultDb.vaultEntries.get(sharedCollisionId)).toBeDefined();

    // Sync Status shows separate setup conflict card WITHOUT ordinary Keep Local / Keep Remote buttons
    await user.click(await screen.findByRole('link', { name: /Sync/i }));
    await screen.findByRole('heading', {
      name: /Two Separate Vaults Created Offline/i,
    });
    expect(
      screen.queryByRole('button', { name: /Keep This Device’s Master Password/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Use Cloud Master Password/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Download Encrypted Backup First/i })
    ).toBeInTheDocument();

    // Wrong cloud password rejects cleanly and keeps local entries intact
    await user.type(
      screen.getByLabelText(/Existing cloud vault Master Password/i),
      'WrongCloudSetupPass!'
    );
    await user.click(
      screen.getByRole('button', {
        name: /Safely Merge Local Passwords into Cloud Vault/i,
      })
    );
    expect(
      await screen.findByText(/Incorrect master password/i)
    ).toBeInTheDocument();
    expect((await vaultDb.vaultMetadata.get(mockUser.id))?.wrappedVaultKey).toBe(
      localMeta.wrappedVaultKey
    );

    // Mid-prep failure (corrupted row after Local Entry A) MUST NOT leave VEK_A/VEK_B mixed in IndexedDB!
    await user.clear(
      screen.getByLabelText(/Existing cloud vault Master Password/i)
    );
    await user.type(
      screen.getByLabelText(/Existing cloud vault Master Password/i),
      cloudPw
    );
    await user.click(
      screen.getByRole('button', {
        name: /Safely Merge Local Passwords into Cloud Vault/i,
      })
    );
    expect(
      await screen.findByText(/could not be unlocked/i)
    ).toBeInTheDocument();
    // Verify BOTH vaultMetadata and Local Entry A stayed cleanly under VEK_A!
    expect((await vaultDb.vaultMetadata.get(mockUser.id))?.wrappedVaultKey).toBe(
      localMeta.wrappedVaultKey
    );
    expect((await vaultDb.vaultMetadata.get(mockUser.id))?.syncStatus).toBe(
      'conflict'
    );
    const localAfterFail = (await vaultDb.vaultEntries.get(sharedCollisionId))!;
    const stillDecryptsUnderLocalKey = await decryptCredentialPayload(
      localKey,
      mockUser.id,
      sharedCollisionId,
      localAfterFail.encryptedPayload,
      localAfterFail.encryptionNonce
    );
    expect(stillDecryptsUnderLocalKey.title).toBe('Local Entry A');

    // Remove the corrupted test row, inject a transient post-commit upload failure, and retry cleanly
    await vaultDb.vaultEntries.delete(corruptedId);
    failEntryUploadOnce = true;

    await user.click(
      screen.getByRole('button', {
        name: /Safely Merge Local Passwords into Cloud Vault/i,
      })
    );
    // Honest outcome: post-commit upload outage surfaces an error alert (NOT false success!)
    expect(
      await screen.findByText(/^Simulated upload outage during merge$/i)
    ).toBeInTheDocument();
    // Yet atomic commit already switched local metadata + entries cleanly under VEK_B and purged VEK_A tombstones!
    expect(await vaultDb.vaultEntries.get(localTombstoneId)).toBeUndefined();
    expect((await vaultDb.vaultMetadata.get(mockUser.id))?.syncStatus).toBe(
      'synced'
    );

    // Clicking Sync Now retries the failed upload cleanly without duplicates or lost data
    await user.click(await screen.findByRole('button', { name: /Sync Now/i }));
    await screen.findByText(/All Passwords Are Up to Date/i);

    // Cloud MUST have ONLY Cloud Entry B (preserved under sharedCollisionId) and re-minted Local Entry A — NEVER the purged VEK_A tombstone!
    const cloudEntriesAfter = await instrumentedAdapter.fetchAllEntries(
      mockUser.id
    );
    expect(cloudEntriesAfter).toHaveLength(2);
    expect(
      cloudEntriesAfter.find((e) => e.id === localTombstoneId)
    ).toBeUndefined();
    expect(
      cloudEntriesAfter.find((e) => e.id === sharedCollisionId)
    ).toBeDefined();

    const localAfterMerge = await getLocalEntriesForUser(vaultDb, mockUser.id);
    expect(localAfterMerge).toHaveLength(2);

    const decryptedTitles: string[] = [];
    for (const row of localAfterMerge) {
      const dec = await decryptCredentialPayload(
        cloudKey,
        mockUser.id,
        row.id,
        row.encryptedPayload,
        row.encryptionNonce
      );
      decryptedTitles.push(dec.title);
    }
    expect(decryptedTitles.sort()).toEqual(['Cloud Entry B', 'Local Entry A']);
  });

  it('reports explicit errors on Keep Local v3 conflict race and locks out revoked devices during independent merge', async () => {
    const user = userEvent.setup();
    const { adapter } = createRevocableCloudAdapter();

    // 1. Setup v1 -> another device rotates to v2 -> this device rotates offline from v1
    const { metadata: v1Meta } = await createVaultKeyBundle(
      'RaceMaster1!',
      mockUser.id
    );
    await adapter.upsertVaultMetadata(v1Meta);
    const v1Synced = {
      ...v1Meta,
      metadataVersion: 1,
      baseRemoteVersion: 1,
      syncStatus: 'synced' as const,
    };
    const rotCloudV2 = await rewrapVaultKey(
      'RaceMaster1!',
      'CloudV2Master!',
      v1Synced,
      mockUser.id
    );
    await adapter.upsertVaultMetadata(rotCloudV2.metadata);

    const rotLocal = await rewrapVaultKey(
      'RaceMaster1!',
      'LocalRaceMaster!',
      v1Synced,
      mockUser.id
    );
    await vaultDb.vaultMetadata.put(rotLocal.metadata);
    await saveUserPreferences(vaultDb, {
      ...createDefaultPreferences(mockUser.id),
      onboardingCompleted: true,
    });

    const view1 = renderApp(['/unlock'], adapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'LocalRaceMaster!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    await user.click(await screen.findByRole('link', { name: /Sync/i }));
    await screen.findByRole('heading', {
      name: /Master Password Change Conflict/i,
    });

    // Meanwhile cloud advances AGAIN to v3 before user clicks Keep This Device's Master Password
    const rotCloudV3 = await rewrapVaultKey(
      'CloudV2Master!',
      'CloudV3Master!',
      {
        ...rotCloudV2.metadata,
        metadataVersion: 2,
        baseRemoteVersion: 2,
        syncStatus: 'synced' as const,
      },
      mockUser.id
    );
    await adapter.upsertVaultMetadata(rotCloudV3.metadata);

    await user.click(
      screen.getByRole('button', { name: /Keep This Device’s Master Password/i })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /updated your Master Password again/i
    );
    expect(
      (await vaultDb.vaultMetadata.get(mockUser.id))?.conflictRemoteMetadata
        ?.metadataVersion
    ).toBe(3);
    view1.unmount();

    // 2. Verify DEVICE_REVOKED during independent setup merge triggers handleDeviceRevoked
    await vaultDb.vaultMetadata.clear();
    await vaultDb.vaultEntries.clear();
    await vaultDb.syncQueue.clear();
    currentSession = mockSession;
    const { adapter: revokeFlowAdapter } = createRevocableCloudAdapter();
    const { metadata: cloudB } = await createVaultKeyBundle(
      'CloudRevokeB1!',
      mockUser.id
    );
    await revokeFlowAdapter.upsertVaultMetadata(cloudB);
    const { metadata: localA } = await createVaultKeyBundle(
      'LocalRevokeA1!',
      mockUser.id
    );
    await vaultDb.vaultMetadata.put({
      ...localA,
      syncStatus: 'conflict',
      baseRemoteVersion: 0,
      conflictRemoteMetadata: {
        wrappedVaultKey: cloudB.wrappedVaultKey,
        keyWrapNonce: cloudB.keyWrapNonce,
        keyDerivationSalt: cloudB.keyDerivationSalt,
        keyDerivationParameters: cloudB.keyDerivationParameters,
        encryptionVersion: cloudB.encryptionVersion,
        metadataVersion: 1,
        updatedAt: cloudB.updatedAt,
      },
    });
    await saveUserPreferences(vaultDb, {
      ...createDefaultPreferences(mockUser.id),
      onboardingCompleted: true,
    });

    const revokedOnMergeAdapter: CloudVaultAdapter = {
      ...revokeFlowAdapter,
      async fetchAllEntries() {
        throw new Error(
          'DEVICE_REVOKED: This device session was removed from your trusted devices list.'
        );
      },
    };
    const devBefore = await getOrCreateDeviceState(vaultDb, mockUser.id);
    expect(devBefore).toBeDefined();

    const view2 = renderApp(['/unlock'], revokedOnMergeAdapter);
    await user.type(
      await screen.findByLabelText(/^Master password$/i),
      'LocalRevokeA1!'
    );
    await user.click(screen.getByRole('button', { name: /^Unlock Vault$/i }));
    await screen.findByRole('heading', { name: /Your Password Vault/i });

    await user.click(
      await screen.findByRole('link', { name: /Sync|Conflict|needs review/i })
    );
    await screen.findByRole('heading', {
      name: /Two Separate Vaults Created Offline/i,
    });
    await user.type(
      screen.getByLabelText(/Existing cloud vault Master Password/i),
      'CloudRevokeB1!'
    );
    await user.click(
      screen.getByRole('button', {
        name: /Safely Merge Local Passwords into Cloud Vault/i,
      })
    );

    await screen.findByRole('heading', { name: /Sign In to VAULT/i });
    expect(await vaultDb.deviceState.get(mockUser.id)).toBeUndefined();
    view2.unmount();
  });
});
