create table if not exists public.neon_character_sheets (
  id uuid primary key,
  user_id uuid not null,
  character_key text not null check (character_key in ('jujuh','sahry_japah','sahry_gravida','luma')),
  label text not null check (length(label) between 1 and 100),
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  storage_path text not null unique,
  replaces_id uuid,
  sha256 text,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  archived_at timestamptz,
  check (storage_path like user_id::text || '/character-sheets/' || id::text || '/%'),
  check (confirmed_at is null or sha256 ~ '^[a-f0-9]{64}$')
);
create index if not exists neon_character_sheets_owner_idx on public.neon_character_sheets(user_id,character_key,created_at) where archived_at is null;
alter table public.neon_character_sheets enable row level security;
revoke all on public.neon_character_sheets from public,anon,authenticated,cloudent_core_api;
grant select,insert,update on public.neon_character_sheets to cloudent_core_api;
create policy character_sheets_core_access on public.neon_character_sheets to cloudent_core_api using (true) with check (true);
