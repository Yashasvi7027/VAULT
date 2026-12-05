import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Download,
  Lock,
  Shield,
  Smartphone,
} from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useVault } from '../context/VaultContext';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function WelcomePage() {
  const { user, loading } = useAuth();
  const { isUnlocked, hasVaultSetup } = useVault();
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  if (!loading && user) {
    if (!hasVaultSetup) return <Navigate to="/setup-master-password" replace />;
    if (!isUnlocked) return <Navigate to="/unlock" replace />;
    return <Navigate to="/dashboard" replace />;
  }

  async function handleInstall() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }

  return (
    <div className="mx-auto max-w-4xl py-6 sm:py-12">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-12">
        <div className="flex items-center gap-3">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#0F2547] text-white">
            <Shield className="h-8 w-8" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight text-[#0F2547] sm:text-4xl">
              VAULT
            </h1>
            <p className="text-base font-medium text-slate-600">
              Simple, private password keeper
            </p>
          </div>
        </div>

        <h2 className="mt-8 text-2xl font-bold leading-snug text-slate-900 sm:text-3xl">
          All your passwords in one safe, easy-to-read place.
        </h2>
        <p className="mt-4 max-w-2xl text-lg leading-relaxed text-slate-700">
          Stop worrying about forgetting logins or writing them on sticky notes.
          VAULT locks your passwords on your device before saving a private copy
          to the cloud, so only you can read them.
        </p>

        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
          <Link
            to="/register"
            className="inline-flex min-h-[56px] items-center justify-center rounded-2xl bg-[#0F2547] px-8 py-4 text-lg font-bold text-white transition hover:bg-[#173564]"
          >
            Create Your Free Vault
          </Link>
          <Link
            to="/login"
            className="inline-flex min-h-[56px] items-center justify-center rounded-2xl border-2 border-[#0F2547] bg-white px-8 py-4 text-lg font-bold text-[#0F2547] transition hover:bg-[#EBF3FE]"
          >
            I Already Have an Account
          </Link>
          {installPrompt && (
            <button
              type="button"
              onClick={() => void handleInstall()}
              className="inline-flex min-h-[56px] items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-slate-50 px-6 py-4 text-base font-semibold text-slate-800 hover:bg-slate-100"
            >
              <Download className="h-5 w-5" aria-hidden="true" />
              <span>Install App</span>
            </button>
          )}
        </div>

        <div className="mt-10 grid gap-5 sm:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <Lock className="h-7 w-7 text-[#0F2547]" aria-hidden="true" />
            <h3 className="mt-3 text-lg font-bold text-slate-900">
              Private by Design
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
              Your master password never leaves your device. Even we cannot see
              your saved passwords.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <Cloud className="h-7 w-7 text-[#0F2547]" aria-hidden="true" />
            <h3 className="mt-3 text-lg font-bold text-slate-900">
              Works Online & Offline
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
              Look up or add passwords even without internet. Changes sync
              automatically when you reconnect.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <Smartphone className="h-7 w-7 text-[#0F2547]" aria-hidden="true" />
            <h3 className="mt-3 text-lg font-bold text-slate-900">
              Built for Everyone
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
              Large buttons, clear labels, optional voice search, and simple
              step-by-step guides.
            </p>
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-center gap-4 border-t border-slate-200 pt-6 text-sm text-slate-600">
          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-800">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            Two-step lock: Account login + Private Master Password
          </span>
          <Link
            to="/help"
            className="font-semibold text-[#0F2547] underline hover:text-blue-700"
          >
            Read our simple guide on how VAULT works
          </Link>
        </div>
      </div>
    </div>
  );
}
