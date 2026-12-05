import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { speakMessage, stopSpeaking } from '../lib/voice';

interface ToastNotification {
  id: string;
  message: string;
  tone: 'success' | 'info' | 'error';
}

interface AccessibilityContextValue {
  largeText: boolean;
  setLargeText: (enabled: boolean) => void;
  voiceGuidance: boolean;
  setVoiceGuidance: (enabled: boolean) => void;
  announcement: string;
  toasts: ToastNotification[];
  announce: (
    message: string,
    options?: {
      tone?: 'success' | 'info' | 'error';
      speak?: boolean;
      showToast?: boolean;
    }
  ) => void;
  dismissToast: (id: string) => void;
  speakGuidance: (text: string) => void;
  stopVoice: () => void;
}

const AccessibilityContext = createContext<AccessibilityContextValue | null>(
  null
);

const LARGE_TEXT_KEY = 'vault_ui_large_text';
const VOICE_GUIDANCE_KEY = 'vault_ui_voice_guidance';

export function AccessibilityProvider({ children }: { children: ReactNode }) {
  const [largeText, setLargeTextState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LARGE_TEXT_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [voiceGuidance, setVoiceGuidanceState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(VOICE_GUIDANCE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [announcement, setAnnouncement] = useState('');
  const [toasts, setToasts] = useState<ToastNotification[]>([]);

  useEffect(() => {
    const root = document.documentElement;
    if (largeText) {
      root.classList.add('vault-large-text');
    } else {
      root.classList.remove('vault-large-text');
    }
    try {
      localStorage.setItem(LARGE_TEXT_KEY, String(largeText));
    } catch {
      // Ignore storage errors
    }
  }, [largeText]);

  const setLargeText = useCallback((enabled: boolean) => {
    setLargeTextState(enabled);
  }, []);

  const setVoiceGuidance = useCallback((enabled: boolean) => {
    setVoiceGuidanceState(enabled);
    try {
      localStorage.setItem(VOICE_GUIDANCE_KEY, String(enabled));
    } catch {
      // Ignore
    }
    if (!enabled) {
      stopSpeaking();
    } else {
      speakMessage('Voice guidance is now turned on.');
    }
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const announce = useCallback(
    (
      message: string,
      options?: {
        tone?: 'success' | 'info' | 'error';
        speak?: boolean;
        showToast?: boolean;
      }
    ) => {
      setAnnouncement(message);
      const tone = options?.tone ?? 'info';
      const showToast = options?.showToast ?? true;
      const shouldSpeak = options?.speak ?? voiceGuidance;

      if (showToast) {
        const id = crypto.randomUUID();
        setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
        window.setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, 5000);
      }

      if (shouldSpeak) {
        speakMessage(message);
      }
    },
    [voiceGuidance]
  );

  const speakGuidance = useCallback((text: string) => {
    speakMessage(text);
  }, []);

  const stopVoice = useCallback(() => {
    stopSpeaking();
  }, []);

  const value = useMemo(
    () => ({
      largeText,
      setLargeText,
      voiceGuidance,
      setVoiceGuidance,
      announcement,
      toasts,
      announce,
      dismissToast,
      speakGuidance,
      stopVoice,
    }),
    [
      largeText,
      setLargeText,
      voiceGuidance,
      setVoiceGuidance,
      announcement,
      toasts,
      announce,
      dismissToast,
      speakGuidance,
      stopVoice,
    ]
  );

  return (
    <AccessibilityContext.Provider value={value}>
      {children}
      {/* Screen-reader live region for polite announcements */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </AccessibilityContext.Provider>
  );
}

export function useAccessibility(): AccessibilityContextValue {
  const ctx = useContext(AccessibilityContext);
  if (!ctx) {
    throw new Error(
      'useAccessibility must be used inside AccessibilityProvider'
    );
  }
  return ctx;
}
