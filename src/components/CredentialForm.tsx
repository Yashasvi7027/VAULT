import { useState, type FormEvent } from 'react';
import { AlertCircle, Check, Eye, EyeOff } from 'lucide-react';
import { CATEGORY_LIST } from '../lib/categories';
import {
  credentialPayloadSchema,
  normalizeUrlInput,
} from '../lib/validation';
import type { CredentialCategory, DecryptedCredential } from '../types/vault';
import type { NewCredentialInput } from '../context/VaultContext';

interface CredentialFormProps {
  initialValues?: Partial<NewCredentialInput>;
  existingCredentials?: DecryptedCredential[];
  editingId?: string;
  submitLabel: string;
  onSubmit: (values: NewCredentialInput) => Promise<void>;
  onCancel: () => void;
}

export function CredentialForm({
  initialValues,
  existingCredentials = [],
  editingId,
  submitLabel,
  onSubmit,
  onCancel,
}: CredentialFormProps) {
  const [title, setTitle] = useState(initialValues?.title ?? '');
  const [url, setUrl] = useState(initialValues?.url ?? '');
  const [username, setUsername] = useState(initialValues?.username ?? '');
  const [password, setPassword] = useState(initialValues?.password ?? '');
  const [category, setCategory] = useState<CredentialCategory>(
    initialValues?.category ?? 'Personal'
  );
  const [notes, setNotes] = useState(initialValues?.notes ?? '');
  const [showPassword, setShowPassword] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const duplicateMatch = existingCredentials.find(
    (c) =>
      c.id !== editingId &&
      title.trim().length > 0 &&
      username.trim().length > 0 &&
      c.title.trim().toLowerCase() === title.trim().toLowerCase() &&
      c.username.trim().toLowerCase() === username.trim().toLowerCase()
  );

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFieldError(null);

    const normalizedUrl = normalizeUrlInput(url);
    const parsed = credentialPayloadSchema.safeParse({
      title: title.trim(),
      url: normalizedUrl,
      username: username.trim(),
      password,
      category,
      notes,
      accessCount: 0,
      lastAccessedAt: null,
    });

    if (!parsed.success) {
      setFieldError(
        parsed.error.issues[0]?.message ??
          'Please check the fields above and try again.'
      );
      return;
    }

    setSaving(true);
    try {
      await onSubmit({
        title: parsed.data.title,
        url: parsed.data.url,
        username: parsed.data.username,
        password: parsed.data.password,
        category: parsed.data.category,
        notes: parsed.data.notes,
      });
    } catch (err) {
      setFieldError(
        err instanceof Error
          ? err.message
          : 'Could not save this password. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6" noValidate>
      {fieldError && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-900"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <p className="text-base font-medium">{fieldError}</p>
        </div>
      )}

      {duplicateMatch && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <p className="text-sm font-medium">
            Heads up: You already have an entry saved for{' '}
            <strong>{duplicateMatch.title}</strong> with username{' '}
            <strong>{duplicateMatch.username}</strong>. Saving will create
            another entry unless you edit the existing one.
          </p>
        </div>
      )}

      <div>
        <label
          htmlFor="cred-title"
          className="block text-base font-semibold text-slate-900"
        >
          Website or app name <span className="text-red-700">*</span>
        </label>
        <p className="mt-0.5 text-sm text-slate-600">
          For example: Gmail, Chase Bank, or Facebook
        </p>
        <input
          id="cred-title"
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="mt-2 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-blue-600"
          placeholder="e.g., Gmail"
        />
      </div>

      <div>
        <label
          htmlFor="cred-url"
          className="block text-base font-semibold text-slate-900"
        >
          Website address (optional)
        </label>
        <p className="mt-0.5 text-sm text-slate-600">
          Adding the website link helps you open it with one tap later.
        </p>
        <input
          id="cred-url"
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="mt-2 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-blue-600"
          placeholder="e.g., https://mail.google.com"
        />
      </div>

      <div>
        <label
          htmlFor="cred-username"
          className="block text-base font-semibold text-slate-900"
        >
          Username or email <span className="text-red-700">*</span>
        </label>
        <input
          id="cred-username"
          type="text"
          required
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          className="mt-2 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-blue-600"
          placeholder="e.g., name@example.com"
        />
      </div>

      <div>
        <label
          htmlFor="cred-password"
          className="block text-base font-semibold text-slate-900"
        >
          Password <span className="text-red-700">*</span>
        </label>
        <div className="relative mt-2">
          <input
            id="cred-password"
            type={showPassword ? 'text' : 'password'}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 pr-24 text-base text-slate-900 focus:border-blue-600"
            placeholder="Enter the password for this account"
          />
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            className="absolute right-2 top-1/2 flex min-h-[40px] -translate-y-1/2 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-[#0F2547] hover:bg-slate-100"
            aria-label={showPassword ? 'Hide password' : 'Show password'}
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

      <fieldset>
        <legend className="block text-base font-semibold text-slate-900">
          Category
        </legend>
        <p className="mt-0.5 text-sm text-slate-600">
          Pick a folder so it is easy to find later.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {CATEGORY_LIST.map((cat) => {
            const Icon = cat.icon;
            const selected = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                aria-pressed={selected}
                className={`flex min-h-[52px] items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-left text-sm font-semibold transition ${
                  selected
                    ? 'border-[#0F2547] bg-[#EBF3FE] text-[#0F2547] ring-2 ring-[#2563EB]'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span className="truncate">{cat.label}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      <div>
        <label
          htmlFor="cred-notes"
          className="block text-base font-semibold text-slate-900"
        >
          Notes (optional)
        </label>
        <p className="mt-0.5 text-sm text-slate-600">
          Any helpful reminders like security questions or account numbers.
        </p>
        <textarea
          id="cred-notes"
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="mt-2 w-full rounded-xl border border-slate-300 bg-white p-4 text-base text-slate-900 focus:border-blue-600"
          placeholder="Optional private notes..."
        />
      </div>

      <div className="flex flex-col-reverse gap-3 border-t border-slate-200 pt-5 sm:flex-row sm:justify-end">
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="min-h-[52px] rounded-xl border border-slate-300 bg-white px-6 py-3 text-base font-semibold text-slate-800 hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-xl bg-[#0F2547] px-7 py-3 text-base font-semibold text-white transition hover:bg-[#173564] disabled:opacity-60"
        >
          <Check className="h-5 w-5" aria-hidden="true" />
          <span>{saving ? 'Encrypting & Saving...' : submitLabel}</span>
        </button>
      </div>
    </form>
  );
}
