-- VAULT Password Manager - Optimistic Concurrency Control for vault_metadata
-- Run this migration AFTER 001_initial_schema.sql and 002_device_revocation_enforcement.sql.
--
-- COMPATIBLE DEPLOYMENT ORDER:
--   1. Apply 003_vault_metadata_optimistic_concurrency.sql in Supabase first.
--   2. Deploy the updated frontend that passes p_expected_base_version and reads { status, metadata }.
--
-- SAFE ROLLBACK SEQUENCE:
--   1. Restore the previous frontend release FIRST (which calls the 9-arg RPC).
--   2. Only after active traffic is off the new frontend, run the 9-arg
--      sync_upsert_vault_metadata definition from 002_device_revocation_enforcement.sql
--      and drop the 10-arg overload below. (metadata_version column may remain or be dropped.)

ALTER TABLE public.vault_metadata
  ADD COLUMN IF NOT EXISTS metadata_version INTEGER NOT NULL DEFAULT 1
  CHECK (metadata_version >= 1);

-- Drop legacy 9-argument overload so clients cannot bypass expected_base_version validation
DROP FUNCTION IF EXISTS public.sync_upsert_vault_metadata(
  TEXT, TEXT, TEXT, JSONB, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT
);

CREATE OR REPLACE FUNCTION public.sync_upsert_vault_metadata(
  p_wrapped_vault_key TEXT,
  p_key_wrap_nonce TEXT,
  p_key_derivation_salt TEXT,
  p_key_derivation_parameters JSONB,
  p_encryption_version INTEGER,
  p_updated_at TIMESTAMPTZ,
  p_expected_base_version INTEGER,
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
  v_existing public.vault_metadata%ROWTYPE;
  v_saved public.vault_metadata%ROWTYPE;
BEGIN
  -- Preserves mandatory UUID session_id, device token hash, and revocation checks
  PERFORM public.assert_active_vault_device(
    v_user_id,
    p_device_identifier,
    p_device_token,
    p_device_name,
    TRUE
  );

  -- Serialize simultaneous metadata setups or rotations for the same user
  PERFORM pg_advisory_xact_lock(
    hashtextextended('vault_meta:' || v_user_id::TEXT, 0)
  );

  SELECT * INTO v_existing
  FROM public.vault_metadata
  WHERE user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    IF p_expected_base_version IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'METADATA_VERSION_INVALID: Initial vault setup requires expected base version 0.'
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.vault_metadata (
      user_id,
      wrapped_vault_key,
      key_wrap_nonce,
      key_derivation_salt,
      key_derivation_parameters,
      encryption_version,
      metadata_version,
      updated_at
    )
    VALUES (
      v_user_id,
      p_wrapped_vault_key,
      p_key_wrap_nonce,
      p_key_derivation_salt,
      p_key_derivation_parameters,
      GREATEST(COALESCE(p_encryption_version, 1), 1),
      1,
      COALESCE(p_updated_at, NOW())
    )
    RETURNING * INTO v_saved;

    RETURN jsonb_build_object(
      'status', 'synced',
      'metadata', to_jsonb(v_saved)
    );
  END IF;

  -- Require exact equality with current server metadata_version; never trust client versions
  IF p_expected_base_version IS DISTINCT FROM v_existing.metadata_version THEN
    RETURN jsonb_build_object(
      'status', 'conflict',
      'metadata', to_jsonb(v_existing)
    );
  END IF;

  UPDATE public.vault_metadata
  SET wrapped_vault_key = p_wrapped_vault_key,
      key_wrap_nonce = p_key_wrap_nonce,
      key_derivation_salt = p_key_derivation_salt,
      key_derivation_parameters = p_key_derivation_parameters,
      encryption_version = GREATEST(COALESCE(p_encryption_version, 1), 1),
      metadata_version = v_existing.metadata_version + 1,
      updated_at = COALESCE(p_updated_at, NOW())
  WHERE user_id = v_user_id
  RETURNING * INTO v_saved;

  RETURN jsonb_build_object(
    'status', 'synced',
    'metadata', to_jsonb(v_saved)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sync_upsert_vault_metadata(
  TEXT, TEXT, TEXT, JSONB, INTEGER, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.sync_upsert_vault_metadata(
  TEXT, TEXT, TEXT, JSONB, INTEGER, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT
) TO authenticated;
