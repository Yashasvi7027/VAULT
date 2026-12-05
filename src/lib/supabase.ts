import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as
  | string
  | undefined;

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    supabaseUrl.startsWith('http') &&
    !supabaseUrl.includes('your-project-ref')
);

let clientInstance: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured || !supabaseUrl || !supabaseAnonKey) {
    return null;
  }
  if (!clientInstance) {
    clientInstance = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return clientInstance;
}

/**
 * Converts technical Supabase or network errors into friendly, plain-language guidance
 * without leaking secrets, stack traces, or database internals.
 */
export function toFriendlyAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return 'That email or account password did not match our records. Please try again or use "Forgot password".';
  }
  if (lower.includes('email not confirmed')) {
    return 'Please verify your email address first by clicking the link we sent to your inbox.';
  }
  if (lower.includes('user already registered')) {
    return 'An account with this email address already exists. Try signing in instead.';
  }
  if (lower.includes('password should be at least')) {
    return 'Please choose an account password with at least 8 characters.';
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('load failed')
  ) {
    return 'Unable to reach the cloud server right now. Please check your internet connection.';
  }
  if (lower.includes('jwt expired') || lower.includes('session')) {
    return 'Your sign-in session expired for your protection. Please sign in again.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Too many attempts in a short time. Please wait a minute and try again.';
  }
  return 'Something went wrong while contacting your account service. Please try again.';
}
