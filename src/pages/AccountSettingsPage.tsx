import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  LogOut,
  ShieldCheck,
  User,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/vaultHooks';
import { useVault } from '../context/vaultHooks';

export function AccountSettingsPage() {
  const {
    user,
    session,
    isOfflineSession,
    isPasswordRecovery,
    clearPasswordRecovery,
    updateAccountPassword,
    logout,
  } = useAuth();
  const { lockVault } = useVault();
  const navigate = useNavigate();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleUpdateAccountPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (newPassword.length < 8) {
      setError('Please enter an account password of at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('The two passwords do not match.');
      return;
    }

    setSaving(true);
    try {
      const res = await updateAccountPassword(newPassword);
      if (!res.ok) {
        setError(res.error ?? 'Could not update your account password.');
      } else {
        clearPasswordRecovery();
        setNewPassword('');
        setConfirmPassword('');
        setSuccess(
          'Your account sign-in password was updated. Remember: your separate Master Password stays unchanged.'
        );
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleLogout() {
    lockVault();
    await logout();
    navigate('/');
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          Account Settings
        </h1>
        <p className="mt-1 text-base text-slate-700">
          Manage your VAULT account email, sign-in password, and current session.
        </p>
      </div>

      {isPasswordRecovery && (
        <div
          role="status"
          className="rounded-2xl border-2 border-blue-300 bg-[#EBF3FE] p-4 text-sm font-medium text-[#0F2547]"
        >
          <strong>Password reset link opened:</strong> Enter a new account
          sign-in password below. Your separate Master Password and locked
          passwords are not affected.
        </div>
      )}

      {/* Account Details */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-[#EBF3FE] p-3 text-[#0F2547]">
            <User className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-900">Your Account</h2>
            <p className="text-sm text-slate-600">{user?.email}</p>
          </div>
        </div>

        <dl className="mt-5 grid gap-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs font-bold uppercase text-slate-500">
              Email Status
            </dt>
            <dd className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-emerald-800">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>
                {user?.emailConfirmedAt ? 'Verified' : 'Connected'}
              </span>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-bold uppercase text-slate-500">
              Active Browser Session
            </dt>
            <dd className="mt-1 text-sm font-semibold text-slate-800">
              {isOfflineSession
                ? 'Offline local session'
                : session
                ? `Signed in (expires ${new Date(
                    (session.expires_at ?? 0) * 1000
                  ).toLocaleTimeString()})`
                : 'Not connected'}
            </dd>
          </div>
        </dl>
      </section>

      {/* Change Account Sign-In Password */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-xl font-bold text-slate-900">
          Change Account Sign-In Password
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          This changes the password you use to sign into your VAULT account. It
          does not change your Master Password.
        </p>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-900"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{success}</span>
          </div>
        )}

        <form onSubmit={handleUpdateAccountPassword} className="mt-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="acct-new-pw"
                className="block text-sm font-semibold text-slate-800"
              >
                New account password
              </label>
              <input
                id="acct-new-pw"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="mt-1.5 min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base"
                placeholder="At least 8 characters"
              />
            </div>

            <div>
              <label
                htmlFor="acct-confirm-pw"
                className="block text-sm font-semibold text-slate-800"
              >
                Confirm new account password
              </label>
              <input
                id="acct-confirm-pw"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1.5 min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={saving || isOfflineSession}
            className="min-h-[48px] rounded-xl bg-[#0F2547] px-6 py-2.5 text-base font-bold text-white hover:bg-[#173564] disabled:opacity-50"
          >
            {saving ? 'Updating...' : 'Update Account Password'}
          </button>
        </form>
      </section>

      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Sign Out</h2>
            <p className="mt-1 text-sm text-slate-600">
              Locks your vault and signs this browser out of your account.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50 px-5 text-base font-bold text-red-800 hover:bg-red-100"
          >
            <LogOut className="h-5 w-5" aria-hidden="true" />
            <span>Sign Out of VAULT</span>
          </button>
        </div>
      </section>
    </div>
  );
}
