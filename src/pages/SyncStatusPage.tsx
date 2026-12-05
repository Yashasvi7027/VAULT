import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudOff,
  RefreshCw,
} from 'lucide-react';
import { ConflictModal } from '../components/ConflictModal';
import { useVault } from '../context/VaultContext';
import type { DecryptedCredential } from '../types/vault';

export function SyncStatusPage() {
  const {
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
  } = useVault();

  const [reviewing, setReviewing] = useState<DecryptedCredential | null>(null);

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
          ) : conflictCount > 0 ? (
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
              <p className="mt-2 rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">
                {lastSyncError}
              </p>
            )}
          </div>
        </div>
      </section>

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
