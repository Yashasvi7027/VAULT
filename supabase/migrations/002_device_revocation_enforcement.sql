-- VAULT Password Manager - Server-Side Device Revocation Enforcement
-- Run this migration AFTER 001_initial_schema.sql in Supabase SQL Editor or CLI.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. PRIVATE DEVICE AUTH CREDENTIALS (Never directly readable via PostgREST)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.device_auth_credentials (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_identifier TEXT NOT NULL,
  device_token_hash TEXT NOT NULL,
  auth_session_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, device_identifier)
);

ALTER TABLE public.device_auth_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.device_auth_credentials FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 2. LOCK DOWN DIRECT TABLE MUTATIONS & PREVENT SELF-UNREVOCATION
-- ============================================================================
-- Clients may still SELECT non-secret device metadata rows for their own user_id
-- (to list devices in ConnectedDevicesPage and detect revoked_at), but cannot
-- directly insert, update, un-revoke, or delete device rows via PostgREST.
DROP POLICY IF EXISTS "device_sync_insert_own" ON public.device_sync_metadata;
DROP POLICY IF EXISTS "device_sync_update_own" ON public.device_sync_metadata;
DROP POLICY IF EXISTS "device_sync_delete_own" ON public.device_sync_metadata;

REVOKE INSERT, UPDATE, DELETE ON TABLE public.device_sync_metadata FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.device_sync_metadata TO authenticated;

CREATE OR REPLACE FUNCTION public.prevent_device_unrevoke()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS NULL OR NEW.revoked_at <> OLD.revoked_at) THEN
      RAISE EXCEPTION 'DEVICE_REVOKED: A revoked device record cannot be reactivated.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'DEVICE_REVOKED: Revoked device audit records cannot be deleted.'
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_device_unrevoke ON public.device_sync_metadata;
CREATE TRIGGER trg_prevent_device_unrevoke
  BEFORE UPDATE OR DELETE ON public.device_sync_metadata
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_device_unrevoke();

-- Lock down direct PostgREST access to vault_entries and vault_metadata so
-- revoked devices cannot bypass server-side device checks via raw .from(...) queries.
-- RLS remains enabled on both tables as defense-in-depth, and all access flows
-- through the verified SECURITY DEFINER RPC functions below.
REVOKE ALL ON TABLE public.vault_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.vault_metadata FROM PUBLIC, anon, authenticated;

-- Drop legacy 6-argument RPC overload that did not verify device revocation
DROP FUNCTION IF EXISTS public.sync_upsert_vault_entry(UUID, TEXT, TEXT, INTEGER, INTEGER, TIMESTAMPTZ);

-- ============================================================================
-- 3. INTERNAL SERVER-SIDE DEVICE AUTHORIZATION HELPER
-- ============================================================================
CREATE OR REPLACE FUNCTION public.assert_active_vault_device(
  p_user_id UUID,
  p_device_identifier TEXT,
  p_device_token TEXT,
  p_device_name TEXT DEFAULT 'Web Browser',
  p_allow_register BOOLEAN DEFAULT FALSE
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_raw_session_id TEXT;
  v_session_id UUID;
  v_token_hash TEXT;
  v_device public.device_sync_metadata%ROWTYPE;
  v_cred public.device_auth_credentials%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  -- Always require a valid, non-empty UUID session_id from the authenticated JWT.
  -- p_allow_register => TRUE cannot bypass this requirement.
  v_raw_session_id := NULLIF(trim(COALESCE(auth.jwt() ->> 'session_id', '')), '');
  IF v_raw_session_id IS NULL
     OR v_raw_session_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'SESSION_AUTH_REQUIRED: Valid authenticated session ID is required.'
      USING ERRCODE = '42501';
  END IF;
  v_session_id := v_raw_session_id::UUID;

  IF p_device_identifier IS NULL OR length(trim(p_device_identifier)) < 8 THEN
    RAISE EXCEPTION 'DEVICE_AUTH_REQUIRED: Valid device identifier is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_device_token IS NULL OR length(p_device_token) < 32 THEN
    RAISE EXCEPTION 'DEVICE_AUTH_REQUIRED: Valid device authorization token is required.'
      USING ERRCODE = '42501';
  END IF;

  -- Block any JWT whose auth session was previously tied to a revoked device,
  -- preventing a revoked device from registering a spoofed new device_identifier
  -- using its old JWT before token expiration.
  IF EXISTS (
    SELECT 1
    FROM public.device_sync_metadata d
    JOIN public.device_auth_credentials c
      ON c.user_id = d.user_id
     AND c.device_identifier = d.device_identifier
    WHERE d.user_id = p_user_id
      AND d.revoked_at IS NOT NULL
      AND c.auth_session_id = v_session_id
  ) THEN
    RAISE EXCEPTION 'DEVICE_REVOKED: This device session was removed from your trusted devices list.'
      USING ERRCODE = '42501';
  END IF;

  v_token_hash := encode(digest(convert_to(p_device_token, 'UTF8'), 'sha256'), 'hex');

  -- Serialize simultaneous device checks/registrations per (user_id, device_identifier)
  -- so concurrent first-time requests cannot race or overwrite existing credentials.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_user_id::TEXT || ':' || p_device_identifier, 0)
  );

  SELECT * INTO v_device
  FROM public.device_sync_metadata
  WHERE user_id = p_user_id
    AND device_identifier = p_device_identifier
  FOR UPDATE;

  IF NOT FOUND THEN
    IF NOT p_allow_register THEN
      RAISE EXCEPTION 'DEVICE_NOT_REGISTERED: Device must be registered before accessing cloud vault.'
        USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.device_sync_metadata (
      user_id, device_identifier, device_name, last_synced_at, last_known_version
    )
    VALUES (
      p_user_id,
      p_device_identifier,
      COALESCE(NULLIF(trim(p_device_name), ''), 'Web Browser'),
      NOW(),
      0
    );

    INSERT INTO public.device_auth_credentials (
      user_id, device_identifier, device_token_hash, auth_session_id
    )
    VALUES (
      p_user_id, p_device_identifier, v_token_hash, v_session_id
    );

    RETURN;
  END IF;

  IF v_device.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'DEVICE_REVOKED: This device was removed from your trusted devices list.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_cred
  FROM public.device_auth_credentials
  WHERE user_id = p_user_id
    AND device_identifier = p_device_identifier
  FOR UPDATE;

  -- Never silently bind new credentials to an existing uncredentialed device row (no TOFU fallback).
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DEVICE_AUTH_MISSING: Device credentials are missing; please re-authorize this device by signing in again.'
      USING ERRCODE = '42501';
  END IF;

  IF v_cred.device_token_hash <> v_token_hash THEN
    RAISE EXCEPTION 'DEVICE_AUTH_INVALID: Device authorization token does not match.'
      USING ERRCODE = '42501';
  END IF;

  IF v_cred.auth_session_id IS DISTINCT FROM v_session_id THEN
    UPDATE public.device_auth_credentials
    SET auth_session_id = v_session_id,
        updated_at = NOW()
    WHERE user_id = p_user_id
      AND device_identifier = p_device_identifier;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_active_vault_device(UUID, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 4. DEVICE-VERIFIED SYNC & REVOCATION RPC FUNCTIONS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sync_upsert_device(
  p_device_identifier TEXT,
  p_device_name TEXT,
  p_last_known_version INTEGER,
  p_device_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_saved public.device_sync_metadata%ROWTYPE;
BEGIN
  PERFORM public.assert_active_vault_device(
    v_user_id,
    p_device_identifier,
    p_device_token,
    p_device_name,
    TRUE
  );

  UPDATE public.device_sync_metadata
  SET device_name = COALESCE(NULLIF(trim(p_device_name), ''), device_name),
      last_synced_at = NOW(),
      last_known_version = GREATEST(last_known_version, COALESCE(p_last_known_version, 0))
  WHERE user_id = v_user_id
    AND device_identifier = p_device_identifier
    AND revoked_at IS NULL
  RETURNING * INTO v_saved;

  RETURN to_jsonb(v_saved);
END;
$$;

REVOKE ALL ON FUNCTION public.sync_upsert_device(TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_upsert_device(TEXT, TEXT, INTEGER, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.sync_fetch_vault_metadata(
  p_device_identifier TEXT,
  p_device_token TEXT,
  p_device_name TEXT DEFAULT 'Web Browser'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_meta public.vault_metadata%ROWTYPE;
BEGIN
  PERFORM public.assert_active_vault_device(
    v_user_id,
    p_device_identifier,
    p_device_token,
    p_device_name,
    TRUE
  );

  SELECT * INTO v_meta
  FROM public.vault_metadata
  WHERE user_id = v_user_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN to_jsonb(v_meta);
END;
$$;

REVOKE ALL ON FUNCTION public.sync_fetch_vault_metadata(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_fetch_vault_metadata(TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.sync_upsert_vault_metadata(
  p_wrapped_vault_key TEXT,
  p_key_wrap_nonce TEXT,
  p_key_derivation_salt TEXT,
  p_key_derivation_parameters JSONB,
  p_encryption_version INTEGER,
  p_updated_at TIMESTAMPTZ,
  p_device_identifier TEXT,
  p_device_token TEXT,
  p_device_name TEXT DEFAULT 'Web Browser'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_saved public.vault_metadata%ROWTYPE;
BEGIN
  PERFORM public.assert_active_vault_device(
    v_user_id,
    p_device_identifier,
    p_device_token,
    p_device_name,
    TRUE
  );

  INSERT INTO public.vault_metadata (
    user_id,
    wrapped_vault_key,
    key_wrap_nonce,
    key_derivation_salt,
    key_derivation_parameters,
    encryption_version,
    updated_at
  )
  VALUES (
    v_user_id,
    p_wrapped_vault_key,
    p_key_wrap_nonce,
    p_key_derivation_salt,
    p_key_derivation_parameters,
    GREATEST(COALESCE(p_encryption_version, 1), 1),
    COALESCE(p_updated_at, NOW())
  )
  ON CONFLICT (user_id) DO UPDATE
    SET wrapped_vault_key = EXCLUDED.wrapped_vault_key,
        key_wrap_nonce = EXCLUDED.key_wrap_nonce,
        key_derivation_salt = EXCLUDED.key_derivation_salt,
        key_derivation_parameters = EXCLUDED.key_derivation_parameters,
        encryption_version = EXCLUDED.encryption_version,
        updated_at = EXCLUDED.updated_at
  RETURNING * INTO v_saved;

  RETURN to_jsonb(v_saved);
END;
$$;

REVOKE ALL ON FUNCTION public.sync_upsert_vault_metadata(TEXT, TEXT, TEXT, JSONB, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_upsert_vault_metadata(TEXT, TEXT, TEXT, JSONB, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.sync_fetch_vault_entries(
  p_device_identifier TEXT,
  p_device_token TEXT,
  p_device_name TEXT DEFAULT 'Web Browser'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_entries JSONB;
BEGIN
  PERFORM public.assert_active_vault_device(
    v_user_id,
    p_device_identifier,
    p_device_token,
    p_device_name,
    FALSE
  );

  SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.updated_at DESC), '[]'::jsonb)
  INTO v_entries
  FROM public.vault_entries e
  WHERE e.user_id = v_user_id;

  RETURN v_entries;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_fetch_vault_entries(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_fetch_vault_entries(TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.sync_upsert_vault_entry(
  p_id UUID,
  p_encrypted_payload TEXT,
  p_encryption_nonce TEXT,
  p_expected_base_version INTEGER,
  p_new_version INTEGER,
  p_deleted_at TIMESTAMPTZ,
  p_device_identifier TEXT,
  p_device_token TEXT,
  p_device_name TEXT DEFAULT 'Web Browser'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_existing public.vault_entries%ROWTYPE;
  v_saved public.vault_entries%ROWTYPE;
BEGIN
  PERFORM public.assert_active_vault_device(
    v_user_id,
    p_device_identifier,
    p_device_token,
    p_device_name,
    FALSE
  );

  SELECT * INTO v_existing
  FROM public.vault_entries
  WHERE id = p_id
    AND user_id = v_user_id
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
  WHERE id = p_id
    AND user_id = v_user_id
  RETURNING * INTO v_saved;

  RETURN jsonb_build_object(
    'status', 'synced',
    'entry', to_jsonb(v_saved)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sync_upsert_vault_entry(UUID, TEXT, TEXT, INTEGER, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_upsert_vault_entry(UUID, TEXT, TEXT, INTEGER, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_vault_device(
  p_device_id UUID,
  p_caller_device_identifier TEXT,
  p_caller_device_token TEXT,
  p_caller_device_name TEXT DEFAULT 'Web Browser'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id UUID := auth.uid();
BEGIN
  PERFORM public.assert_active_vault_device(
    v_user_id,
    p_caller_device_identifier,
    p_caller_device_token,
    p_caller_device_name,
    TRUE
  );

  UPDATE public.device_sync_metadata
  SET revoked_at = COALESCE(revoked_at, NOW())
  WHERE id = p_device_id
    AND user_id = v_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_vault_device(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_vault_device(UUID, TEXT, TEXT, TEXT) TO authenticated;
