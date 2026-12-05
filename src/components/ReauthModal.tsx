import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';

interface ReauthModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  onVerify: (masterPassword: string) => Promise<boolean>;
  onSuccess: () => void;
  onCancel: () => void;
}

export function ReauthModal({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  onVerify,
  onSuccess,
  onCancel,
}: ReauthModalProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!password) {
      setError('Please enter your master password.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const ok = await onVerify(password);
      if (!ok) {
        setError('That master password did not match. Please try again.');
        return;
      }
      setPassword('');
      onSuccess();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reauth-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center gap-3">
          <div className="rounded-full bg-blue-50 p-2.5 text-[#0F2547]">
            <Lock className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 id="reauth-modal-title" className="text-xl font-bold text-slate-900">
            {title}
          </h2>
        </div>
        <p className="mt-2 text-base leading-relaxed text-slate-700">
          {description}
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="reauth-master-password"
              className="block text-sm font-semibold text-slate-800"
            >
              Master password
            </label>
            <div className="relative mt-1.5">
              <input
                id="reauth-master-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                autoComplete="current-password"
                className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 pr-12 text-base text-slate-900 focus:border-blue-600"
                placeholder="Enter your master password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={
                  showPassword ? 'Hide master password' : 'Show master password'
                }
                className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
              >
                {showPassword ? (
                  <EyeOff className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <Eye className="h-5 w-5" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800"
            >
              {error}
            </p>
          )}

          <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setPassword('');
                setError(null);
                onCancel();
              }}
              className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 py-3 text-base font-semibold text-slate-800 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[48px] rounded-xl bg-[#0F2547] px-5 py-3 text-base font-semibold text-white hover:bg-[#173564] disabled:opacity-60"
            >
              {submitting ? 'Checking...' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
