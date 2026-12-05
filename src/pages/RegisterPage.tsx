import { useState, type FormEvent } from 'react';
import { AlertCircle, ArrowRight, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export function RegisterPage() {
  const { register, isConfigured } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !email.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setError('Please choose an account password with at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('The two passwords you entered do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await register(email, password);
      if (result.error) {
        setError(result.error);
        return;
      }
      if (result.needsEmailVerification) {
        navigate('/verify-email');
      } else {
        navigate('/setup-master-password');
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
            <ShieldCheck className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <p className="text-sm font-bold uppercase tracking-wide text-blue-700">
              Step 1 of 2
            </p>
            <h1 className="text-2xl font-bold text-slate-900">
              Create Your VAULT Account
            </h1>
          </div>
        </div>

        <p className="mt-3 text-base leading-relaxed text-slate-700">
          Start with your email and an account sign-in password. Next, you will
          verify your email and create your separate Master Password that locks
          your vault.
        </p>

        {!isConfigured && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            <strong>Setup note:</strong> Connect your Supabase project in{' '}
            <code>.env</code> (<code>VITE_SUPABASE_URL</code> and{' '}
            <code>VITE_SUPABASE_ANON_KEY</code>) to enable cloud registration.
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

        <form onSubmit={handleSubmit} className="mt-6 space-y-5" noValidate>
          <div>
            <label
              htmlFor="reg-email"
              className="block text-base font-semibold text-slate-900"
            >
              Email address
            </label>
            <input
              id="reg-email"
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
            <label
              htmlFor="reg-password"
              className="block text-base font-semibold text-slate-900"
            >
              Account sign-in password
            </label>
            <p className="mt-0.5 text-sm text-slate-600">
              At least 8 characters. Used only to sign into your account.
            </p>
            <div className="relative mt-2">
              <input
                id="reg-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 pr-24 text-base text-slate-900 focus:border-blue-600"
                placeholder="Choose an account password"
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
              htmlFor="reg-confirm"
              className="block text-base font-semibold text-slate-900"
            >
              Confirm account password
            </label>
            <input
              id="reg-confirm"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="mt-2 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-blue-600"
              placeholder="Re-enter your account password"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F2547] px-6 py-3.5 text-lg font-bold text-white transition hover:bg-[#173564] disabled:opacity-60"
          >
            <span>{submitting ? 'Creating Account...' : 'Create Account'}</span>
            <ArrowRight className="h-5 w-5" aria-hidden="true" />
          </button>
        </form>

        <p className="mt-6 text-center text-base text-slate-700">
          Already have an account?{' '}
          <Link
            to="/login"
            className="font-bold text-[#0F2547] underline hover:text-blue-700"
          >
            Sign In
          </Link>
        </p>
      </div>
    </div>
  );
}
