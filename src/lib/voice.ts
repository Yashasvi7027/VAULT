interface SpeechRecognitionResultEventLike {
  results: {
    [index: number]: {
      [index: number]: {
        transcript: string;
      };
    };
  };
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as Record<string, unknown>;
  const ctor =
    (win.SpeechRecognition as SpeechRecognitionConstructor | undefined) ??
    (win.webkitSpeechRecognition as SpeechRecognitionConstructor | undefined);
  return ctor ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

/**
 * Speaks safe guidance or confirmation messages aloud.
 * Never pass passwords to this function without explicit user action + re-authentication.
 */
export function speakMessage(text: string, rate = 0.95): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = rate;
    utterance.pitch = 1;
    utterance.lang = 'en-US';
    window.speechSynthesis.speak(utterance);
  } catch {
    // Gracefully ignore speech synthesis failures on restricted browsers
  }
}

export function stopSpeaking(): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore
  }
}

export function listenOnceForSpeech(options: {
  onResult: (transcript: string) => void;
  onError: (friendlyMessage: string) => void;
  onEnd?: () => void;
}): () => void {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    options.onError(
      'Voice search is not supported in this browser. You can still type in the search box anytime.'
    );
    options.onEnd?.();
    return () => {};
  }

  const recognition = new Ctor();
  recognition.lang = 'en-US';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript?.trim() ?? '';
    if (transcript) {
      options.onResult(transcript);
    } else {
      options.onError('We did not catch any words. Please try speaking again.');
    }
  };

  recognition.onerror = (event) => {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      options.onError(
        'Microphone permission was denied. Please allow microphone access or type in the search box.'
      );
    } else if (event.error === 'no-speech') {
      options.onError('No speech was heard. Please tap Voice Search and speak clearly.');
    } else {
      options.onError(
        'Voice search could not listen right now. Please type in the search box instead.'
      );
    }
  };

  recognition.onend = () => {
    options.onEnd?.();
  };

  try {
    recognition.start();
  } catch {
    options.onError('Could not start voice search right now.');
    options.onEnd?.();
  }

  return () => {
    try {
      recognition.stop();
    } catch {
      // Ignore
    }
  };
}
