CREATE OR REPLACE FUNCTION public.cloudent_provider_credentials(p_provider text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT coalesce(jsonb_object_agg(
    case name when 'cloudent_instagram_app_id' then 'app_id'
              when 'cloudent_instagram_app_secret' then 'app_secret'
              when 'cloudent_gemini_api_key' then 'api_key' end,
    decrypted_secret
  ), '{}'::jsonb)
  FROM vault.decrypted_secrets
  WHERE (p_provider = 'instagram' AND name IN ('cloudent_instagram_app_id', 'cloudent_instagram_app_secret'))
     OR (p_provider = 'gemini' AND name = 'cloudent_gemini_api_key');
$$;

CREATE OR REPLACE FUNCTION public.cloudent_save_provider_credentials(p_provider text, p_credentials jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  credential record;
  existing uuid;
BEGIN
  IF p_provider IS NULL OR p_provider NOT IN ('instagram', 'gemini') OR jsonb_typeof(p_credentials) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid_provider_credentials';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('cloudent.provider_credentials.' || p_provider, 0));
  FOR credential IN
    SELECT field, secret_name, p_credentials->>field AS secret_value
    FROM (VALUES
      ('instagram', 'app_id', 'cloudent_instagram_app_id'),
      ('instagram', 'app_secret', 'cloudent_instagram_app_secret'),
      ('gemini', 'api_key', 'cloudent_gemini_api_key')
    ) AS fields(provider, field, secret_name)
    WHERE provider = p_provider
  LOOP
    IF coalesce(length(credential.secret_value), 0) NOT BETWEEN 8 AND 512 THEN
      RAISE EXCEPTION 'invalid_provider_credentials';
    END IF;
    SELECT id INTO existing FROM vault.secrets WHERE name = credential.secret_name;
    IF existing IS NULL THEN
      PERFORM vault.create_secret(credential.secret_value, credential.secret_name);
    ELSE
      PERFORM vault.update_secret(existing, credential.secret_value);
    END IF;
  END LOOP;
END
$$;

REVOKE ALL ON FUNCTION public.cloudent_provider_credentials(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cloudent_save_provider_credentials(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cloudent_provider_credentials(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cloudent_save_provider_credentials(text, jsonb) TO service_role;
