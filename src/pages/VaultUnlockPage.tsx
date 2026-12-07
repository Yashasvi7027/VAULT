import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  Fingerprint,
  Lock,
  LogOut,
  Unlock,
} from 'lucide-react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/vaultHooks';
import { useVault } from '../context/vaultHooks';
import { verifyBiometricCredential } from '../lib/webauthn';

export function VaultUnlockPage() {
  const { user, logout } = useAuth();
  const {
    hasVaultSetup,
    checkingMetadata,
    isUnlocked,
    unlockVault,
    lockReason,
    preferences,
    isOnline,
  } = useVault();
  const navigate = useNavigate();

  const [masterPassword, setMasterPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [biometricConfirmed, setBiometricConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!user) return <Navigate to="/login" replace />;
  if (checkingMetadata) {
    return (
      <div className="py-16 text-center text-lg font-semibold text-slate-700">
        Checking your vault setup...
      </div>
    );
  }
  if (!hasVaultSetup) {
    return <Navigate to="/setup-master-password" replace />;
  }
  if (isUnlocked) {
    return (
      <Navigate
        to={preferences.onboardingCompleted ? '/dashboard' : '/onboarding'}
        replace
      />
    );
  }

  async function handleUnlock(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!masterPassword) {
      setError('Please enter your master password.');
      return;
    }

    setSubmitting(true);
    try {
      await unlockVault(masterPassword);
      setMasterPassword('');
      navigate(preferences.onboardingCompleted ? '/dashboard' : '/onboarding', {
        replace: true,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Incorrect master password. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBiometricCheck() {
    if (!preferences.biometricCredentialId) return;
    setError(null);
    try {
      const ok = await verifyBiometricCredential(
        preferences.biometricCredentialId
      );
      if (ok) {
        setBiometricConfirmed(true);
      }
    } catch {
      setError(
        'Device biometric check did not complete. Enter your master password below to unlock.'
      );
    }
  }

  return (
    <div className="mx-auto max-w-lg py-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-[#0F2547] p-3 text-white">
            <Lock className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              Unlock Your Vault
            </h1>
            <p className="text-sm font-medium text-slate-600">{user.email}</p>
          </div>
        </div>

        <p className="mt-4 text-base leading-relaxed text-slate-700">
          {isOnline
            ? 'Enter your Master Password to open your saved passwords.'
            : 'You are offline, and your local vault is ready. Enter your Master Password to unlock it on this device.'}
        </p>

        {lockReason && (
          <div
            role="status"
            className="mt-4 rounded-xl border border-blue-200 bg-[#EBF3FE] p-4 text-sm font-medium text-[#0F2547]"
          >
            {lockReason}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-900"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <p className="text-sm font-semibold">{error}</p>
          </div>
        )}

        {preferences.biometricEnabled && preferences.biometricCredentialId && (
          <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Fingerprint
                  className="h-6 w-6 text-[#0F2547]"
                  aria-hidden="true"
                />
                <span className="text-sm font-semibold text-slate-800">
                  {biometricConfirmed
                    ? 'Device identity verified — enter Master Password to decrypt'
                    : 'Optional quick device check'}
                </span>
              </div>
              {!biometricConfirmed && (
                <button
                  type="button"
                  onClick={() => void handleBiometricCheck()}
                  className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-bold text-[#0F2547] hover:bg-slate-100"
                >
                  Verify Device
                </button>
              )}
            </div>
          </div>
        )}

        <form onSubmit={handleUnlock} className="mt-6 space-y-5">
          <div>
            <label
              htmlFor="unlock-master-password"
              className="block text-base font-semibold text-slate-900"
            >
              Master password
            </label>
            <div className="relative mt-2">
              <input
                id="unlock-master-password"
                name="vault-master-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoFocus
                autoComplete="off"
                value={masterPassword}
                onChange={(e) => setMasterPassword(e.target.value)}
                className="min-h-[52px] w-full rounded-xl border border-slate-300 bg-white px-4 pr-24 text-base text-slate-900 focus:border-blue-600"
                placeholder="Enter your master password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-2 top-1/2 flex min-h-[40px] -translate-y-1/2 items-center gap-1 rounded-lg px-3 text-sm font-semibold text-[#0F2547] hover:bg-slate-100"
              >
                {showPassword ? (
                  <>
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                    <span>Hide</span>
                  </>
                ) : (
                  <>
                    <Eye className="h-4 w-4" aria-hidden="true" />
                    <span>Show</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || checkingMetadata}
            className="inline-flex min-h-[54px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F2547] px-6 py-3.5 text-lg font-bold text-white transition hover:bg-[#173564] disabled:opacity-60"
          >
            <Unlock className="h-5 w-5" aria-hidden="true" />
            <span>{submitting ? 'Unlocking Vault...' : 'Unlock Vault'}</span>
          </button>
        </form>

        <div className="mt-6 flex items-center justify-between border-t border-slate-200 pt-5 text-sm">
          <button
            type="button"
            onClick={() => {
              void logout().then(() => navigate('/login'));
            }}
            className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-slate-900"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>Sign in with a different account</span>
          </button>
        </div>
      </div>
    </div>
  );
}
