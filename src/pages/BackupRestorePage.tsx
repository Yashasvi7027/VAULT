import { useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Upload,
} from 'lucide-react';
import {
  useVault,
  type BackupRestorePreview,
} from '../context/vaultHooks';

export function BackupRestorePage() {
  const {
    credentials,
    exportEncryptedBackup,
    previewEncryptedBackup,
    importEncryptedBackup,
  } = useVault();

  // Export state
  const [exportPassword, setExportPassword] = useState('');
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // Restore state
  const [backupFileContent, setBackupFileContent] = useState<string | null>(
    null
  );
  const [backupFileName, setBackupFileName] = useState<string | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreSuccess, setRestoreSuccess] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [pendingPreview, setPendingPreview] =
    useState<BackupRestorePreview | null>(null);
  const [selectedDeletedIds, setSelectedDeletedIds] = useState<Set<string>>(
    () => new Set()
  );

  async function handleExport(e: FormEvent) {
    e.preventDefault();
    setExportError(null);
    setExportSuccess(null);

    if (!exportPassword) {
      setExportError(
        'Please enter your master password to create an encrypted backup.'
      );
      return;
    }

    setExporting(true);
    try {
      const bundle = await exportEncryptedBackup(exportPassword);
      const jsonString = JSON.stringify(bundle, null, 2);
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const dateStamp = new Date().toISOString().slice(0, 10);
      const link = document.createElement('a');
      link.href = url;
      link.download = `vault-backup-${dateStamp}.vault.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setExportPassword('');
      setExportSuccess(
        `Saved encrypted backup file with ${bundle.entryCount} password${
          bundle.entryCount === 1 ? '' : 's'
        }.`
      );
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Could not create backup file.'
      );
    } finally {
      setExporting(false);
    }
  }

  function handleFilePick(e: ChangeEvent<HTMLInputElement>) {
    setRestoreError(null);
    setRestoreSuccess(null);
    setPendingPreview(null);
    setSelectedDeletedIds(new Set());
    const file = e.target.files?.[0];
    if (!file) return;

    setBackupFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      setBackupFileContent(typeof reader.result === 'string' ? reader.result : null);
    };
    reader.onerror = () => {
      setRestoreError('Could not read that file from your device.');
    };
    reader.readAsText(file);
  }

  function formatRestoreSummary(result: {
    restoredCount: number;
    skippedDuplicates: number;
    skippedDeleted: number;
  }): string {
    const notes: string[] = [];
    if (result.skippedDuplicates > 0) {
      notes.push(
        `${result.skippedDuplicates} already in your vault were skipped`
      );
    }
    if (result.skippedDeleted > 0) {
      notes.push(
        `${result.skippedDeleted} previously deleted stayed deleted`
      );
    }
    const suffix = notes.length > 0 ? ` (${notes.join('; ')})` : '';
    return `Restored ${result.restoredCount} password${
      result.restoredCount === 1 ? '' : 's'
    }${suffix}.`;
  }

  async function handleRestore(e: FormEvent) {
    e.preventDefault();
    setRestoreError(null);
    setRestoreSuccess(null);

    if (!backupFileContent) {
      setRestoreError('Please choose a .vault.json backup file first.');
      return;
    }
    if (!restorePassword) {
      setRestoreError(
        'Please enter the master password that was used to lock this backup.'
      );
      return;
    }

    setRestoring(true);
    try {
      const preview = await previewEncryptedBackup(
        backupFileContent,
        restorePassword
      );
      const previouslyDeleted = preview.items.filter(
        (item) => item.status === 'previously-deleted'
      );

      // Pause and ask user before bringing back any passwords they previously deleted
      if (previouslyDeleted.length > 0) {
        setPendingPreview(preview);
        setSelectedDeletedIds(new Set());
        return;
      }

      const result = await importEncryptedBackup(
        backupFileContent,
        restorePassword
      );
      setRestorePassword('');
      setRestoreSuccess(formatRestoreSummary(result));
    } catch (err) {
      setRestoreError(
        err instanceof Error
          ? err.message
          : 'Could not restore this backup file.'
      );
    } finally {
      setRestoring(false);
    }
  }

  async function handleConfirmSelectiveRestore() {
    if (!backupFileContent || !restorePassword) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const result = await importEncryptedBackup(
        backupFileContent,
        restorePassword,
        { restoreDeletedIds: Array.from(selectedDeletedIds) }
      );
      setPendingPreview(null);
      setSelectedDeletedIds(new Set());
      setRestorePassword('');
      setRestoreSuccess(formatRestoreSummary(result));
    } catch (err) {
      setRestoreError(
        err instanceof Error
          ? err.message
          : 'Could not restore this backup file.'
      );
    } finally {
      setRestoring(false);
    }
  }

  function toggleDeletedSelection(id: string) {
    setSelectedDeletedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const deletedPreviewItems =
    pendingPreview?.items.filter((i) => i.status === 'previously-deleted') ??
    [];
  const newPreviewCount =
    pendingPreview?.items.filter((i) => i.status === 'new').length ?? 0;
  const skippedNewerOrDupCount =
    pendingPreview?.items.filter(
      (i) => i.status === 'newer-exists' || i.status === 'duplicate'
    ).length ?? 0;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          Encrypted Backup & Restore
        </h1>
        <p className="mt-1 text-base text-slate-700">
          Keep a locked personal copy of your passwords on your computer or USB
          drive.
        </p>
      </div>

      <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-relaxed text-amber-950">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <p>
          <strong>Keep your Master Password safe:</strong> Your backup file is
          completely locked (encrypted) so nobody can read it without your Master
          Password. Losing both your Master Password and your backups can
          result in permanent loss of saved passwords.
        </p>
      </div>

      {/* Export Section */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-[#EBF3FE] p-3 text-[#0F2547]">
            <Download className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-900">
              Create an Encrypted Backup
            </h2>
            <p className="text-sm text-slate-600">
              Saves {credentials.length} password
              {credentials.length === 1 ? '' : 's'} into a locked{' '}
              <code>.vault.json</code> file. Never stores plain text.
            </p>
          </div>
        </div>

        {exportError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-900"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{exportError}</span>
          </div>
        )}

        {exportSuccess && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{exportSuccess}</span>
          </div>
        )}

        <form onSubmit={handleExport} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="export-master-pw"
              className="block text-sm font-semibold text-slate-800"
            >
              Confirm your Master Password to lock the backup
            </label>
            <input
              id="export-master-pw"
              type="password"
              value={exportPassword}
              onChange={(e) => setExportPassword(e.target.value)}
              className="mt-1.5 min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base"
              placeholder="Enter your master password"
            />
          </div>

          <button
            type="submit"
            disabled={exporting}
            className="inline-flex min-h-[50px] items-center gap-2 rounded-xl bg-[#0F2547] px-6 py-3 text-base font-bold text-white hover:bg-[#173564] disabled:opacity-60"
          >
            <Download className="h-5 w-5" aria-hidden="true" />
            <span>
              {exporting ? 'Creating Encrypted Backup...' : 'Download Backup File'}
            </span>
          </button>
        </form>
      </section>

      {/* Restore Section */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-emerald-50 p-3 text-emerald-800">
            <Upload className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-900">
              Restore from a Backup File
            </h2>
            <p className="text-sm text-slate-600">
              Choose a <code>.vault.json</code> file you saved earlier. VAULT
              checks file integrity before adding passwords back.
            </p>
          </div>
        </div>

        {restoreError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-900"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{restoreError}</span>
          </div>
        )}

        {restoreSuccess && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{restoreSuccess}</span>
          </div>
        )}

        {pendingPreview ? (
          <div
            role="region"
            aria-label="Review previously deleted passwords"
            className="mt-5 space-y-4 rounded-2xl border-2 border-amber-300 bg-amber-50 p-5"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle
                className="mt-0.5 h-6 w-6 shrink-0 text-amber-800"
                aria-hidden="true"
              />
              <div>
                <h3 className="text-lg font-bold text-amber-950">
                  Some passwords in this backup were deleted earlier
                </h3>
                <p className="mt-1 text-sm leading-relaxed text-amber-900">
                  To prevent deleted passwords from coming back by surprise, they
                  are <strong>unchecked</strong> below. Tick only the ones you
                  intentionally want to bring back.
                </p>
                <p className="mt-2 text-xs font-semibold text-amber-950">
                  New entries to add: {newPreviewCount} • Newer/already saved
                  (kept safe): {skippedNewerOrDupCount}
                </p>
              </div>
            </div>

            <ul className="space-y-2.5">
              {deletedPreviewItems.map((item) => {
                const checked = selectedDeletedIds.has(item.id);
                return (
                  <li key={item.id}>
                    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-amber-200 bg-white p-3.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDeletedSelection(item.id)}
                        className="mt-1 h-5 w-5 rounded border-slate-400 text-[#0F2547]"
                      />
                      <div className="min-w-0 flex-1">
                        <span className="block text-base font-bold text-slate-900">
                          Restore “{item.title}”
                        </span>
                        <span className="block text-sm text-slate-600">
                          {item.username} • {item.category}
                          {item.deletedAt
                            ? ` • Deleted ${new Date(
                                item.deletedAt
                              ).toLocaleDateString()}`
                            : ''}
                        </span>
                      </div>
                    </label>
                  </li>
                );
              })}
            </ul>

            <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={restoring}
                onClick={() => {
                  setPendingPreview(null);
                  setSelectedDeletedIds(new Set());
                }}
                className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoring}
                onClick={() => void handleConfirmSelectiveRestore()}
                className="min-h-[48px] rounded-xl bg-[#0F2547] px-6 py-2.5 text-sm font-bold text-white hover:bg-[#173564] disabled:opacity-60"
              >
                {restoring ? 'Restoring...' : 'Confirm Restore'}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleRestore} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="restore-file-input"
                className="block text-sm font-semibold text-slate-800"
              >
                1. Choose your backup file
              </label>
              <input
                id="restore-file-input"
                type="file"
                accept=".json,.vault.json,application/json"
                onChange={handleFilePick}
                className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-slate-50 p-3 text-sm text-slate-800 file:mr-4 file:rounded-lg file:border-0 file:bg-[#0F2547] file:px-4 file:py-2 file:text-sm file:font-bold file:text-white"
              />
              {backupFileName && (
                <p className="mt-1 text-sm text-slate-600">
                  Selected file: <strong>{backupFileName}</strong>
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="restore-master-pw"
                className="block text-sm font-semibold text-slate-800"
              >
                2. Enter the Master Password for this backup
              </label>
              <input
                id="restore-master-pw"
                type="password"
                value={restorePassword}
                onChange={(e) => setRestorePassword(e.target.value)}
                className="mt-1.5 min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base"
                placeholder="Master password used when backup was created"
              />
            </div>

            <button
              type="submit"
              disabled={restoring}
              className="inline-flex min-h-[50px] items-center gap-2 rounded-xl bg-emerald-700 px-6 py-3 text-base font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              <Upload className="h-5 w-5" aria-hidden="true" />
              <span>
                {restoring ? 'Verifying & Restoring...' : 'Restore Passwords'}
              </span>
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
