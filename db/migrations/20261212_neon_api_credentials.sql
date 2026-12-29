-- CloudentFlow: encrypted API credentials stored only in Neon.
-- Plaintext secrets are encrypted in the application using AES-256-GCM before insertion.
create schema if not exists cloudent_private;
create table if not exists cloudent_private.api_credentials (
  credential_key text primary key,
  provider text not null,
  account_label text not null default '',
  ciphertext text not null,
  nonce text not null,
  auth_tag text not null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
