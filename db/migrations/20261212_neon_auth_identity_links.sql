-- CloudentFlow: additive Neon Auth identity bridge.
-- Apply only to the isolated Neon migration branch until preview validation passes.
CREATE TABLE IF NOT EXISTS public.auth_identity_links (
  legacy_provider text NOT NULL DEFAULT 'supabase',
  legacy_user_id uuid NOT NULL,
  neon_auth_user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE RESTRICT,
  app_role text NOT NULL CHECK (app_role IN ('admin','x_user')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (legacy_provider, legacy_user_id),
  UNIQUE (neon_auth_user_id)
);

-- Link the existing enabled CloudentFlow administrator to the provisioned Neon Auth identity.
-- This does not change app_members, auth.users, or any existing session.
INSERT INTO public.auth_identity_links
  (legacy_provider, legacy_user_id, neon_auth_user_id, app_role)
SELECT
  'supabase',
  m.user_id,
  u.id,
  m.role
FROM public.app_members AS m
JOIN neon_auth."user" AS u
  ON lower(u.email) = lower('juanjunio928@gmail.com')
WHERE m.user_id = '8ab89cf8-699e-4ae8-833f-1f215f1d4d69'::uuid
  AND m.role = 'admin'
  AND m.enabled = true
ON CONFLICT (legacy_provider, legacy_user_id) DO NOTHING;
