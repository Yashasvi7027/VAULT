import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Cloud,
  Download,
  KeyRound,
  PlusCircle,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useVault } from '../context/vaultHooks';

const ONBOARDING_STEPS = [
  {
    title: '1. Your Account Is Ready',
    icon: CheckCircle2,
    summary:
      'You created your VAULT account so your encrypted passwords can follow you safely across your phone, tablet, or computer.',
    tip: 'Your account email is only used to recognize your account — it never unlocks your passwords on its own.',
  },
  {
    title: '2. Your Master Password Is Your Personal Key',
    icon: KeyRound,
    summary:
      'Your Master Password unlocks your vault right here on your device. It is never sent to any server.',
    tip: 'Keep a written copy of your Master Password in a safe place at home until you know it by heart.',
  },
  {
    title: '3. How VAULT Protects Your Passwords',
    icon: ShieldCheck,
    summary:
      'Before anything leaves your screen, VAULT scrambles it into unreadable code using your Master Password key.',
    tip: 'Think of it like locking papers inside a personal safe before storing the safe in a bank.',
  },
  {
    title: '4. Saving Your First Password',
    icon: PlusCircle,
    summary:
      'Tap the big "Add Password" button on your Home screen anytime to save a website name, your email/username, and your password.',
    tip: 'Pick a simple folder like Banking, Email, or Shopping so it is easy to find later.',
  },
  {
    title: '5. Finding & Copying a Saved Password',
    icon: Search,
    summary:
      'Type or speak a website name in Search, open it, and tap "Copy Password" — then paste it where you need to sign in.',
    tip: 'Your password stays hidden with dots until you tap "Show Password".',
  },
  {
    title: '6. Automatic Cloud Sync & Offline Access',
    icon: Cloud,
    summary:
      'Every password is saved directly on this device first so it works even without internet, and syncs automatically when online.',
    tip: 'Look at the top status badge: green "Synced" means all your devices are up to date.',
  },
  {
    title: '7. Save an Encrypted Backup File',
    icon: Download,
    summary:
      'Once you add your important passwords, visit Backup & Restore in Settings to save a locked backup file on a USB drive or trusted folder.',
    tip: 'A backup keeps you protected even if you lose your phone and forget where you saved your account details.',
  },
];

export function OnboardingPage() {
  const { updatePreferences, credentials } = useVault();
  const navigate = useNavigate();
  const [stepIndex, setStepIndex] = useState(0);

  const current = ONBOARDING_STEPS[stepIndex];
  const Icon = current.icon;
  const isLast = stepIndex === ONBOARDING_STEPS.length - 1;

  async function finishAndGo(destination: string) {
    await updatePreferences({ onboardingCompleted: true });
    navigate(destination, { replace: true });
  }

  return (
    <div className="mx-auto max-w-2xl py-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-10">
        <div className="flex items-center justify-between gap-4">
          <span className="rounded-full bg-[#EBF3FE] px-3.5 py-1 text-sm font-bold text-[#0F2547]">
            Guide {stepIndex + 1} of {ONBOARDING_STEPS.length}
          </span>
          <button
            type="button"
            onClick={() => void finishAndGo('/dashboard')}
            className="text-sm font-semibold text-slate-600 underline hover:text-slate-900"
          >
            Skip tutorial
          </button>
        </div>

        <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className={`h-full rounded-full bg-[#0F2547] transition-all ${
              [
                'w-[14%]',
                'w-[28%]',
                'w-[42%]',
                'w-[57%]',
                'w-[71%]',
                'w-[85%]',
                'w-full',
              ][stepIndex] ?? 'w-full'
            }`}
          />
        </div>

        <div className="mt-8 flex items-start gap-4">
          <div className="rounded-2xl bg-[#EBF3FE] p-4 text-[#0F2547]">
            <Icon className="h-9 w-9" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              {current.title}
            </h1>
            <p className="mt-3 text-lg leading-relaxed text-slate-700">
              {current.summary}
            </p>
          </div>
        </div>

        <div className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-base text-slate-800">
          <strong>Helpful tip:</strong> {current.tip}
        </div>

        {stepIndex === 3 && credentials.length === 0 && (
          <div className="mt-5">
            <button
              type="button"
              onClick={() => void finishAndGo('/vault/new')}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border-2 border-[#0F2547] bg-white px-5 py-2.5 text-base font-bold text-[#0F2547] hover:bg-[#EBF3FE]"
            >
              <PlusCircle className="h-5 w-5" aria-hidden="true" />
              <span>Add My First Password Now</span>
            </button>
          </div>
        )}

        {stepIndex === 6 && (
          <div className="mt-5">
            <button
              type="button"
              onClick={() => void finishAndGo('/settings/backup')}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border-2 border-[#0F2547] bg-white px-5 py-2.5 text-base font-bold text-[#0F2547] hover:bg-[#EBF3FE]"
            >
              <Download className="h-5 w-5" aria-hidden="true" />
              <span>Open Backup & Restore</span>
            </button>
          </div>
        )}

        <div className="mt-8 flex flex-col-reverse gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:justify-between">
          <button
            type="button"
            disabled={stepIndex === 0}
            onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
            className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-3 text-base font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
            <span>Previous</span>
          </button>

          {isLast ? (
            <button
              type="button"
              onClick={() => void finishAndGo('/dashboard')}
              className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-xl bg-emerald-700 px-7 py-3 text-base font-bold text-white hover:bg-emerald-800"
            >
              <span>Go to My Dashboard</span>
              <ArrowRight className="h-5 w-5" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() =>
                setStepIndex((i) => Math.min(ONBOARDING_STEPS.length - 1, i + 1))
              }
              className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-xl bg-[#0F2547] px-7 py-3 text-base font-bold text-white hover:bg-[#173564]"
            >
              <span>Next Step</span>
              <ArrowRight className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
