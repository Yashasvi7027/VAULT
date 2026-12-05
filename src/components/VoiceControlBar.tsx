import { useRef, useState } from 'react';
import { Mic, MicOff, Volume2, VolumeX } from 'lucide-react';
import {
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  listenOnceForSpeech,
} from '../lib/voice';
import { useAccessibility } from '../context/AccessibilityContext';

interface VoiceControlBarProps {
  onVoiceSearch: (query: string) => void;
  guidanceText?: string;
}

export function VoiceControlBar({
  onVoiceSearch,
  guidanceText,
}: VoiceControlBarProps) {
  const { announce, speakGuidance, stopVoice } = useAccessibility();
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const stopListeningRef = useRef<(() => void) | null>(null);

  const micSupported = isSpeechRecognitionSupported();
  const ttsSupported = isSpeechSynthesisSupported();

  function toggleVoiceSearch() {
    if (listening) {
      stopListeningRef.current?.();
      setListening(false);
      return;
    }

    setListening(true);
    stopListeningRef.current = listenOnceForSpeech({
      onResult: (transcript) => {
        onVoiceSearch(transcript);
        announce(`Searching for ${transcript}`, { tone: 'info' });
      },
      onError: (friendlyMessage) => {
        announce(friendlyMessage, { tone: 'error', speak: false });
      },
      onEnd: () => {
        setListening(false);
      },
    });
  }

  function handleReadGuidance() {
    if (!guidanceText) return;
    if (speaking) {
      stopVoice();
      setSpeaking(false);
    } else {
      setSpeaking(true);
      speakGuidance(guidanceText);
      window.setTimeout(() => setSpeaking(false), 8000);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <button
        type="button"
        onClick={toggleVoiceSearch}
        aria-pressed={listening}
        className={`inline-flex min-h-[48px] items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${
          listening
            ? 'border-red-300 bg-red-50 text-red-800'
            : 'border-slate-300 bg-white text-[#0F2547] hover:bg-slate-50'
        }`}
        title={
          micSupported
            ? 'Speak the name of the website you want to find'
            : 'Voice search requires a browser with speech recognition'
        }
      >
        {listening ? (
          <>
            <MicOff className="h-5 w-5" aria-hidden="true" />
            <span>Listening... Tap to stop</span>
          </>
        ) : (
          <>
            <Mic className="h-5 w-5" aria-hidden="true" />
            <span>Voice Search</span>
          </>
        )}
      </button>

      {guidanceText && ttsSupported && (
        <button
          type="button"
          onClick={handleReadGuidance}
          className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-[#0F2547] transition hover:bg-slate-50"
        >
          {speaking ? (
            <>
              <VolumeX className="h-5 w-5" aria-hidden="true" />
              <span>Stop Reading</span>
            </>
          ) : (
            <>
              <Volume2 className="h-5 w-5" aria-hidden="true" />
              <span>Read Page Help Aloud</span>
            </>
          )}
        </button>
      )}
    </div>
  );
}
