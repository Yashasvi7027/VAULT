-- VAULT Password Manager - Initial PostgreSQL Schema & Row Level Security
-- Run this migration in your Supabase SQL Editor or via Supabase CLI.

-- Enable pgcrypto for gen_random_uuid() if not already enabled
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. PROFILES TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "profiles_select_own"
  ON public.profiles FOR SELECT
  USING (auth.uid() = id);

CREATE POLICY "profiles_insert_own"
  ON public.profiles FOR INSERT
  WITH CHECK (auth.uid() = id);

CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

CREATE POLICY "profiles_delete_own"
  ON public.profiles FOR DELETE
  USING (auth.uid() = id);

-- Automatically create profile on new Supabase Auth user registration
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email)
  VALUES (NEW.id, COALESCE(NEW.email, ''))
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ============================================================================
-- 2. VAULT METADATA TABLE (Wrapped Vault Key & KDF Parameters Only)
-- ============================================================================
-- Note: Plaintext master passwords and unwrapped vault keys are NEVER stored here.
CREATE TABLE IF NOT EXISTS public.vault_metadata (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  wrapped_vault_key TEXT NOT NULL,
  key_wrap_nonce TEXT NOT NULL,
  key_derivation_salt TEXT NOT NULL,
  key_derivation_parameters JSONB NOT NULL,
  encryption_version INTEGER NOT NULL DEFAULT 1 CHECK (encryption_version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vault_metadata_user_id
  ON public.vault_metadata(user_id);

ALTER TABLE public.vault_metadata ENABLE ROW LEVEL SECURITY;

CREATE POLICY "vault_metadata_select_own"
  ON public.vault_metadata FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "vault_metadata_insert_own"
  ON public.vault_metadata FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "vault_metadata_update_own"
  ON public.vault_metadata FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "vault_metadata_delete_own"
  ON public.vault_metadata FOR DELETE
  USING (auth.uid() = user_id);

-- ============================================================================
-- 3. VAULT ENTRIES TABLE (End-to-End Encrypted Credential Blobs + Tombstones)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.vault_entries (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  encrypted_payload TEXT NOT NULL,
  encryption_nonce TEXT NOT NULL,
  record_version INTEGER NOT NULL DEFAULT 1 CHECK (record_version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_vault_entries_user_updated
  ON public.vault_entries(user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_vault_entries_user_active
  ON public.vault_entries(user_id, deleted_at)
  WHERE deleted_at IS NULL;

ALTER TABLE public.vault_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "vault_entries_select_own"
  ON public.vault_entries FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "vault_entries_insert_own"
  ON public.vault_entries FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "vault_entries_update_own"
  ON public.vault_entries FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "vault_entries_delete_own"
  ON public.vault_entries FOR DELETE
  USING (auth.uid() = user_id);

-- ============================================================================
-- 4. DEVICE SYNC METADATA TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.device_sync_metadata (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_identifier TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT 'Web Browser',
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_known_version INTEGER NOT NULL DEFAULT 0,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_device_sync_user_device UNIQUE (user_id, device_identifier)
);

CREATE INDEX IF NOT EXISTS idx_device_sync_user_id
  ON public.device_sync_metadata(user_id);

ALTER TABLE public.device_sync_metadata ENABLE ROW LEVEL SECURITY;

CREATE POLICY "device_sync_select_own"
  ON public.device_sync_metadata FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "device_sync_insert_own"
  ON public.device_sync_metadata FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "device_sync_update_own"
  ON public.device_sync_metadata FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "device_sync_delete_own"
  ON public.device_sync_metadata FOR DELETE
  USING (auth.uid() = user_id);

-- ============================================================================
-- 5. ATOMIC OPTIMISTIC-CONCURRENCY UPSERT FUNCTION (Prevents Silent Overwrites)
-- ============================================================================
-- Uses SECURITY INVOKER so all RLS policies on vault_entries are enforced.
CREATE OR REPLACE FUNCTION public.sync_upsert_vault_entry(
  p_id UUID,
  p_encrypted_payload TEXT,
  p_encryption_nonce TEXT,
  p_expected_base_version INTEGER,
  p_new_version INTEGER,
  p_deleted_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_existing public.vault_entries%ROWTYPE;
  v_saved public.vault_entries%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_existing
  FROM public.vault_entries
  WHERE id = p_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.vault_entries (
      id, user_id, encrypted_payload, encryption_nonce, record_version, deleted_at, updated_at
    )
    VALUES (
      p_id, v_user_id, p_encrypted_payload, p_encryption_nonce, GREATEST(p_new_version, 1), p_deleted_at, NOW()
    )
    RETURNING * INTO v_saved;

    RETURN jsonb_build_object(
      'status', 'synced',
      'entry', to_jsonb(v_saved)
    );
  END IF;

  -- Reject stale updates if cloud record_version advanced past client's base version
  IF v_existing.record_version > p_expected_base_version THEN
    RETURN jsonb_build_object(
      'status', 'conflict',
      'entry', to_jsonb(v_existing)
    );
  END IF;

  UPDATE public.vault_entries
  SET encrypted_payload = p_encrypted_payload,
      encryption_nonce = p_encryption_nonce,
      record_version = GREATEST(v_existing.record_version + 1, p_new_version),
      deleted_at = p_deleted_at,
      updated_at = NOW()
  WHERE id = p_id AND user_id = v_user_id
  RETURNING * INTO v_saved;

  RETURN jsonb_build_object(
    'status', 'synced',
    'entry', to_jsonb(v_saved)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sync_upsert_vault_entry(UUID, TEXT, TEXT, INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sync_upsert_vault_entry(UUID, TEXT, TEXT, INTEGER, INTEGER, TIMESTAMPTZ) TO authenticated;
