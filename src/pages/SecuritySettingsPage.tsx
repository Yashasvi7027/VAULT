import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Fingerprint,
  Lock,
  RefreshCw,
  Shield,
  Smartphone,
  User,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useAccessibility } from '../context/vaultHooks';
import { useAuth } from '../context/vaultHooks';
import { useVault } from '../context/vaultHooks';
import { validateMasterPasswordStrength } from '../lib/validation';
import {
  isBiometricSupported,
  registerBiometricCredential,
} from '../lib/webauthn';

export function SecuritySettingsPage() {
  const { user } = useAuth();
  const {
    vaultMetadata,
    preferences,
    updatePreferences,
    changeMasterPassword,
    lockVault,
  } = useVault();
  const hasMetadataConflict = vaultMetadata?.syncStatus === 'conflict';
  const { largeText, voiceGuidance, announce } = useAccessibility();
  const navigate = useNavigate();

  const [currentMaster, setCurrentMaster] = useState('');
  const [newMaster, setNewMaster] = useState('');
  const [confirmNewMaster, setConfirmNewMaster] = useState('');
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState<string | null>(null);
  const [savingPw, setSavingPw] = useState(false);

  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);

  useEffect(() => {
    void isBiometricSupported().then(setBiometricAvailable);
  }, []);

  async function handleChangeMasterPassword(e: FormEvent) {
    e.preventDefault();
    setPwError(null);
    setPwSuccess(null);

    if (!currentMaster) {
      setPwError('Please enter your current master password.');
      return;
    }
    const check = validateMasterPasswordStrength(newMaster);
    if (!check.valid) {
      setPwError(check.message);
      return;
    }
    if (newMaster !== confirmNewMaster) {
      setPwError('The new master passwords do not match.');
      return;
    }

    setSavingPw(true);
    try {
      await changeMasterPassword(currentMaster, newMaster);
      setCurrentMaster('');
      setNewMaster('');
      setConfirmNewMaster('');
      setPwSuccess(
        'Your master password was updated and your vault key was re-wrapped safely.'
      );
    } catch (err) {
      setPwError(
        err instanceof Error
          ? err.message
          : 'Could not update your master password.'
      );
    } finally {
      setSavingPw(false);
    }
  }

  async function handleToggleBiometric() {
    if (!user) return;
    setBiometricBusy(true);
    try {
      if (preferences.biometricEnabled) {
        await updatePreferences({
          biometricEnabled: false,
          biometricCredentialId: null,
        });
        announce('Biometric device check turned off.', { tone: 'info' });
      } else {
        const credId = await registerBiometricCredential(user.id, user.email);
        await updatePreferences({
          biometricEnabled: true,
          biometricCredentialId: credId,
        });
        announce('Biometric device check turned on.', { tone: 'success' });
      }
    } catch (err) {
      announce(
        err instanceof Error
          ? err.message
          : 'Could not set up biometric verification on this browser.',
        { tone: 'error', speak: false }
      );
    } finally {
      setBiometricBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
            Security & Comfort Settings
          </h1>
          <p className="mt-1 text-base text-slate-700">
            Manage your Master Password, auto-lock timer, and readability.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            lockVault('You locked your vault.');
            navigate('/unlock');
          }}
          className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-[#0F2547] px-5 py-2.5 text-base font-bold text-white hover:bg-[#173564]"
        >
          <Lock className="h-5 w-5" aria-hidden="true" />
          <span>Lock Vault Now</span>
        </button>
      </div>

      {/* Quick Settings Nav */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Link
          to="/settings/account"
          className="flex min-h-[60px] items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 font-bold text-[#0F2547] hover:border-blue-300"
        >
          <User className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>Account Settings</span>
        </Link>
        <Link
          to="/settings/devices"
          className="flex min-h-[60px] items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 font-bold text-[#0F2547] hover:border-blue-300"
        >
          <Smartphone className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>Connected Devices</span>
        </Link>
        <Link
          to="/settings/sync"
          className="flex min-h-[60px] items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 font-bold text-[#0F2547] hover:border-blue-300"
        >
          <RefreshCw className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>Sync Status</span>
        </Link>
        <Link
          to="/settings/backup"
          className="flex min-h-[60px] items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 font-bold text-[#0F2547] hover:border-blue-300"
        >
          <Download className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>Backup & Restore</span>
        </Link>
      </div>

      {/* Auto-Lock & Clipboard & Accessibility */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-xl font-bold text-slate-900">
          Automatic Locking & Accessibility
        </h2>

        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <div>
            <label
              htmlFor="auto-lock-select"
              className="block text-base font-semibold text-slate-900"
            >
              Lock vault automatically after inactivity
            </label>
            <select
              id="auto-lock-select"
              value={preferences.autoLockMinutes}
              onChange={(e) =>
                void updatePreferences({
                  autoLockMinutes: Number(e.target.value),
                })
              }
              className="mt-2 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base font-medium text-slate-900"
            >
              <option value={2}>2 minutes</option>
              <option value={5}>5 minutes</option>
              <option value={10}>10 minutes (Recommended)</option>
              <option value={30}>30 minutes</option>
              <option value={0}>Only when I lock it manually</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="clipboard-clear-select"
              className="block text-base font-semibold text-slate-900"
            >
              Clear copied password from clipboard after
            </label>
            <select
              id="clipboard-clear-select"
              value={preferences.clipboardClearSeconds}
              onChange={(e) =>
                void updatePreferences({
                  clipboardClearSeconds: Number(e.target.value),
                })
              }
              className="mt-2 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base font-medium text-slate-900"
            >
              <option value={15}>15 seconds</option>
              <option value={30}>30 seconds (Recommended)</option>
              <option value={60}>60 seconds</option>
              <option value={0}>Do not clear automatically</option>
            </select>
          </div>
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div>
              <span className="block text-base font-bold text-slate-900">
                Larger Text Size
              </span>
              <span className="text-sm text-slate-600">
                Makes all labels and buttons easier to read.
              </span>
            </div>
            <input
              type="checkbox"
              checked={largeText}
              onChange={(e) =>
                void updatePreferences({ largeTextMode: e.target.checked })
              }
              className="h-6 w-6 rounded border-slate-400 text-[#0F2547]"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div>
              <span className="block text-base font-bold text-slate-900">
                Spoken Action Confirmations
              </span>
              <span className="text-sm text-slate-600">
                Speaks confirmations like “Saved password” (never speaks
                passwords automatically).
              </span>
            </div>
            <input
              type="checkbox"
              checked={voiceGuidance}
              onChange={(e) =>
                void updatePreferences({ voiceEnabled: e.target.checked })
              }
              className="h-6 w-6 rounded border-slate-400 text-[#0F2547]"
            />
          </label>
        </div>
      </section>

      {/* Biometric check */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <Fingerprint
              className="mt-0.5 h-7 w-7 shrink-0 text-[#0F2547]"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-xl font-bold text-slate-900">
                Device Biometric Verification (Optional)
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">
                Adds an extra Touch ID, Face ID, or Windows Hello check on the
                unlock screen. Your Master Password is still required to decrypt
                your vault key because browsers do not expose raw biometric keys
                for Argon2 encryption.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={!biometricAvailable || biometricBusy}
            onClick={() => void handleToggleBiometric()}
            className="min-h-[48px] shrink-0 rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-[#0F2547] hover:bg-slate-50 disabled:opacity-50"
          >
            {!biometricAvailable
              ? 'Not Supported Here'
              : preferences.biometricEnabled
              ? 'Turn Off Biometric Check'
              : 'Enable Biometric Check'}
          </button>
        </div>
      </section>

      {/* Change Master Password */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-3">
          <Shield className="h-6 w-6 text-[#0F2547]" aria-hidden="true" />
          <h2 className="text-xl font-bold text-slate-900">
            Change Master Password
          </h2>
        </div>
        <p className="mt-2 text-base text-slate-700">
          Changing your Master Password securely re-locks your personal vault key
          with your new password without needing to re-encrypt every entry.
        </p>

        {pwError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-900"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{pwError}</span>
          </div>
        )}

        {pwSuccess && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{pwSuccess}</span>
          </div>
        )}

        {hasMetadataConflict && (
          <div
            role="alert"
            className="mt-4 flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-950"
          >
            <span>
              You have an unresolved Master Password sync conflict. Please
              resolve it in Sync Status before changing your Master Password.
            </span>
            <Link
              to="/settings/sync"
              className="inline-flex w-fit items-center underline hover:text-amber-900"
            >
              Open Sync Status
            </Link>
          </div>
        )}

        <form onSubmit={handleChangeMasterPassword} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="sec-cur-master"
              className="block text-sm font-semibold text-slate-800"
            >
              Current master password
            </label>
            <input
              id="sec-cur-master"
              type="password"
              value={currentMaster}
              onChange={(e) => setCurrentMaster(e.target.value)}
              className="mt-1.5 min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="sec-new-master"
                className="block text-sm font-semibold text-slate-800"
              >
                New master password
              </label>
              <input
                id="sec-new-master"
                type="password"
                value={newMaster}
                onChange={(e) => setNewMaster(e.target.value)}
                className="mt-1.5 min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base"
              />
            </div>

            <div>
              <label
                htmlFor="sec-confirm-master"
                className="block text-sm font-semibold text-slate-800"
              >
                Confirm new master password
              </label>
              <input
                id="sec-confirm-master"
                type="password"
                value={confirmNewMaster}
                onChange={(e) => setConfirmNewMaster(e.target.value)}
                className="mt-1.5 min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={savingPw || hasMetadataConflict}
            className="min-h-[50px] rounded-xl bg-[#0F2547] px-6 py-3 text-base font-bold text-white hover:bg-[#173564] disabled:opacity-60"
          >
            {savingPw ? 'Updating Master Key...' : 'Update Master Password'}
          </button>
        </form>
      </section>
    </div>
  );
}
