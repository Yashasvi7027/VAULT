import { useState, type FormEvent } from 'react';
import { AlertCircle, AlertTriangle, Eye, EyeOff, KeyRound } from 'lucide-react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useVault } from '../context/VaultContext';
import { validateMasterPasswordStrength } from '../lib/validation';

export function MasterPasswordSetupPage() {
  const { user } = useAuth();
  const { hasVaultSetup, isUnlocked, setupMasterPassword } = useVault();
  const navigate = useNavigate();

  const [masterPassword, setMasterPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!user) return <Navigate to="/login" replace />;
  if (hasVaultSetup && isUnlocked) return <Navigate to="/onboarding" replace />;
  if (hasVaultSetup) return <Navigate to="/unlock" replace />;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const check = validateMasterPasswordStrength(masterPassword);
    if (!check.valid) {
      setError(check.message);
      return;
    }
    if (masterPassword !== confirmPassword) {
      setError('The two master passwords do not match. Please check both boxes.');
      return;
    }
    if (!acknowledged) {
      setError(
        'Please check the box below to confirm you understand how your master password works.'
      );
      return;
    }

    setSubmitting(true);
    try {
      await setupMasterPassword(masterPassword);
      navigate('/onboarding', { replace: true });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not create your vault right now. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl py-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-[#EBF3FE] p-3 text-[#0F2547]">
            <KeyRound className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <p className="text-sm font-bold uppercase tracking-wide text-blue-700">
              Step 2 of 2
            </p>
            <h1 className="text-2xl font-bold text-slate-900">
              Create Your Master Password
            </h1>
          </div>
        </div>

        <div className="mt-4 rounded-2xl border border-blue-200 bg-[#EBF3FE] p-4 text-sm leading-relaxed text-[#0F2547]">
          <strong>Why a second password?</strong> Your account password lets you
          sign in. Your <strong>Master Password</strong> is your personal key
          that locks and unlocks your saved passwords on your own device. We
          never receive or store your Master Password.
        </div>

        <div className="mt-4 flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-relaxed text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <p>
            <strong>Important:</strong> Because only you know your Master
            Password, we cannot reset it for you if it is forgotten. Write it
            down on paper and keep it somewhere safe at home until you memorize
            it.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-900"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <p className="text-sm font-semibold">{error}</p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-5" noValidate>
          <div>
            <label
              htmlFor="master-password"
              className="block text-base font-semibold text-slate-900"
            >
              Master password
            </label>
            <p className="mt-0.5 text-sm text-slate-600">
              Tip: A memorable 3-word phrase with a number (like{' '}
              <em>BlueRiverTea42</em>) is easy to remember and hard to guess.
            </p>
            <div className="relative mt-2">
              <input
                id="master-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={masterPassword}
                onChange={(e) => setMasterPassword(e.target.value)}
                className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 pr-24 text-base text-slate-900 focus:border-blue-600"
                placeholder="At least 10 characters with letters and a number"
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

          <div>
            <label
              htmlFor="confirm-master-password"
              className="block text-base font-semibold text-slate-900"
            >
              Confirm master password
            </label>
            <input
              id="confirm-master-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="mt-2 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-blue-600"
              placeholder="Type your master password again"
            />
          </div>

          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-1 h-5 w-5 rounded border-slate-400 text-[#0F2547]"
            />
            <span className="text-sm font-medium leading-relaxed text-slate-800">
              I understand that my Master Password is never sent to VAULT and
              that losing both my Master Password and my encrypted backups means
              my saved passwords cannot be recovered.
            </span>
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="min-h-[54px] w-full rounded-xl bg-[#0F2547] px-6 py-3.5 text-lg font-bold text-white transition hover:bg-[#173564] disabled:opacity-60"
          >
            {submitting
              ? 'Creating Your Private Key...'
              : 'Create Master Password & Open Vault'}
          </button>
        </form>
      </div>
    </div>
  );
}
