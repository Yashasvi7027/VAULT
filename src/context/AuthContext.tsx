import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  toFriendlyAuthError,
} from '../lib/supabase';

export interface AuthUserSummary {
  id: string;
  email: string;
  emailConfirmedAt: string | null;
  createdAt: string;
}

interface AuthContextValue {
  user: AuthUserSummary | null;
  session: Session | null;
  loading: boolean;
  isOfflineSession: boolean;
  sessionExpiredNotice: string | null;
  clearSessionExpiredNotice: () => void;
  pendingVerificationEmail: string | null;
  isConfigured: boolean;
  register: (
    email: string,
    accountPassword: string
  ) => Promise<{ needsEmailVerification: boolean; error?: string }>;
  resendVerificationEmail: (
    email: string
  ) => Promise<{ ok: boolean; error?: string }>;
  login: (
    email: string,
    accountPassword: string
  ) => Promise<{ ok: boolean; needsVerification?: boolean; error?: string }>;
  sendPasswordReset: (
    email: string
  ) => Promise<{ ok: boolean; error?: string }>;
  updateAccountPassword: (
    newPassword: string
  ) => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const CACHED_OFFLINE_IDENTITY_KEY = 'vault_cached_identity';

function mapUser(user: User | null): AuthUserSummary | null {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email ?? '',
    emailConfirmedAt: user.email_confirmed_at ?? null,
    createdAt: user.created_at,
  };
}

function readCachedOfflineIdentity(): AuthUserSummary | null {
  try {
    const raw = localStorage.getItem(CACHED_OFFLINE_IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthUserSummary;
    if (parsed && typeof parsed.id === 'string' && typeof parsed.email === 'string') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function saveCachedOfflineIdentity(user: AuthUserSummary | null): void {
  try {
    if (user) {
      localStorage.setItem(CACHED_OFFLINE_IDENTITY_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(CACHED_OFFLINE_IDENTITY_KEY);
    }
  } catch {
    // Ignore storage issues
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<AuthUserSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<
    string | null
  >(null);
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<
    string | null
  >(null);

  const supabase = getSupabaseClient();

  const refreshSession = useCallback(async () => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) {
        if (!navigator.onLine) {
          const cached = readCachedOfflineIdentity();
          if (cached) {
            setUser(cached);
            setIsOfflineSession(true);
            setLoading(false);
            return;
          }
        }
        setSession(null);
        setUser(null);
        setLoading(false);
        return;
      }

      if (data.session) {
        const mapped = mapUser(data.session.user);
        setSession(data.session);
        setUser(mapped);
        setIsOfflineSession(false);
        saveCachedOfflineIdentity(mapped);
      } else if (!navigator.onLine) {
        const cached = readCachedOfflineIdentity();
        if (cached) {
          setUser(cached);
          setIsOfflineSession(true);
        }
      } else {
        setSession(null);
        setUser(null);
        setIsOfflineSession(false);
      }
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => {
    void refreshSession();

    if (!supabase) return;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'SIGNED_OUT') {
        setSession(null);
        setUser(null);
        setIsOfflineSession(false);
        saveCachedOfflineIdentity(null);
        return;
      }

      if (nextSession) {
        const mapped = mapUser(nextSession.user);
        setSession(nextSession);
        setUser(mapped);
        setIsOfflineSession(false);
        setSessionExpiredNotice(null);
        saveCachedOfflineIdentity(mapped);
      } else if (event === 'TOKEN_REFRESHED') {
        setSessionExpiredNotice(
          'Your cloud sign-in session expired. Please sign in again to continue syncing.'
        );
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [supabase, refreshSession]);

  const register = useCallback(
    async (email: string, accountPassword: string) => {
      if (!supabase) {
        return {
          needsEmailVerification: false,
          error:
            'Cloud account service is not configured yet. Please set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your environment.',
        };
      }

      const redirectTo =
        typeof window !== 'undefined'
          ? `${window.location.origin}/verify-email`
          : undefined;

      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password: accountPassword,
        options: {
          emailRedirectTo: redirectTo,
        },
      });

      if (error) {
        return {
          needsEmailVerification: false,
          error: toFriendlyAuthError(error),
        };
      }

      setPendingVerificationEmail(email.trim());

      // If email confirmation is disabled in Supabase, session is returned immediately
      if (data.session && data.user) {
        const mapped = mapUser(data.user);
        setSession(data.session);
        setUser(mapped);
        saveCachedOfflineIdentity(mapped);
        return { needsEmailVerification: false };
      }

      return { needsEmailVerification: true };
    },
    [supabase]
  );

  const resendVerificationEmail = useCallback(
    async (email: string) => {
      if (!supabase) {
        return {
          ok: false,
          error: 'Cloud account service is not configured.',
        };
      }
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim(),
        options: {
          emailRedirectTo:
            typeof window !== 'undefined'
              ? `${window.location.origin}/verify-email`
              : undefined,
        },
      });
      if (error) {
        return { ok: false, error: toFriendlyAuthError(error) };
      }
      return { ok: true };
    },
    [supabase]
  );

  const login = useCallback(
    async (email: string, accountPassword: string) => {
      if (!supabase) {
        return {
          ok: false,
          error:
            'Cloud account service is not configured yet. Please add your Supabase URL and public anon key.',
        };
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password: accountPassword,
      });

      if (error) {
        const msg = error.message.toLowerCase();
        if (msg.includes('email not confirmed')) {
          setPendingVerificationEmail(email.trim());
          return {
            ok: false,
            needsVerification: true,
            error: toFriendlyAuthError(error),
          };
        }
        return { ok: false, error: toFriendlyAuthError(error) };
      }

      const mapped = mapUser(data.user);
      setSession(data.session);
      setUser(mapped);
      setIsOfflineSession(false);
      setSessionExpiredNotice(null);
      saveCachedOfflineIdentity(mapped);
      return { ok: true };
    },
    [supabase]
  );

  const sendPasswordReset = useCallback(
    async (email: string) => {
      if (!supabase) {
        return {
          ok: false,
          error: 'Cloud account service is not configured.',
        };
      }
      const { error } = await supabase.auth.resetPasswordForEmail(
        email.trim(),
        {
          redirectTo:
            typeof window !== 'undefined'
              ? `${window.location.origin}/settings/account`
              : undefined,
        }
      );
      if (error) {
        return { ok: false, error: toFriendlyAuthError(error) };
      }
      return { ok: true };
    },
    [supabase]
  );

  const updateAccountPassword = useCallback(
    async (newPassword: string) => {
      if (!supabase) {
        return {
          ok: false,
          error: 'Cloud account service is not configured.',
        };
      }
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
      });
      if (error) {
        return { ok: false, error: toFriendlyAuthError(error) };
      }
      return { ok: true };
    },
    [supabase]
  );

  const logout = useCallback(async () => {
    saveCachedOfflineIdentity(null);
    setSession(null);
    setUser(null);
    setIsOfflineSession(false);
    setPendingVerificationEmail(null);
    if (supabase) {
      try {
        await supabase.auth.signOut();
      } catch {
        // Always finish local sign-out even when offline
      }
    }
  }, [supabase]);

  const clearSessionExpiredNotice = useCallback(() => {
    setSessionExpiredNotice(null);
  }, []);

  const value = useMemo(
    () => ({
      user,
      session,
      loading,
      isOfflineSession,
      sessionExpiredNotice,
      clearSessionExpiredNotice,
      pendingVerificationEmail,
      isConfigured: isSupabaseConfigured,
      register,
      resendVerificationEmail,
      login,
      sendPasswordReset,
      updateAccountPassword,
      logout,
      refreshSession,
    }),
    [
      user,
      session,
      loading,
      isOfflineSession,
      sessionExpiredNotice,
      clearSessionExpiredNotice,
      pendingVerificationEmail,
      register,
      resendVerificationEmail,
      login,
      sendPasswordReset,
      updateAccountPassword,
      logout,
      refreshSession,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
