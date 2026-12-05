import { useState } from 'react';
import { AlertTriangle, CopyCheck, Laptop, Smartphone } from 'lucide-react';
import type { DecryptedCredential } from '../types/vault';

interface ConflictModalProps {
  credential: DecryptedCredential | null;
  onResolve: (
    id: string,
    strategy: 'keep-local' | 'keep-remote' | 'keep-both'
  ) => Promise<void>;
  onClose: () => void;
}

export function ConflictModal({
  credential,
  onResolve,
  onClose,
}: ConflictModalProps) {
  const [busy, setBusy] = useState(false);

  if (!credential || !credential.hasConflict || !credential.conflictRemote) {
    return null;
  }

  const remote = credential.conflictRemote;
  const localDeleted = Boolean(credential.deletedAt);
  const remoteDeleted = Boolean(remote.deletedAt);
  const canKeepBoth = !localDeleted && !remoteDeleted;

  async function handleChoice(
    strategy: 'keep-local' | 'keep-remote' | 'keep-both'
  ) {
    if (!credential) return;
    setBusy(true);
    try {
      await onResolve(credential.id, strategy);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="conflict-modal-title"
    >
      <div className="my-8 w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start gap-3">
          <div className="rounded-full bg-amber-100 p-2.5 text-amber-800">
            <AlertTriangle className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h2
              id="conflict-modal-title"
              className="text-xl font-bold text-slate-900"
            >
              Choose which version of “{credential.title}” to keep
            </h2>
            <p className="mt-1 text-base text-slate-700">
              This entry was changed on two devices before they synced. Nothing
              has been lost. Pick the version you want to keep below.
            </p>
          </div>
        </div>

        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border-2 border-blue-200 bg-blue-50/50 p-4">
            <div className="flex items-center gap-2 font-bold text-[#0F2547]">
              <Laptop className="h-5 w-5" aria-hidden="true" />
              <span>On This Device</span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Updated {new Date(credential.updatedAt).toLocaleString()}
            </p>
            {localDeleted ? (
              <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm font-medium text-red-800">
                You deleted this password on this device.
              </p>
            ) : (
              <dl className="mt-3 space-y-1.5 text-sm">
                <div>
                  <dt className="font-semibold text-slate-700">Website</dt>
                  <dd className="text-slate-900">{credential.title}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-700">Username</dt>
                  <dd className="text-slate-900">{credential.username}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-700">Password</dt>
                  <dd className="font-mono text-slate-900">
                    {'•'.repeat(Math.min(credential.password.length, 12))} (
                    {credential.password.length} characters)
                  </dd>
                </div>
              </dl>
            )}
          </div>

          <div className="rounded-xl border-2 border-slate-200 bg-slate-50 p-4">
            <div className="flex items-center gap-2 font-bold text-slate-900">
              <Smartphone className="h-5 w-5" aria-hidden="true" />
              <span>From Another Device</span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Updated {new Date(remote.updatedAt).toLocaleString()}
            </p>
            {remoteDeleted ? (
              <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm font-medium text-red-800">
                This password was deleted on the other device.
              </p>
            ) : remote.payload ? (
              <dl className="mt-3 space-y-1.5 text-sm">
                <div>
                  <dt className="font-semibold text-slate-700">Website</dt>
                  <dd className="text-slate-900">{remote.payload.title}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-700">Username</dt>
                  <dd className="text-slate-900">{remote.payload.username}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-700">Password</dt>
                  <dd className="font-mono text-slate-900">
                    {'•'.repeat(Math.min(remote.payload.password.length, 12))}{' '}
                    ({remote.payload.password.length} characters)
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="mt-4 text-sm text-slate-600">
                Other device version details unavailable.
              </p>
            )}
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-4 py-3 text-base font-semibold text-slate-800 hover:bg-slate-50"
          >
            Decide Later
          </button>
          {canKeepBoth && (
            <button
              type="button"
              disabled={busy}
              onClick={() => handleChoice('keep-both')}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-blue-300 bg-blue-50 px-4 py-3 text-base font-semibold text-[#0F2547] hover:bg-blue-100 disabled:opacity-60"
            >
              <CopyCheck className="h-5 w-5" aria-hidden="true" />
              <span>Keep Both Copies</span>
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => handleChoice('keep-remote')}
            className="min-h-[48px] rounded-xl border border-slate-300 bg-slate-800 px-4 py-3 text-base font-semibold text-white hover:bg-slate-900 disabled:opacity-60"
          >
            {remoteDeleted
              ? 'Accept Deletion From Other Device'
              : localDeleted
              ? 'Restore Other Device’s Version'
              : 'Keep Other Device’s Version'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleChoice('keep-local')}
            className="min-h-[48px] rounded-xl bg-[#0F2547] px-4 py-3 text-base font-semibold text-white hover:bg-[#173564] disabled:opacity-60"
          >
            {localDeleted
              ? 'Keep Deletion (Remove Everywhere)'
              : 'Keep This Device’s Version'}
          </button>
        </div>
      </div>
    </div>
  );
}
