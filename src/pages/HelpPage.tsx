import { BookOpen, PlayCircle, Volume2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAccessibility } from '../context/AccessibilityContext';
import { useAuth } from '../context/AuthContext';
import { isSpeechSynthesisSupported } from '../lib/voice';

const HELP_TOPICS = [
  {
    id: 'save',
    title: 'How to save a password',
    steps: [
      'Open your Home screen and tap the large “Add Password” button.',
      'Type the website or app name (such as Gmail or your bank).',
      'Enter your username or email, then enter the password you use on that site.',
      'Pick a simple folder like Banking or Shopping, then tap “Save Password”.',
    ],
  },
  {
    id: 'find',
    title: 'How to find a password',
    steps: [
      'Use the Search bar on your Home screen or tap “Search” in the top menu.',
      'Type part of the website name, or tap “Voice Search” and say the name aloud.',
      'You can also tap “Categories” to browse folders like Banking, Email, or Shopping.',
    ],
  },
  {
    id: 'copy',
    title: 'How to copy a password',
    steps: [
      'Open the website entry you need.',
      'Tap “Copy Username” and paste it into the website sign-in box.',
      'Return to VAULT, tap “Copy Password”, and paste it into the password box.',
      'For your safety, VAULT automatically clears your clipboard after a short pause.',
    ],
  },
  {
    id: 'sync',
    title: 'How cloud synchronization works',
    steps: [
      'Whenever you save or edit a password, VAULT locks it on your device first using your Master Password key.',
      'Only the locked (unreadable) version is sent to the cloud.',
      'When you sign in on another phone or computer and enter your Master Password, VAULT downloads and unlocks your passwords there too.',
    ],
  },
  {
    id: 'offline',
    title: 'How to use VAULT offline',
    steps: [
      'Once you have set up and unlocked VAULT on a device, a locked copy stays saved on that device.',
      'Even on an airplane or without Wi-Fi, you can sign into your local vault with your Master Password, search, view, add, or edit passwords.',
      'Any changes you make offline wait safely on your device and sync automatically when internet returns.',
    ],
  },
  {
    id: 'restore',
    title: 'How to restore a backup',
    steps: [
      'Open Menu → Backup & Restore.',
      'Choose your saved “.vault.json” backup file from your computer or USB drive.',
      'Enter the Master Password that was used when that backup was created.',
      'VAULT checks that the file has not been damaged and safely adds your passwords back.',
    ],
  },
  {
    id: 'lost-phone',
    title: 'What happens if a phone is lost',
    steps: [
      'Your passwords stay locked by your Master Password — nobody can read them without it.',
      'Sign into VAULT from another computer or phone, open Connected Devices, and remove the lost phone.',
      'Change your VAULT Account Password (and Master Password if needed) for extra peace of mind.',
    ],
  },
  {
    id: 'forgot-master',
    title: 'What happens if the Master Password is forgotten',
    steps: [
      'Because VAULT never sends or stores your Master Password anywhere, nobody—not even VAULT support—can reset or recover it for you.',
      'If you lose both your Master Password and any encrypted backup, your saved passwords cannot be unlocked.',
      'Always keep a written copy of your Master Password in a safe place at home and save regular encrypted backups.',
    ],
  },
];

export function HelpPage() {
  const { user } = useAuth();
  const { speakGuidance } = useAccessibility();
  const ttsSupported = isSpeechSynthesisSupported();

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <div className="rounded-2xl bg-[#EBF3FE] p-3 text-[#0F2547]">
              <BookOpen className="h-7 w-7" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
                Help & Simple Guides
              </h1>
              <p className="text-base text-slate-600">
                Plain-language answers for everyday tasks in VAULT.
              </p>
            </div>
          </div>

          {user && (
            <Link
              to="/onboarding"
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-[#0F2547] bg-white px-5 py-2.5 text-sm font-bold text-[#0F2547] hover:bg-[#EBF3FE]"
            >
              <PlayCircle className="h-5 w-5" aria-hidden="true" />
              <span>Replay Welcome Tour</span>
            </Link>
          )}
        </div>
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        {HELP_TOPICS.map((topic) => (
          <section
            key={topic.id}
            className="flex flex-col justify-between rounded-3xl border border-slate-200 bg-white p-6 shadow-xs"
          >
            <div>
              <h2 className="text-xl font-bold text-[#0F2547]">
                {topic.title}
              </h2>
              <ol className="mt-4 list-decimal space-y-2.5 pl-5 text-base leading-relaxed text-slate-700">
                {topic.steps.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ol>
            </div>

            {ttsSupported && (
              <div className="mt-5 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() =>
                    speakGuidance(`${topic.title}. ${topic.steps.join(' ')}`)
                  }
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm font-semibold text-slate-800 hover:bg-slate-100"
                >
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                  <span>Read This Guide Aloud</span>
                </button>
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
