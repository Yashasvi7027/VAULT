import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Pencil,
  Trash2,
  Volume2,
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ConflictModal } from '../components/ConflictModal';
import { ReauthModal } from '../components/ReauthModal';
import { useAccessibility } from '../context/AccessibilityContext';
import { useVault } from '../context/VaultContext';
import { CATEGORY_META } from '../lib/categories';
import { isSpeechSynthesisSupported, speakMessage } from '../lib/voice';

export function CredentialDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const {
    credentials,
    preferences,
    deleteCredential,
    recordCredentialAccess,
    verifyMasterPassword,
    resolveConflict,
  } = useVault();
  const { announce } = useAccessibility();

  const credential = credentials.find((c) => c.id === id);

  const [showPassword, setShowPassword] = useState(false);
  const [copiedField, setCopiedField] = useState<'username' | 'password' | null>(
    null
  );
  const [clipboardCountdown, setClipboardCountdown] = useState<number | null>(
    null
  );
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pendingSensitiveAction, setPendingSensitiveAction] = useState<
    'show' | 'copy' | 'speak' | null
  >(null);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);

  // Auto-clear clipboard countdown when copying sensitive fields
  useEffect(() => {
    if (clipboardCountdown === null) return;

    const timer = window.setTimeout(() => {
      if (clipboardCountdown <= 1) {
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText('').catch(() => {});
        }
        setClipboardCountdown(null);
        announce('Clipboard cleared for your safety.', {
          tone: 'info',
          speak: false,
        });
      } else {
        setClipboardCountdown(clipboardCountdown - 1);
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [clipboardCountdown, announce]);

  if (!credential) {
    return (
      <div className="mx-auto max-w-xl rounded-3xl border border-slate-200 bg-white p-8 text-center">
        <h1 className="text-2xl font-bold text-slate-900">
          Password Entry Not Found
        </h1>
        <p className="mt-2 text-base text-slate-600">
          This password may have been deleted on this or another device.
        </p>
        <Link
          to="/vault"
          className="mt-6 inline-flex min-h-[48px] items-center rounded-xl bg-[#0F2547] px-6 font-bold text-white"
        >
          Back to My Vault
        </Link>
      </div>
    );
  }

  const catMeta = CATEGORY_META[credential.category];
  const CatIcon = catMeta.icon;

  async function handleCopy(field: 'username' | 'password', value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 2500);

      if (field === 'password' && preferences.clipboardClearSeconds > 0) {
        setClipboardCountdown(preferences.clipboardClearSeconds);
      }

      await recordCredentialAccess(credential!.id);
      announce(
        field === 'username'
          ? `Copied username for ${credential!.title}.`
          : `Copied password for ${credential!.title}.`,
        { tone: 'success' }
      );
    } catch {
      announce(
        'Your browser blocked automatic copying. Tap Show and copy the text manually.',
        { tone: 'error', speak: false }
      );
    }
  }

  async function handleConfirmDelete() {
    if (!credential) return;
    setDeleting(true);
    try {
      await deleteCredential(credential.id);
      navigate('/vault', { replace: true });
    } finally {
      setDeleting(false);
    }
  }

  function handleSpeakPasswordAfterReauth() {
    if (!credential) return;
    // Speak characters slowly and clearly only after explicit user action + re-authentication
    const spelled = credential.password.split('').join(', ');
    speakMessage(
      `Your password for ${credential.title} has ${credential.password.length} characters: ${spelled}`,
      0.85
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Link
        to="/vault"
        className="inline-flex min-h-[44px] items-center gap-2 text-base font-semibold text-[#0F2547] hover:underline"
      >
        <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        <span>Back to My Vault</span>
      </Link>

      {credential.hasConflict && (
        <div
          role="alert"
          className="flex flex-col justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-amber-800"
              aria-hidden="true"
            />
            <p className="text-sm font-semibold text-amber-950">
              This password was also updated on another device. Review both
              versions so nothing is lost.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setConflictModalOpen(true)}
            className="min-h-[44px] shrink-0 rounded-xl bg-amber-900 px-4 text-sm font-bold text-white"
          >
            Compare Versions
          </button>
        </div>
      )}

      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-5">
          <div className="flex items-center gap-4">
            <div
              className={`flex h-14 w-14 items-center justify-center rounded-2xl ${catMeta.badgeBg} ${catMeta.badgeText}`}
            >
              <CatIcon className="h-7 w-7" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-2xl font-extrabold text-slate-900">
                {credential.title}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-3 py-0.5 text-xs font-bold ${catMeta.badgeBg} ${catMeta.badgeText}`}
                >
                  {credential.category}
                </span>
                <span className="text-sm text-slate-600">
                  Last updated{' '}
                  {new Date(credential.updatedAt).toLocaleDateString()}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link
              to={`/vault/${credential.id}/edit`}
              className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-[#0F2547] hover:bg-slate-50"
            >
              <Pencil className="h-4 w-4" aria-hidden="true" />
              <span>Edit</span>
            </Link>
            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(true)}
              className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm font-bold text-red-800 hover:bg-red-100"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>Delete</span>
            </button>
          </div>
        </div>

        <div className="mt-6 space-y-5">
          {credential.url && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-sm font-semibold text-slate-600">
                Website Address
              </p>
              <a
                href={credential.url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1.5 break-all text-base font-bold text-blue-700 underline"
              >
                <span>{credential.url}</span>
                <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
              </a>
            </div>
          )}

          {/* Username Row */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-sm font-semibold text-slate-600">
              Username or Email
            </p>
            <div className="mt-2 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <p className="break-all text-lg font-bold text-slate-900">
                {credential.username}
              </p>
              <button
                type="button"
                onClick={() => void handleCopy('username', credential.username)}
                className="inline-flex min-h-[46px] shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-[#0F2547] hover:bg-slate-100"
              >
                {copiedField === 'username' ? (
                  <>
                    <Check
                      className="h-4 w-4 text-emerald-700"
                      aria-hidden="true"
                    />
                    <span className="text-emerald-800">Copied Username</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>Copy Username</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Password Row */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-sm font-semibold text-slate-600">Password</p>
            <div className="mt-2 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <p
                className="break-all font-mono text-lg font-bold text-slate-900"
                aria-label={
                  showPassword ? 'Password shown' : 'Password hidden'
                }
              >
                {showPassword
                  ? credential.password
                  : '•'.repeat(Math.min(Math.max(credential.password.length, 8), 16))}
              </p>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (showPassword) {
                      setShowPassword(false);
                    } else {
                      setPendingSensitiveAction('show');
                    }
                  }}
                  className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-800 hover:bg-slate-100"
                >
                  {showPassword ? (
                    <>
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                      <span>Hide Password</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-4 w-4" aria-hidden="true" />
                      <span>Show Password</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setPendingSensitiveAction('copy')}
                  className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl bg-[#0F2547] px-4 py-2 text-sm font-bold text-white hover:bg-[#173564]"
                >
                  {copiedField === 'password' ? (
                    <>
                      <Check className="h-4 w-4" aria-hidden="true" />
                      <span>Copied Password</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" aria-hidden="true" />
                      <span>Copy Password</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {clipboardCountdown !== null && (
              <p className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900">
                Password copied. For your safety, your clipboard will clear in{' '}
                <strong>{clipboardCountdown}s</strong>.
              </p>
            )}

            {isSpeechSynthesisSupported() && (
              <div className="mt-3 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setPendingSensitiveAction('speak')}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-800 hover:bg-slate-100"
                >
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                  <span>Read Password Aloud (Requires Master Password)</span>
                </button>
              </div>
            )}
          </div>

          {credential.notes && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-sm font-semibold text-slate-600">Notes</p>
              <p className="mt-1.5 whitespace-pre-wrap text-base leading-relaxed text-slate-800">
                {credential.notes}
              </p>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={`Delete “${credential.title}”?`}
        description="This will remove this saved password from this device and from your other synced devices. This cannot be undone unless you restore an earlier backup."
        confirmLabel="Yes, Delete Password"
        cancelLabel="Keep Password"
        destructive
        busy={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setConfirmDeleteOpen(false)}
      />

      <ReauthModal
        open={pendingSensitiveAction !== null}
        title={
          pendingSensitiveAction === 'speak'
            ? 'Confirm Before Reading Aloud'
            : pendingSensitiveAction === 'copy'
            ? 'Confirm Before Copying Password'
            : 'Confirm Before Showing Password'
        }
        description={
          pendingSensitiveAction === 'speak'
            ? 'Make sure nobody nearby can overhear. Enter your master password to hear this password spoken aloud.'
            : pendingSensitiveAction === 'copy'
            ? 'Enter your master password to copy this saved password to your clipboard.'
            : 'Make sure nobody is looking at your screen. Enter your master password to reveal this saved password.'
        }
        confirmLabel={
          pendingSensitiveAction === 'speak'
            ? 'Read Aloud'
            : pendingSensitiveAction === 'copy'
            ? 'Copy Password'
            : 'Show Password'
        }
        onVerify={verifyMasterPassword}
        onSuccess={() => {
          const action = pendingSensitiveAction;
          setPendingSensitiveAction(null);
          if (action === 'show') {
            setShowPassword(true);
            void recordCredentialAccess(credential.id);
          } else if (action === 'copy') {
            void handleCopy('password', credential.password);
          } else if (action === 'speak') {
            handleSpeakPasswordAfterReauth();
          }
        }}
        onCancel={() => setPendingSensitiveAction(null)}
      />

      <ConflictModal
        credential={conflictModalOpen ? credential : null}
        onResolve={resolveConflict}
        onClose={() => setConflictModalOpen(false)}
      />
    </div>
  );
}
