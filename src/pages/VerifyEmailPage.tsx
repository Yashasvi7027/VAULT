import { useEffect, useState } from 'react';
import { CheckCircle2, MailCheck, RefreshCw } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export function VerifyEmailPage() {
  const {
    user,
    pendingVerificationEmail,
    resendVerificationEmail,
    refreshSession,
  } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState(
    pendingVerificationEmail ?? user?.email ?? ''
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user && user.emailConfirmedAt) {
      navigate('/setup-master-password', { replace: true });
    }
  }, [user, navigate]);

  async function handleCheckVerified() {
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      await refreshSession();
      setStatusMessage(
        'If you already clicked the confirmation link, sign in with your email and password to finish setting up your Master Password.'
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleResend() {
    if (!email.trim()) {
      setError('Please enter your email address so we can resend the link.');
      return;
    }
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await resendVerificationEmail(email);
      if (!res.ok) {
        setError(res.error ?? 'Could not resend email right now.');
      } else {
        setStatusMessage(
          `We sent a fresh verification email to ${email}. Check your inbox and spam folder.`
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg py-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-[#EBF3FE] p-3 text-[#0F2547]">
            <MailCheck className="h-8 w-8" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900">
            Check Your Email Inbox
          </h1>
        </div>

        <p className="mt-4 text-base leading-relaxed text-slate-700">
          We sent a verification link to{' '}
          <strong>{email || 'your email address'}</strong>. Please open that
          email and tap the confirmation link so we know it is really you.
        </p>

        {statusMessage && (
          <div
            role="status"
            className="mt-5 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-medium text-emerald-900"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-900"
          >
            {error}
          </div>
        )}

        <div className="mt-6 space-y-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCheckVerified()}
            className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F2547] px-6 py-3 text-base font-bold text-white hover:bg-[#173564] disabled:opacity-60"
          >
            <RefreshCw className="h-5 w-5" aria-hidden="true" />
            <span>I Verified My Email</span>
          </button>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <label
              htmlFor="verify-resend-email"
              className="block text-sm font-semibold text-slate-800"
            >
              Did not receive the email?
            </label>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input
                id="verify-resend-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="min-h-[48px] flex-1 rounded-xl border border-slate-300 bg-white px-3.5 text-base"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleResend()}
                className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-[#0F2547] hover:bg-slate-100"
              >
                Resend Link
              </button>
            </div>
          </div>
        </div>

        <p className="mt-6 text-center text-base text-slate-700">
          Ready to sign in?{' '}
          <Link to="/login" className="font-bold text-[#0F2547] underline">
            Go to Sign In
          </Link>
        </p>
      </div>
    </div>
  );
}
