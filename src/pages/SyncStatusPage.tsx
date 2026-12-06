import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudOff,
  Download,
  RefreshCw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ConflictModal } from '../components/ConflictModal';
import { useVault } from '../context/vaultHooks';
import type { DecryptedCredential } from '../types/vault';

export function SyncStatusPage() {
  const {
    vaultMetadata,
    syncStatus,
    isOnline,
    isSyncing,
    pendingSyncCount,
    conflictCount,
    lastSyncedAt,
    lastSyncError,
    credentials,
    conflictCredentials,
    syncQueueItems,
    syncNow,
    resolveConflict,
    resolveMetadataConflict,
    resolveIndependentSetupConflict,
  } = useVault();

  const [reviewing, setReviewing] = useState<DecryptedCredential | null>(null);
  const [cloudMetaPassword, setCloudMetaPassword] = useState('');
  const [metaBusy, setMetaBusy] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  const hasMetadataConflict = Boolean(
    vaultMetadata?.syncStatus === 'conflict' &&
      vaultMetadata.conflictRemoteMetadata
  );
  const isIndependentSetupConflict = Boolean(
    hasMetadataConflict && (vaultMetadata?.baseRemoteVersion ?? 0) === 0
  );

  async function handleMetadataAction(
    action: 'keep-local' | 'keep-remote' | 'merge-setup',
    e?: FormEvent
  ) {
    if (e) e.preventDefault();
    setMetaError(null);
    setMetaBusy(true);
    try {
      if (action === 'merge-setup') {
        await resolveIndependentSetupConflict(cloudMetaPassword);
      } else if (action === 'keep-remote') {
        await resolveMetadataConflict('keep-remote', cloudMetaPassword);
      } else {
        await resolveMetadataConflict('keep-local');
      }
      setCloudMetaPassword('');
    } catch (err) {
      setMetaError(
        err instanceof Error
          ? err.message
          : 'Could not resolve the vault key conflict.'
      );
    } finally {
      setMetaBusy(false);
    }
  }

  const conflictItems = conflictCredentials;
  const titleById = new Map(credentials.map((c) => [c.id, c.title]));

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
            Synchronization Status
          </h1>
          <p className="mt-1 text-base text-slate-700">
            See how your device and encrypted cloud backup stay matched.
          </p>
        </div>

        <button
          type="button"
          disabled={!isOnline || isSyncing}
          onClick={() => void syncNow()}
          className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-xl bg-[#0F2547] px-6 py-2.5 text-base font-bold text-white hover:bg-[#173564] disabled:opacity-50"
        >
          <RefreshCw
            className={`h-5 w-5 ${isSyncing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{isSyncing ? 'Syncing...' : 'Sync Now'}</span>
        </button>
      </div>

      {/* Overview Card */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-start gap-4">
          {!isOnline || syncStatus === 'offline' ? (
            <CloudOff className="h-8 w-8 text-slate-600" aria-hidden="true" />
          ) : conflictCount > 0 || hasMetadataConflict ? (
            <AlertTriangle
              className="h-8 w-8 text-amber-700"
              aria-hidden="true"
            />
          ) : pendingSyncCount > 0 ? (
            <Clock className="h-8 w-8 text-blue-700" aria-hidden="true" />
          ) : (
            <CheckCircle2
              className="h-8 w-8 text-emerald-700"
              aria-hidden="true"
            />
          )}

          <div>
            <h2 className="text-xl font-bold text-slate-900">
              {!isOnline
                ? 'Currently Offline'
                : hasMetadataConflict
                ? 'Master Password Sync Needs Review'
                : conflictCount > 0
                ? `${conflictCount} Entry Needs Review`
                : syncStatus === 'failed'
                ? 'Last Sync Encountered a Problem'
                : pendingSyncCount > 0
                ? `${pendingSyncCount} Change${
                    pendingSyncCount === 1 ? '' : 's'
                  } Waiting to Upload`
                : 'All Passwords Are Up to Date'}
            </h2>
            <p className="mt-1 text-base text-slate-700">
              {lastSyncedAt
                ? `Last successful sync: ${new Date(
                    lastSyncedAt
                  ).toLocaleString()}`
                : 'No cloud sync completed on this device yet.'}
            </p>
            {lastSyncError && (
              <p
                role="alert"
                className="mt-2 rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800"
              >
                {lastSyncError}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Metadata Key Conflict Section */}
      {hasMetadataConflict && (
        <section
          role="region"
          aria-label="Master Password sync conflict"
          className="rounded-3xl border-2 border-red-300 bg-red-50 p-6"
        >
          <h2 className="text-xl font-bold text-red-950">
            {isIndependentSetupConflict
              ? 'Two Separate Vaults Created Offline'
              : 'Master Password Change Conflict'}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-red-900">
            {isIndependentSetupConflict
              ? 'This device and another device each set up a new vault offline with different encryption keys. To make sure no saved passwords become unreadable, ordinary Keep Local / Keep Remote is disabled. Export an encrypted backup first, then enter the existing cloud Master Password to safely re-encrypt and merge this device’s entries.'
              : 'Another device updated your Master Password while this device had an unsynced Master Password change. Choose which Master Password to keep.'}
          </p>

          {metaError && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-white p-3 text-sm font-semibold text-red-900"
            >
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <span>{metaError}</span>
            </div>
          )}

          {isIndependentSetupConflict && (
            <div className="mt-4">
              <Link
                to="/settings/backup"
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-[#0F2547] hover:bg-slate-50"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Download Encrypted Backup First</span>
              </Link>
            </div>
          )}

          <form
            onSubmit={(e) =>
              void handleMetadataAction(
                isIndependentSetupConflict ? 'merge-setup' : 'keep-remote',
                e
              )
            }
            className="mt-4 space-y-3"
          >
            <div>
              <label
                htmlFor="cloud-meta-master-pw"
                className="block text-sm font-semibold text-red-950"
              >
                {isIndependentSetupConflict
                  ? 'Existing cloud vault Master Password'
                  : 'Other device’s cloud Master Password'}
              </label>
              <input
                id="cloud-meta-master-pw"
                type="password"
                value={cloudMetaPassword}
                onChange={(e) => setCloudMetaPassword(e.target.value)}
                className="mt-1 min-h-[46px] w-full rounded-xl border border-red-200 bg-white px-3.5 text-base"
                placeholder="Enter the Master Password stored in the cloud"
              />
            </div>

            {!isOnline && (
              <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-950">
                You are currently offline. Connect to the internet to resolve this
                Master Password sync conflict safely.
              </p>
            )}

            <div className="flex flex-wrap gap-3">
              <button
                type="submit"
                disabled={metaBusy || !isOnline}
                className="min-h-[46px] rounded-xl bg-[#0F2547] px-5 py-2 text-sm font-bold text-white hover:bg-[#173564] disabled:opacity-60"
              >
                {isIndependentSetupConflict
                  ? 'Safely Merge Local Passwords into Cloud Vault'
                  : 'Use Cloud Master Password'}
              </button>

              {!isIndependentSetupConflict && (
                <button
                  type="button"
                  disabled={metaBusy || !isOnline}
                  onClick={() => void handleMetadataAction('keep-local')}
                  className="min-h-[46px] rounded-xl border border-slate-300 bg-white px-5 py-2 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                >
                  Keep This Device’s Master Password
                </button>
              )}
            </div>
          </form>
        </section>
      )}

      {/* Conflicts Section */}
      {conflictItems.length > 0 && (
        <section className="rounded-3xl border-2 border-amber-300 bg-amber-50 p-6">
          <h2 className="text-xl font-bold text-amber-950">
            Changes Needing Your Decision
          </h2>
          <p className="mt-1 text-sm text-amber-900">
            Two devices changed the same password before syncing. Pick which
            version you want to keep.
          </p>
          <ul className="mt-4 space-y-3">
            {conflictItems.map((item) => (
              <li
                key={item.id}
                className="flex flex-col justify-between gap-3 rounded-2xl border border-amber-200 bg-white p-4 sm:flex-row sm:items-center"
              >
                <div>
                  <p className="text-base font-bold text-slate-900">
                    {item.title}
                  </p>
                  <p className="text-sm text-slate-600">
                    {item.deletedAt
                      ? 'Deleted on this device while edited elsewhere'
                      : item.username}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setReviewing(item)}
                  className="min-h-[44px] rounded-xl bg-amber-900 px-4 text-sm font-bold text-white hover:bg-amber-950"
                >
                  Choose Version
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Pending Queue Items */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-xl font-bold text-slate-900">
          Waiting to Sync ({syncQueueItems.length})
        </h2>
        {syncQueueItems.length === 0 ? (
          <p className="mt-2 text-base text-slate-600">
            Nothing is waiting in the upload queue.
          </p>
        ) : (
          <ul className="mt-3 space-y-2.5">
            {syncQueueItems.map((q) => (
              <li
                key={q.id ?? q.entryId}
                className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">
                    {titleById.get(q.entryId) ??
                      (q.operation === 'delete'
                        ? 'Deleted Password'
                        : 'Saved Password')}
                  </span>
                  <span className="text-slate-600">
                    {q.operation === 'delete'
                      ? 'Deletion queued'
                      : 'Update queued'}
                    {q.retryCount > 0 ? ` • Retries: ${q.retryCount}` : ''}
                  </span>
                </div>
                {q.lastError && (
                  <p className="mt-1.5 text-xs font-semibold text-red-700">
                    Last attempt failed: {q.lastError}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5 text-sm leading-relaxed text-slate-700">
        <strong>About browser storage:</strong> Your local device copy is stored
        in your browser’s IndexedDB storage. Clearing all browser site data can
        erase local offline storage, so keep cloud sync active and download an{' '}
        <strong>Encrypted Backup</strong> periodically.
      </section>

      <ConflictModal
        credential={reviewing}
        onResolve={resolveConflict}
        onClose={() => setReviewing(null)}
      />
    </div>
  );
}
