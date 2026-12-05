import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff, LogIn } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export function LoginPage() {
  const {
    login,
    sendPasswordReset,
    sessionExpiredNotice,
    clearSessionExpiredNotice,
  } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [forgotMode, setForgotMode] = useState(false);
  const [resetSent, setResetSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    clearSessionExpiredNotice();

    if (!email.trim() || !password) {
      setError('Please enter both your email address and account password.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await login(email, password);
      if (!result.ok) {
        if (result.needsVerification) {
          navigate('/verify-email');
          return;
        }
        setError(result.error ?? 'Could not sign in.');
        return;
      }
      navigate('/unlock');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setResetSent(null);

    if (!email.trim() || !email.includes('@')) {
      setError('Please enter your account email address first.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await sendPasswordReset(email);
      if (!res.ok) {
        setError(res.error ?? 'Could not send reset email.');
      } else {
        setResetSent(
          `If an account exists for ${email}, we sent a link to reset your account sign-in password. Note: your separate Master Password cannot be reset by email.`
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg py-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-[#EBF3FE] p-3 text-[#0F2547]">
            <LogIn className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              {forgotMode ? 'Reset Account Password' : 'Sign In to VAULT'}
            </h1>
            <p className="text-sm text-slate-600">
              {forgotMode
                ? 'We will email you a reset link for your account sign-in.'
                : 'Enter your email and account password to reach your vault.'}
            </p>
          </div>
        </div>

        {sessionExpiredNotice && (
          <div
            role="status"
            className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-medium text-amber-950"
          >
            {sessionExpiredNotice}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-900"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <p className="text-sm font-semibold">{error}</p>
          </div>
        )}

        {resetSent && (
          <div
            role="status"
            className="mt-5 flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <p className="text-sm font-medium">{resetSent}</p>
          </div>
        )}

        {forgotMode ? (
          <form onSubmit={handleForgotSubmit} className="mt-6 space-y-5">
            <div>
              <label
                htmlFor="reset-email"
                className="block text-base font-semibold text-slate-900"
              >
                Account email address
              </label>
              <input
                id="reset-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-2 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-blue-600"
                placeholder="you@example.com"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="min-h-[52px] w-full rounded-xl bg-[#0F2547] px-6 py-3 text-lg font-bold text-white hover:bg-[#173564] disabled:opacity-60"
            >
              {submitting ? 'Sending...' : 'Send Reset Email'}
            </button>

            <button
              type="button"
              onClick={() => {
                setForgotMode(false);
                setError(null);
              }}
              className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-6 py-3 text-base font-semibold text-slate-800 hover:bg-slate-50"
            >
              Back to Sign In
            </button>
          </form>
        ) : (
          <form onSubmit={handleLogin} className="mt-6 space-y-5" noValidate>
            <div>
              <label
                htmlFor="login-email"
                className="block text-base font-semibold text-slate-900"
              >
                Email address
              </label>
              <input
                id="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-2 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-blue-600"
                placeholder="you@example.com"
              />
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="login-password"
                  className="block text-base font-semibold text-slate-900"
                >
                  Account password
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setForgotMode(true);
                    setError(null);
                  }}
                  className="text-sm font-semibold text-[#0F2547] underline hover:text-blue-700"
                >
                  Forgot account password?
                </button>
              </div>
              <div className="relative mt-2">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 pr-24 text-base text-slate-900 focus:border-blue-600"
                  placeholder="Enter your account password"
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
              disabled={submitting}
              className="min-h-[52px] w-full rounded-xl bg-[#0F2547] px-6 py-3.5 text-lg font-bold text-white transition hover:bg-[#173564] disabled:opacity-60"
            >
              {submitting ? 'Signing In...' : 'Sign In'}
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-base text-slate-700">
          New to VAULT?{' '}
          <Link
            to="/register"
            className="font-bold text-[#0F2547] underline hover:text-blue-700"
          >
            Create an Account
          </Link>
        </p>
      </div>
    </div>
  );
}
