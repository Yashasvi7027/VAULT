import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  toFriendlyAuthError,
} from '../lib/supabase';
import { AuthReactContext, type AuthUserSummary } from './vaultHooks';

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

function isSameUserSummary(
  a: AuthUserSummary | null,
  b: AuthUserSummary | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.email === b.email &&
    a.emailConfirmedAt === b.emailConfirmedAt
  );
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

function buildAppRedirectUrl(path: string): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const cleanPath = path.replace(/^\/+/, '');
  return `${window.location.origin}${normalizedBase}${cleanPath}`;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<AuthUserSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<
    string | null
  >(null);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<
    string | null
  >(null);
  const manualLogoutRef = useRef(false);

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
    let cancelled = false;

    async function initSession() {
      if (!supabase) {
        if (!cancelled) setLoading(false);
        return;
      }

      try {
        const { data, error } = await supabase.auth.getSession();
        if (cancelled) return;
        if (error) {
          if (!navigator.onLine) {
            const cached = readCachedOfflineIdentity();
            if (cached) {
              setUser(cached);
              setIsOfflineSession(true);
              return;
            }
          }
          setSession(null);
          setUser(null);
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
        if (!cancelled) setLoading(false);
      }
    }

    void initSession();

    if (!supabase) {
      return () => {
        cancelled = true;
      };
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'SIGNED_OUT') {
        setSession(null);
        setUser(null);
        setIsOfflineSession(false);
        setIsPasswordRecovery(false);
        saveCachedOfflineIdentity(null);
        if (!manualLogoutRef.current) {
          setSessionExpiredNotice(
            'Your cloud sign-in session expired. Please sign in again to continue syncing.'
          );
        }
        manualLogoutRef.current = false;
        return;
      }

      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      }

      if (event === 'TOKEN_REFRESHED') {
        if (nextSession) {
          const mapped = mapUser(nextSession.user);
          setSession(nextSession);
          setUser((prev) => (isSameUserSummary(prev, mapped) ? prev : mapped));
          setIsOfflineSession(false);
          setSessionExpiredNotice(null);
          saveCachedOfflineIdentity(mapped);
        } else {
          setSession(null);
          setUser(null);
          setSessionExpiredNotice(
            'Your cloud sign-in session expired. Please sign in again to continue syncing.'
          );
        }
        return;
      }

      if (nextSession) {
        const mapped = mapUser(nextSession.user);
        setSession(nextSession);
        setUser((prev) => (isSameUserSummary(prev, mapped) ? prev : mapped));
        setIsOfflineSession(false);
        setSessionExpiredNotice(null);
        saveCachedOfflineIdentity(mapped);
      }
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [supabase]);

  const register = useCallback(
    async (email: string, accountPassword: string) => {
      if (!supabase) {
        return {
          needsEmailVerification: false,
          error:
            'Cloud account service is not configured yet. Please set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your environment.',
        };
      }

      const redirectTo = buildAppRedirectUrl('verify-email');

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
          emailRedirectTo: buildAppRedirectUrl('verify-email'),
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
          redirectTo: buildAppRedirectUrl('settings/account'),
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

  const logout = useCallback(
    async (notice?: string) => {
      manualLogoutRef.current = true;
      saveCachedOfflineIdentity(null);
      setSession(null);
      setUser(null);
      setIsOfflineSession(false);
      setIsPasswordRecovery(false);
      setPendingVerificationEmail(null);
      setSessionExpiredNotice(notice ?? null);
      if (supabase) {
        try {
          await supabase.auth.signOut({ scope: 'local' });
        } catch {
          // Always finish local sign-out even when offline
        }
      }
      manualLogoutRef.current = false;
    },
    [supabase]
  );

  const clearSessionExpiredNotice = useCallback(() => {
    setSessionExpiredNotice(null);
  }, []);

  const clearPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(false);
  }, []);

  const value = useMemo(
    () => ({
      user,
      session,
      loading,
      isOfflineSession,
      sessionExpiredNotice,
      clearSessionExpiredNotice,
      isPasswordRecovery,
      clearPasswordRecovery,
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
      isPasswordRecovery,
      clearPasswordRecovery,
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

  return (
    <AuthReactContext.Provider value={value}>
      {children}
    </AuthReactContext.Provider>
  );
}
