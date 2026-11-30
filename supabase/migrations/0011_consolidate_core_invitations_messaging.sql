-- =============================================================================
-- TOBE Migration 0011: Consolidação Global Core, Convites, Contactos e Mensagens
-- =============================================================================
-- Objetivo:
--   Unificar e endurecer de forma 100% idempotente e não destrutiva:
--   - Schema `private` para helpers SECURITY DEFINER e funções de trigger
--   - `profiles` + `user_settings` (sem escalação de privilégios)
--   - `invitations` compatível com schema real (`inviter_id`, `creator_id`,
--     `invitee_id`, `invitee_email`, `status`, `token_hash`, `revoked_at`, etc.)
--   - `contact_requests`, `contacts`, `blocked_users` (fluxo mútuo + bloqueio)
--   - `conversations`, `conversation_members` (incluindo `is_archived`),
--     `messages`, `message_attachments`, `message_reactions`, `message_receipts`
--   - `notifications` (sem vazar conteúdo cifrado/privado de mensagens)
--   - Todas as RPCs transacionais com `SET search_path = pg_catalog, public, private`
--
-- Seguro para executar no Supabase SQL Editor após 0001–0010 ou sobre uma base
-- parcial existente (sem DROP CASCADE e sem apagar dados).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============================================================================
-- 1. SCHEMA PRIVADO E FUNÇÕES INTERNAS BASE
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE OR REPLACE FUNCTION private.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.set_updated_at() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.try_uuid(p_text TEXT)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public, private
AS $$
  SELECT CASE
    WHEN p_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_text::uuid
    ELSE NULL
  END;
$$;
REVOKE ALL ON FUNCTION private.try_uuid(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.try_uuid(TEXT) TO authenticated;

-- =============================================================================
-- 2. PROFILES & USER_SETTINGS
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  avatar_url TEXT,
  bio TEXT NOT NULL DEFAULT '',
  status_text TEXT NOT NULL DEFAULT 'Disponível',
  identity_public_key TEXT,
  is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,
  is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT profiles_username_format CHECK (username ~ '^[a-z0-9_]{3,30}$'),
  CONSTRAINT profiles_full_name_len CHECK (char_length(trim(full_name)) BETWEEN 1 AND 80)
);

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username TEXT,
  ADD COLUMN IF NOT EXISTS full_name TEXT,
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS bio TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS status_text TEXT DEFAULT 'Disponível',
  ADD COLUMN IF NOT EXISTS identity_public_key TEXT,
  ADD COLUMN IF NOT EXISTS is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  v_rec RECORD;
  v_candidate TEXT;
BEGIN
  -- Compatibilidade com colunas legadas (ex.: email NOT NULL criado manualmente antes da migration)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'email' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.profiles ALTER COLUMN email DROP NOT NULL;
  END IF;

  -- Preservar perfis existentes garantindo conformidade com username e full_name obrigatórios
  FOR v_rec IN
    SELECT id, username, full_name
    FROM public.profiles
    WHERE username IS NULL
       OR username !~ '^[a-z0-9_]{3,30}$'
       OR full_name IS NULL
       OR char_length(pg_catalog.btrim(full_name)) = 0
       OR char_length(pg_catalog.btrim(full_name)) > 80
  LOOP
    v_candidate := v_rec.username;
    IF v_candidate IS NULL OR v_candidate !~ '^[a-z0-9_]{3,30}$' THEN
      v_candidate := lower(regexp_replace(COALESCE(v_rec.username, ''), '[^a-z0-9_]', '_', 'g'));
      v_candidate := substr(v_candidate, 1, 30);
      IF char_length(v_candidate) < 3 OR v_candidate ~ '^_+$' THEN
        v_candidate := 'user_' || substr(replace(v_rec.id::text, '-', ''), 1, 8);
      END IF;
      IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.username = v_candidate AND p.id <> v_rec.id) THEN
        v_candidate := substr(v_candidate, 1, 21) || '_' || substr(replace(v_rec.id::text, '-', ''), 1, 8);
      END IF;
    END IF;

    UPDATE public.profiles
    SET username = v_candidate,
        full_name = substr(COALESCE(NULLIF(pg_catalog.btrim(v_rec.full_name), ''), v_candidate), 1, 80)
    WHERE id = v_rec.id;
  END LOOP;

  UPDATE public.profiles SET bio = '' WHERE bio IS NULL;
  UPDATE public.profiles SET status_text = 'Disponível' WHERE status_text IS NULL;
  UPDATE public.profiles SET is_platform_admin = FALSE WHERE is_platform_admin IS NULL;
  UPDATE public.profiles SET is_suspended = FALSE WHERE is_suspended IS NULL;
  UPDATE public.profiles SET last_seen_at = NOW() WHERE last_seen_at IS NULL;
  UPDATE public.profiles SET created_at = NOW() WHERE created_at IS NULL;
  UPDATE public.profiles SET updated_at = NOW() WHERE updated_at IS NULL;

  ALTER TABLE public.profiles
    ALTER COLUMN username SET NOT NULL,
    ALTER COLUMN full_name SET NOT NULL,
    ALTER COLUMN is_platform_admin SET DEFAULT FALSE,
    ALTER COLUMN is_platform_admin SET NOT NULL,
    ALTER COLUMN is_suspended SET DEFAULT FALSE,
    ALTER COLUMN is_suspended SET NOT NULL,
    ALTER COLUMN last_seen_at SET DEFAULT NOW(),
    ALTER COLUMN last_seen_at SET NOT NULL,
    ALTER COLUMN created_at SET DEFAULT NOW(),
    ALTER COLUMN created_at SET NOT NULL,
    ALTER COLUMN updated_at SET DEFAULT NOW(),
    ALTER COLUMN updated_at SET NOT NULL;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND contype = 'f' AND conname = 'profiles_id_fkey'
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = 'public.profiles'::regclass AND c.contype = 'f' AND a.attname = 'id'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'profiles' AND indexdef ILIKE '%UNIQUE%username%'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_key ON public.profiles(username);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_username_format'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_username_format CHECK (username ~ '^[a-z0-9_]{3,30}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_full_name_len'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_full_name_len CHECK (char_length(trim(full_name)) BETWEEN 1 AND 80);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_bio_len'
  ) THEN
    ALTER TABLE public.profiles
      ALTER COLUMN bio SET DEFAULT '',
      ALTER COLUMN bio SET NOT NULL,
      ADD CONSTRAINT profiles_bio_len CHECK (char_length(bio) <= 500);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_status_len'
  ) THEN
    ALTER TABLE public.profiles
      ALTER COLUMN status_text SET DEFAULT 'Disponível',
      ALTER COLUMN status_text SET NOT NULL,
      ADD CONSTRAINT profiles_status_len CHECK (char_length(status_text) <= 120);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_profiles_last_seen ON public.profiles(last_seen_at DESC);

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE OR REPLACE FUNCTION private.protect_profile_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.created_at IS DISTINCT FROM OLD.created_at
         OR NEW.is_platform_admin IS DISTINCT FROM OLD.is_platform_admin
         OR NEW.is_suspended IS DISTINCT FROM OLD.is_suspended THEN
        RAISE EXCEPTION 'Operação não autorizada sobre campos protegidos do perfil.';
      END IF;
    END IF;

    IF (TG_OP = 'INSERT' OR NEW.avatar_url IS DISTINCT FROM OLD.avatar_url)
       AND NEW.avatar_url IS NOT NULL THEN
      IF NEW.avatar_url LIKE '%..%'
         OR NEW.avatar_url !~* ('^tobe-avatars/' || NEW.id::text || '/[^/\\]+$') THEN
        RAISE EXCEPTION 'Caminho de avatar inválido para este perfil.';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.protect_profile_immutable_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_profiles_protect_immutable ON public.profiles;
CREATE TRIGGER trg_profiles_protect_immutable
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.protect_profile_immutable_columns();

CREATE TABLE IF NOT EXISTS public.user_settings (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('light', 'dark', 'system')),
  language TEXT NOT NULL DEFAULT 'pt' CHECK (language IN ('pt', 'en', 'es', 'fr')),
  show_last_seen BOOLEAN NOT NULL DEFAULT TRUE,
  show_read_receipts BOOLEAN NOT NULL DEFAULT TRUE,
  show_online_status BOOLEAN NOT NULL DEFAULT TRUE,
  allow_group_invites BOOLEAN NOT NULL DEFAULT TRUE,
  push_notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_settings
  ADD COLUMN IF NOT EXISTS theme TEXT DEFAULT 'system',
  ADD COLUMN IF NOT EXISTS language TEXT DEFAULT 'pt',
  ADD COLUMN IF NOT EXISTS show_last_seen BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS show_read_receipts BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS show_online_status BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_group_invites BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS push_notifications_enabled BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  UPDATE public.user_settings SET theme = 'system' WHERE theme IS NULL OR theme NOT IN ('light', 'dark', 'system');
  UPDATE public.user_settings SET language = 'pt' WHERE language IS NULL OR language NOT IN ('pt', 'en', 'es', 'fr');
  UPDATE public.user_settings SET show_last_seen = TRUE WHERE show_last_seen IS NULL;
  UPDATE public.user_settings SET show_read_receipts = TRUE WHERE show_read_receipts IS NULL;
  UPDATE public.user_settings SET show_online_status = TRUE WHERE show_online_status IS NULL;
  UPDATE public.user_settings SET allow_group_invites = TRUE WHERE allow_group_invites IS NULL;
  UPDATE public.user_settings SET push_notifications_enabled = TRUE WHERE push_notifications_enabled IS NULL;

  ALTER TABLE public.user_settings
    ALTER COLUMN theme SET DEFAULT 'system',
    ALTER COLUMN theme SET NOT NULL,
    ALTER COLUMN language SET DEFAULT 'pt',
    ALTER COLUMN language SET NOT NULL,
    ALTER COLUMN show_last_seen SET DEFAULT TRUE,
    ALTER COLUMN show_last_seen SET NOT NULL,
    ALTER COLUMN show_read_receipts SET DEFAULT TRUE,
    ALTER COLUMN show_read_receipts SET NOT NULL,
    ALTER COLUMN show_online_status SET DEFAULT TRUE,
    ALTER COLUMN show_online_status SET NOT NULL,
    ALTER COLUMN allow_group_invites SET DEFAULT TRUE,
    ALTER COLUMN allow_group_invites SET NOT NULL,
    ALTER COLUMN push_notifications_enabled SET DEFAULT TRUE,
    ALTER COLUMN push_notifications_enabled SET NOT NULL;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.user_settings'::regclass AND conname = 'user_settings_theme_check'
  ) THEN
    ALTER TABLE public.user_settings
      ADD CONSTRAINT user_settings_theme_check CHECK (theme IN ('light', 'dark', 'system'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.user_settings'::regclass AND conname = 'user_settings_language_check'
  ) THEN
    ALTER TABLE public.user_settings
      ADD CONSTRAINT user_settings_language_check CHECK (language IN ('pt', 'en', 'es', 'fr'));
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_settings_updated_at ON public.user_settings;
CREATE TRIGGER trg_user_settings_updated_at
  BEFORE UPDATE ON public.user_settings
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

-- =============================================================================
-- 3. INVITATIONS (suporte integral a inviter_id + creator_id + invitee_email)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inviter_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  creator_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  invitee_email TEXT,
  invitee_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active',
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1 AND max_uses <= 10),
  uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count >= 0 AND uses_count <= max_uses),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.invitations
  ADD COLUMN IF NOT EXISTS inviter_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS creator_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS invitee_email TEXT,
  ADD COLUMN IF NOT EXISTS invitee_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS token_hash TEXT,
  ADD COLUMN IF NOT EXISTS label TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS max_uses INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS uses_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '48 hours'),
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  v_has_token_col BOOLEAN;
BEGIN
  -- Se existir coluna legada `token` NOT NULL no Supabase remoto, torná-la opcional para nunca bloquear createInvitation()
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'invitations' AND column_name = 'token'
  ) INTO v_has_token_col;

  IF v_has_token_col AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'invitations' AND column_name = 'token' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.invitations ALTER COLUMN token DROP NOT NULL;
  END IF;

  -- Sincronizar registos pré-existentes onde apenas uma das colunas de autor estava preenchida
  UPDATE public.invitations
  SET inviter_id = creator_id
  WHERE inviter_id IS NULL AND creator_id IS NOT NULL;

  UPDATE public.invitations
  SET creator_id = inviter_id
  WHERE creator_id IS NULL AND inviter_id IS NOT NULL;

  IF v_has_token_col THEN
    EXECUTE '
      UPDATE public.invitations
      SET token_hash = pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(COALESCE(token::text, id::text), ''UTF8'')),
        ''hex''
      )
      WHERE token_hash IS NULL OR token_hash !~ ''^[a-f0-9]{64}$''
    ';
  ELSE
    UPDATE public.invitations
    SET token_hash = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(id::text || ':' || created_at::text, 'UTF8')),
      'hex'
    )
    WHERE token_hash IS NULL OR token_hash !~ '^[a-f0-9]{64}$';
  END IF;

  UPDATE public.invitations
  SET invitee_email = NULLIF(pg_catalog.lower(pg_catalog.btrim(invitee_email)), '')
  WHERE invitee_email IS NOT NULL;

  UPDATE public.invitations SET label = '' WHERE label IS NULL;
  UPDATE public.invitations SET status = 'active' WHERE status IS NULL;
  UPDATE public.invitations SET max_uses = 1 WHERE max_uses IS NULL OR max_uses < 1;
  UPDATE public.invitations SET max_uses = 10 WHERE max_uses > 10;
  UPDATE public.invitations SET uses_count = 0 WHERE uses_count IS NULL OR uses_count < 0;
  UPDATE public.invitations SET uses_count = max_uses WHERE uses_count > max_uses;
  UPDATE public.invitations SET expires_at = COALESCE(created_at, NOW()) + INTERVAL '48 hours' WHERE expires_at IS NULL;

  -- Permitir que o trigger BEFORE INSERT sincronize inviter_id <-> creator_id independentemente de qual seja enviado
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'invitations' AND column_name = 'creator_id' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.invitations ALTER COLUMN creator_id DROP NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'invitations' AND column_name = 'inviter_id' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.invitations ALTER COLUMN inviter_id DROP NOT NULL;
  END IF;

  ALTER TABLE public.invitations
    ALTER COLUMN token_hash SET NOT NULL,
    ALTER COLUMN status SET DEFAULT 'active',
    ALTER COLUMN status SET NOT NULL,
    ALTER COLUMN max_uses SET DEFAULT 1,
    ALTER COLUMN max_uses SET NOT NULL,
    ALTER COLUMN uses_count SET DEFAULT 0,
    ALTER COLUMN uses_count SET NOT NULL,
    ALTER COLUMN expires_at SET NOT NULL;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'invitations' AND indexdef ILIKE '%UNIQUE%token_hash%'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_invitations_token_hash ON public.invitations(token_hash);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invitations'::regclass AND conname = 'invitations_owner_required'
  ) THEN
    ALTER TABLE public.invitations
      ADD CONSTRAINT invitations_owner_required CHECK (inviter_id IS NOT NULL OR creator_id IS NOT NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invitations'::regclass AND conname = 'invitations_token_hash_sha256'
  ) THEN
    ALTER TABLE public.invitations
      ADD CONSTRAINT invitations_token_hash_sha256 CHECK (token_hash ~ '^[a-f0-9]{64}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invitations'::regclass AND conname = 'invitations_label_len'
  ) THEN
    ALTER TABLE public.invitations
      ALTER COLUMN label SET DEFAULT '',
      ALTER COLUMN label SET NOT NULL,
      ADD CONSTRAINT invitations_label_len CHECK (char_length(label) <= 100);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invitations'::regclass AND conname = 'invitations_max_uses_bounds'
  ) THEN
    ALTER TABLE public.invitations
      ADD CONSTRAINT invitations_max_uses_bounds CHECK (max_uses >= 1 AND max_uses <= 10);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invitations'::regclass AND conname = 'invitations_uses_bounds'
  ) THEN
    ALTER TABLE public.invitations
      ADD CONSTRAINT invitations_uses_bounds CHECK (uses_count >= 0 AND uses_count <= max_uses);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invitations'::regclass AND conname = 'invitations_status_check'
  ) THEN
    ALTER TABLE public.invitations
      ADD CONSTRAINT invitations_status_check CHECK (status IN ('active', 'pending', 'used', 'revoked', 'expired', 'cancelled'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_invitations_creator ON public.invitations(creator_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invitations_inviter ON public.invitations(inviter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invitations_expires ON public.invitations(expires_at);

CREATE OR REPLACE FUNCTION private.sync_invitation_owner_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF NEW.inviter_id IS NULL AND NEW.creator_id IS NOT NULL THEN
    NEW.inviter_id := NEW.creator_id;
  ELSIF NEW.creator_id IS NULL AND NEW.inviter_id IS NOT NULL THEN
    NEW.creator_id := NEW.inviter_id;
  END IF;
  IF NEW.invitee_email IS NOT NULL THEN
    NEW.invitee_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(NEW.invitee_email)), '');
  END IF;
  IF NEW.status IS NULL THEN
    NEW.status := 'active';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.sync_invitation_owner_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_invitations_sync_owner ON public.invitations;
CREATE TRIGGER trg_invitations_sync_owner
  BEFORE INSERT ON public.invitations
  FOR EACH ROW EXECUTE FUNCTION private.sync_invitation_owner_columns();

CREATE OR REPLACE FUNCTION private.protect_invitation_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.inviter_id IS DISTINCT FROM OLD.inviter_id
       OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
       OR NEW.invitee_id IS DISTINCT FROM OLD.invitee_id
       OR NEW.invitee_email IS DISTINCT FROM OLD.invitee_email
       OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
       OR NEW.max_uses IS DISTINCT FROM OLD.max_uses
       OR NEW.uses_count IS DISTINCT FROM OLD.uses_count
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Não é permitido alterar propriedades criptográficas ou limites do convite.';
    END IF;
    IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'Um convite revogado não pode ser reativado.';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NOT (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL AND NEW.status = 'revoked') THEN
        RAISE EXCEPTION 'Não é permitido alterar diretamente o estado do convite.';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.protect_invitation_immutable_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_invitations_protect_immutable ON public.invitations;
CREATE TRIGGER trg_invitations_protect_immutable
  BEFORE UPDATE ON public.invitations
  FOR EACH ROW EXECUTE FUNCTION private.protect_invitation_immutable_columns();

-- =============================================================================
-- 4. CONTACT_REQUESTS, CONTACTS & BLOCKED_USERS
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.contact_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id UUID REFERENCES public.invitations(id) ON DELETE SET NULL,
  initiator_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'pending_recipient' CHECK (
    state IN ('pending_recipient', 'pending_initiator', 'accepted', 'rejected', 'blocked', 'revoked')
  ),
  recipient_responded_at TIMESTAMPTZ,
  initiator_responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT contact_requests_no_self CHECK (initiator_id <> recipient_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_contact_requests_pair
  ON public.contact_requests (LEAST(initiator_id, recipient_id), GREATEST(initiator_id, recipient_id))
  WHERE state IN ('pending_recipient', 'pending_initiator', 'accepted');

CREATE INDEX IF NOT EXISTS idx_contact_requests_recipient ON public.contact_requests(recipient_id, state);
CREATE INDEX IF NOT EXISTS idx_contact_requests_initiator ON public.contact_requests(initiator_id, state);

DROP TRIGGER IF EXISTS trg_contact_requests_updated_at ON public.contact_requests;
CREATE TRIGGER trg_contact_requests_updated_at
  BEFORE UPDATE ON public.contact_requests
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE IF NOT EXISTS public.contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  contact_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  nickname TEXT,
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT contacts_no_self CHECK (user_id <> contact_user_id),
  CONSTRAINT contacts_unique_pair UNIQUE (user_id, contact_user_id),
  CONSTRAINT contacts_nickname_len CHECK (nickname IS NULL OR char_length(nickname) <= 80)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.contacts'::regclass AND conname = 'contacts_nickname_len'
  ) THEN
    ALTER TABLE public.contacts
      ADD CONSTRAINT contacts_nickname_len CHECK (nickname IS NULL OR char_length(nickname) <= 80);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_contacts_user ON public.contacts(user_id);
CREATE INDEX IF NOT EXISTS idx_contacts_peer ON public.contacts(contact_user_id);

CREATE OR REPLACE FUNCTION private.protect_contact_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.contact_user_id IS DISTINCT FROM OLD.contact_user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Não é permitido alterar a identidade do contacto.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.protect_contact_immutable_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_contacts_protect_immutable ON public.contacts;
CREATE TRIGGER trg_contacts_protect_immutable
  BEFORE UPDATE ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION private.protect_contact_immutable_columns();

CREATE OR REPLACE FUNCTION private.sync_contact_symmetric_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    DELETE FROM public.contacts
    WHERE user_id = OLD.contact_user_id
      AND contact_user_id = OLD.user_id;
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION private.sync_contact_symmetric_delete() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_contacts_symmetric_delete ON public.contacts;
CREATE TRIGGER trg_contacts_symmetric_delete
  AFTER DELETE ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION private.sync_contact_symmetric_delete();

CREATE TABLE IF NOT EXISTS public.blocked_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT blocked_users_no_self CHECK (blocker_id <> blocked_id),
  CONSTRAINT blocked_users_unique_pair UNIQUE (blocker_id, blocked_id),
  CONSTRAINT blocked_users_reason_len CHECK (char_length(reason) <= 500)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.blocked_users'::regclass AND conname = 'blocked_users_reason_len'
  ) THEN
    UPDATE public.blocked_users SET reason = '' WHERE reason IS NULL;
    ALTER TABLE public.blocked_users
      ALTER COLUMN reason SET DEFAULT '',
      ALTER COLUMN reason SET NOT NULL,
      ADD CONSTRAINT blocked_users_reason_len CHECK (char_length(reason) <= 500);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_blocked_users_pair ON public.blocked_users(blocker_id, blocked_id);
CREATE INDEX IF NOT EXISTS idx_blocked_users_blocked ON public.blocked_users(blocked_id);

-- =============================================================================
-- 5. CONVERSATIONS, MEMBERS (c/ is_archived), MESSAGES, ATTACHMENTS, REACTIONS, RECEIPTS
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct', 'group')),
  direct_pair_key TEXT UNIQUE,
  last_message_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT conversations_direct_pair_required CHECK (kind <> 'direct' OR direct_pair_key IS NOT NULL)
);

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'direct',
  ADD COLUMN IF NOT EXISTS direct_pair_key TEXT,
  ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  v_conv RECORD;
  v_member_count INTEGER;
  v_u1 TEXT;
  v_u2 TEXT;
  v_candidate_key TEXT;
  v_unreconciled INTEGER := 0;
BEGIN
  -- Reconciliar conversas diretas antigas sem direct_pair_key sem apagar registos
  FOR v_conv IN
    SELECT c.id
    FROM public.conversations c
    WHERE c.kind = 'direct'
      AND c.direct_pair_key IS NULL
    ORDER BY c.created_at ASC, c.id ASC
  LOOP
    SELECT
      count(DISTINCT cm.user_id),
      min(cm.user_id::text),
      max(cm.user_id::text)
    INTO v_member_count, v_u1, v_u2
    FROM public.conversation_members cm
    WHERE cm.conversation_id = v_conv.id;

    IF v_member_count = 2 AND v_u1 IS NOT NULL AND v_u2 IS NOT NULL AND v_u1 <> v_u2 THEN
      v_candidate_key := v_u1 || ':' || v_u2;
      IF NOT EXISTS (
        SELECT 1 FROM public.conversations c2
        WHERE c2.direct_pair_key = v_candidate_key
          AND c2.id <> v_conv.id
      ) THEN
        UPDATE public.conversations
        SET direct_pair_key = v_candidate_key
        WHERE id = v_conv.id;
      ELSE
        RAISE NOTICE 'Diagnóstico conversations: conversa direta % tem par % duplicado e requer revisão manual.', v_conv.id, v_candidate_key;
      END IF;
    ELSE
      RAISE NOTICE 'Diagnóstico conversations: conversa direta % possui % participante(s) distinto(s) e não pôde gerar direct_pair_key.', v_conv.id, v_member_count;
    END IF;
  END LOOP;

  SELECT count(*) INTO v_unreconciled
  FROM public.conversations
  WHERE kind = 'direct' AND direct_pair_key IS NULL;

  IF v_unreconciled > 0 THEN
    RAISE EXCEPTION 'Existem % conversa(s) direta(s) antiga(s) sem direct_pair_key reconciliável automaticamente (ver NOTICEs acima). Corrija ou arquive os duplicados antes de aplicar conversations_direct_pair_required.', v_unreconciled;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.conversations'::regclass AND conname = 'conversations_direct_pair_required'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_direct_pair_required CHECK (kind <> 'direct' OR direct_pair_key IS NOT NULL);
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_conversations_direct_pair_key
  ON public.conversations(direct_pair_key)
  WHERE direct_pair_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_last_msg ON public.conversations(last_message_at DESC NULLS LAST);

DROP TRIGGER IF EXISTS trg_conversations_updated_at ON public.conversations;
CREATE TRIGGER trg_conversations_updated_at
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE IF NOT EXISTS public.conversation_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  is_muted BOOLEAN NOT NULL DEFAULT FALSE,
  muted_until TIMESTAMPTZ,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  last_read_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT conversation_members_unique UNIQUE (conversation_id, user_id)
);

ALTER TABLE public.conversation_members
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member',
  ADD COLUMN IF NOT EXISTS is_muted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS muted_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS last_read_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS uq_conversation_members_pair
  ON public.conversation_members(conversation_id, user_id);
CREATE INDEX IF NOT EXISTS idx_conv_members_user ON public.conversation_members(user_id, conversation_id);
CREATE INDEX IF NOT EXISTS idx_conv_members_conv ON public.conversation_members(conversation_id);

CREATE OR REPLACE FUNCTION private.protect_conversation_member_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.role IS DISTINCT FROM OLD.role
       OR NEW.joined_at IS DISTINCT FROM OLD.joined_at THEN
      RAISE EXCEPTION 'Operação não autorizada: apenas preferências de leitura/silêncio/arquivo podem ser alteradas.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.protect_conversation_member_immutable_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_conv_members_protect_immutable ON public.conversation_members;
CREATE TRIGGER trg_conv_members_protect_immutable
  BEFORE UPDATE ON public.conversation_members
  FOR EACH ROW EXECUTE FUNCTION private.protect_conversation_member_immutable_columns();

CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  message_type TEXT NOT NULL DEFAULT 'text' CHECK (
    message_type IN ('text', 'image', 'video', 'audio', 'voice', 'document', 'system')
  ),
  body TEXT NOT NULL DEFAULT '',
  encrypted_payload TEXT,
  reply_to_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  forwarded_from_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  edited_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT messages_body_len CHECK (char_length(body) <= 10000)
);

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS message_type TEXT NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS body TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS encrypted_payload TEXT,
  ADD COLUMN IF NOT EXISTS reply_to_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS forwarded_from_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.messages'::regclass AND conname = 'messages_body_len'
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_body_len CHECK (char_length(body) <= 10000);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON public.messages(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_sender ON public.messages(sender_id);

CREATE OR REPLACE FUNCTION private.protect_message_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
       OR NEW.sender_id IS DISTINCT FROM OLD.sender_id
       OR NEW.message_type IS DISTINCT FROM OLD.message_type
       OR NEW.reply_to_message_id IS DISTINCT FROM OLD.reply_to_message_id
       OR NEW.forwarded_from_message_id IS DISTINCT FROM OLD.forwarded_from_message_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Não é permitido alterar metadados estruturais da mensagem.';
    END IF;
    IF OLD.deleted_at IS NOT NULL AND (
      NEW.deleted_at IS NULL
      OR NEW.body IS DISTINCT FROM OLD.body
      OR NEW.encrypted_payload IS DISTINCT FROM OLD.encrypted_payload
      OR NEW.is_pinned IS DISTINCT FROM OLD.is_pinned
    ) THEN
      RAISE EXCEPTION 'Uma mensagem eliminada não pode ser restaurada nem editada.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.protect_message_immutable_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_messages_protect_immutable ON public.messages;
CREATE TRIGGER trg_messages_protect_immutable
  BEFORE UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION private.protect_message_immutable_columns();

CREATE OR REPLACE FUNCTION private.update_conversation_last_message()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  UPDATE public.conversations
  SET last_message_at = NEW.created_at, updated_at = NOW()
  WHERE id = NEW.conversation_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.update_conversation_last_message() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_messages_update_conv_last_msg ON public.messages;
CREATE TRIGGER trg_messages_update_conv_last_msg
  AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION private.update_conversation_last_message();

CREATE TABLE IF NOT EXISTS public.message_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  uploader_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 52428800),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.message_attachments
  ADD COLUMN IF NOT EXISTS duration_ms INTEGER,
  ADD COLUMN IF NOT EXISTS width INTEGER,
  ADD COLUMN IF NOT EXISTS height INTEGER,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.message_attachments'::regclass AND conname = 'message_attachments_storage_path_format'
  ) THEN
    ALTER TABLE public.message_attachments
      ADD CONSTRAINT message_attachments_storage_path_format CHECK (
        storage_path NOT LIKE '%..%'
        AND storage_path ~* '^tobe-chat-media/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.message_attachments'::regclass AND conname = 'message_attachments_file_name_safe'
  ) THEN
    ALTER TABLE public.message_attachments
      ADD CONSTRAINT message_attachments_file_name_safe CHECK (
        char_length(trim(file_name)) BETWEEN 1 AND 255
        AND file_name NOT LIKE '%/%'
        AND file_name NOT LIKE '%\\%'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.message_attachments'::regclass AND conname = 'message_attachments_mime_allowlist'
  ) THEN
    ALTER TABLE public.message_attachments
      ADD CONSTRAINT message_attachments_mime_allowlist CHECK (
        mime_type IN (
          'image/jpeg', 'image/png', 'image/webp',
          'video/mp4', 'video/webm',
          'audio/webm', 'audio/mpeg', 'audio/ogg', 'audio/wav',
          'application/pdf', 'text/plain'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.message_attachments'::regclass AND conname = 'message_attachments_duration_nonneg'
  ) THEN
    ALTER TABLE public.message_attachments
      ADD CONSTRAINT message_attachments_duration_nonneg CHECK (duration_ms IS NULL OR duration_ms >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.message_attachments'::regclass AND conname = 'message_attachments_dims_positive'
  ) THEN
    ALTER TABLE public.message_attachments
      ADD CONSTRAINT message_attachments_dims_positive CHECK (
        (width IS NULL OR width > 0) AND (height IS NULL OR height > 0)
      );
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_attachments_message ON public.message_attachments(message_id);

CREATE TABLE IF NOT EXISTS public.message_reactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 16),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT message_reactions_unique UNIQUE (message_id, user_id, emoji)
);
CREATE INDEX IF NOT EXISTS idx_reactions_message ON public.message_reactions(message_id);

CREATE TABLE IF NOT EXISTS public.message_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sending', 'sent', 'delivered', 'read', 'failed')),
  delivered_at TIMESTAMPTZ,
  read_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT message_receipts_unique UNIQUE (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_receipts_message ON public.message_receipts(message_id);

DROP TRIGGER IF EXISTS trg_message_receipts_updated_at ON public.message_receipts;
CREATE TRIGGER trg_message_receipts_updated_at
  BEFORE UPDATE ON public.message_receipts
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE OR REPLACE FUNCTION private.protect_message_receipt_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.message_id IS DISTINCT FROM OLD.message_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Não é permitido alterar a identidade do recibo de mensagem.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.protect_message_receipt_immutable_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_message_receipts_protect_immutable ON public.message_receipts;
CREATE TRIGGER trg_message_receipts_protect_immutable
  BEFORE UPDATE ON public.message_receipts
  FOR EACH ROW EXECUTE FUNCTION private.protect_message_receipt_immutable_columns();

-- =============================================================================
-- 6. NOTIFICATIONS
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  reference_id UUID,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS body TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS reference_id UUID,
  ADD COLUMN IF NOT EXISTS is_read BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications(user_id, is_read, created_at DESC);

-- =============================================================================
-- 7. HELPERS DE SEGURANÇA NON-RECURSIVOS (schema private)
-- =============================================================================
-- Helpers internos (USO EXCLUSIVO em RPCs SECURITY DEFINER e triggers; revogados de authenticated/anon/PUBLIC)
CREATE OR REPLACE FUNCTION private.is_user_suspended(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT COALESCE((SELECT p.is_suspended FROM public.profiles p WHERE p.id = p_user_id), TRUE);
$$;

CREATE OR REPLACE FUNCTION private.is_platform_admin(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = p_user_id
      AND p.is_platform_admin = TRUE
      AND p.is_suspended = FALSE
  );
$$;

CREATE OR REPLACE FUNCTION private.is_blocked_between(user_a UUID, user_b UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.blocked_users b
    WHERE (b.blocker_id = user_a AND b.blocked_id = user_b)
       OR (b.blocker_id = user_b AND b.blocked_id = user_a)
  );
$$;

CREATE OR REPLACE FUNCTION private.are_contacts(user_a UUID, user_b UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.contacts c1
    WHERE c1.user_id = user_a AND c1.contact_user_id = user_b
  ) AND EXISTS (
    SELECT 1 FROM public.contacts c2
    WHERE c2.user_id = user_b AND c2.contact_user_id = user_a
  );
$$;

CREATE OR REPLACE FUNCTION private.is_conversation_member(p_conversation_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.conversation_members cm
    WHERE cm.conversation_id = p_conversation_id AND cm.user_id = p_user_id
  );
$$;

CREATE OR REPLACE FUNCTION private.shares_conversation(user_a UUID, user_b UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.conversation_members cm1
    JOIN public.conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
    WHERE cm1.user_id = user_a AND cm2.user_id = user_b
  );
$$;

CREATE OR REPLACE FUNCTION private.has_pending_request_with(user_a UUID, user_b UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.contact_requests cr
    WHERE ((cr.initiator_id = user_a AND cr.recipient_id = user_b)
        OR (cr.initiator_id = user_b AND cr.recipient_id = user_a))
      AND cr.state IN ('pending_recipient', 'pending_initiator')
  );
$$;

REVOKE ALL ON FUNCTION private.is_user_suspended(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_platform_admin(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_blocked_between(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.are_contacts(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_conversation_member(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.shares_conversation(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.has_pending_request_with(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- Wrappers RLS seguros vinculados exclusivamente a auth.uid() (impede enumeração de relações entre terceiros)
CREATE OR REPLACE FUNCTION private.am_i_suspended()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NULL OR private.is_user_suspended(auth.uid());
$$;

CREATE OR REPLACE FUNCTION private.am_i_platform_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL AND private.is_platform_admin(auth.uid());
$$;

CREATE OR REPLACE FUNCTION private.am_i_blocked_with(p_other_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_other_user_id IS NOT NULL
     AND private.is_blocked_between(auth.uid(), p_other_user_id);
$$;

CREATE OR REPLACE FUNCTION private.is_my_contact(p_other_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_other_user_id IS NOT NULL
     AND private.are_contacts(auth.uid(), p_other_user_id);
$$;

CREATE OR REPLACE FUNCTION private.am_i_conversation_member(p_conversation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_conversation_id IS NOT NULL
     AND private.is_conversation_member(p_conversation_id, auth.uid());
$$;

CREATE OR REPLACE FUNCTION private.shares_conversation_with_me(p_other_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_other_user_id IS NOT NULL
     AND private.shares_conversation(auth.uid(), p_other_user_id);
$$;

CREATE OR REPLACE FUNCTION private.has_pending_request_with_me(p_other_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_other_user_id IS NOT NULL
     AND private.has_pending_request_with(auth.uid(), p_other_user_id);
$$;

REVOKE ALL ON FUNCTION private.am_i_suspended() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.am_i_platform_admin() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.am_i_blocked_with(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_my_contact(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.am_i_conversation_member(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.shares_conversation_with_me(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.has_pending_request_with_me(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION private.am_i_suspended() TO authenticated;
GRANT EXECUTE ON FUNCTION private.am_i_platform_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION private.am_i_blocked_with(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_my_contact(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.am_i_conversation_member(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.shares_conversation_with_me(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.has_pending_request_with_me(UUID) TO authenticated;

-- Trigger de validação de anexos
CREATE OR REPLACE FUNCTION private.validate_message_attachment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_conv_id UUID;
  v_sender_id UUID;
  v_deleted_at TIMESTAMPTZ;
  v_path_conv_id UUID;
  v_path_uploader_id UUID;
BEGIN
  SELECT m.conversation_id, m.sender_id, m.deleted_at
  INTO v_conv_id, v_sender_id, v_deleted_at
  FROM public.messages m
  WHERE m.id = NEW.message_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mensagem associada não encontrada.';
  END IF;
  IF v_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Não é possível adicionar anexos a uma mensagem eliminada.';
  END IF;
  IF NEW.uploader_id <> v_sender_id THEN
    RAISE EXCEPTION 'Apenas o remetente da mensagem pode anexar ficheiros.';
  END IF;
  IF NOT private.is_conversation_member(v_conv_id, NEW.uploader_id) THEN
    RAISE EXCEPTION 'O remetente não pertence à conversa.';
  END IF;
  IF NEW.storage_path LIKE '%..%' THEN
    RAISE EXCEPTION 'Caminho de ficheiro inválido.';
  END IF;

  v_path_conv_id := private.try_uuid(split_part(NEW.storage_path, '/', 2));
  v_path_uploader_id := private.try_uuid(split_part(NEW.storage_path, '/', 3));

  IF v_path_conv_id IS NULL OR v_path_conv_id <> v_conv_id THEN
    RAISE EXCEPTION 'O anexo não pertence à conversa da mensagem.';
  END IF;
  IF v_path_uploader_id IS NULL OR v_path_uploader_id <> NEW.uploader_id THEN
    RAISE EXCEPTION 'O caminho de armazenamento do anexo não corresponde ao remetente.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.conversation_members cm_other
    JOIN public.conversations c ON c.id = cm_other.conversation_id
    WHERE cm_other.conversation_id = v_conv_id
      AND cm_other.user_id <> NEW.uploader_id
      AND c.kind = 'direct'
      AND private.is_blocked_between(NEW.uploader_id, cm_other.user_id)
  ) THEN
    RAISE EXCEPTION 'Não é possível enviar anexos numa conversa bloqueada.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.message_attachments ma
    WHERE ma.storage_path = NEW.storage_path
      AND ma.uploader_id <> NEW.uploader_id
  ) THEN
    RAISE EXCEPTION 'Não é permitido reutilizar ficheiros de outro utilizador.';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.validate_message_attachment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_message_attachments_validate ON public.message_attachments;
CREATE TRIGGER trg_message_attachments_validate
  BEFORE INSERT ON public.message_attachments
  FOR EACH ROW EXECUTE FUNCTION private.validate_message_attachment();

-- Trigger de notificações de nova mensagem (sem vazar conteúdo privado/cifrado)
CREATE OR REPLACE FUNCTION private.notify_new_message()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_conv_kind TEXT;
  v_sender_name TEXT;
  v_group_name TEXT;
  v_title TEXT;
  v_body TEXT;
BEGIN
  IF NEW.message_type = 'system' THEN
    RETURN NEW;
  END IF;

  SELECT c.kind INTO v_conv_kind
  FROM public.conversations c
  WHERE c.id = NEW.conversation_id;

  SELECT COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'Contacto')
  INTO v_sender_name
  FROM public.profiles p
  WHERE p.id = NEW.sender_id;

  IF v_conv_kind = 'group' AND pg_catalog.to_regclass('public.groups') IS NOT NULL THEN
    EXECUTE 'SELECT g.name FROM public.groups g WHERE g.conversation_id = $1 LIMIT 1'
    INTO v_group_name
    USING NEW.conversation_id;
    v_title := COALESCE(v_group_name, 'Grupo privado');
    v_body := v_sender_name || ' enviou uma nova mensagem no grupo.';
  ELSE
    v_title := 'Nova mensagem privada';
    v_body := v_sender_name || ' enviou-lhe uma mensagem privada.';
  END IF;

  INSERT INTO public.notifications (user_id, kind, title, body, reference_id)
  SELECT
    cm.user_id,
    'message',
    v_title,
    v_body,
    NEW.conversation_id
  FROM public.conversation_members cm
  WHERE cm.conversation_id = NEW.conversation_id
    AND cm.user_id <> NEW.sender_id
    AND NOT private.is_user_suspended(cm.user_id)
    AND NOT COALESCE(cm.is_muted, FALSE)
    AND (cm.muted_until IS NULL OR cm.muted_until <= NOW())
    AND (
      v_conv_kind <> 'direct'
      OR NOT private.is_blocked_between(NEW.sender_id, cm.user_id)
    );

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.notify_new_message() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_messages_notify ON public.messages;
CREATE TRIGGER trg_messages_notify
  AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION private.notify_new_message();

-- =============================================================================
-- 8. PRIVILÉGIOS DE TABELA/COLUNA E POLÍTICAS RLS
-- =============================================================================
REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  username,
  full_name,
  avatar_url,
  bio,
  status_text,
  identity_public_key,
  is_platform_admin,
  is_suspended,
  last_seen_at,
  created_at,
  updated_at
) ON public.profiles TO authenticated;
GRANT INSERT (id, username, full_name, avatar_url, bio, status_text, identity_public_key) ON public.profiles TO authenticated;
GRANT UPDATE (username, full_name, avatar_url, bio, status_text, identity_public_key, last_seen_at) ON public.profiles TO authenticated;

REVOKE ALL ON public.user_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.user_settings TO authenticated;

REVOKE ALL ON public.invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.invitations TO authenticated;
GRANT INSERT (inviter_id, creator_id, invitee_email, invitee_id, status, token_hash, label, max_uses, expires_at) ON public.invitations TO authenticated;
GRANT UPDATE (label, revoked_at) ON public.invitations TO authenticated;

REVOKE ALL ON public.contact_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.contact_requests TO authenticated;

REVOKE ALL ON public.contacts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.contacts TO authenticated;
GRANT UPDATE (nickname, is_favorite) ON public.contacts TO authenticated;

REVOKE ALL ON public.blocked_users FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.blocked_users TO authenticated;

REVOKE ALL ON public.conversations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.conversations TO authenticated;

REVOKE ALL ON public.conversation_members FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.conversation_members TO authenticated;
GRANT UPDATE (is_muted, muted_until, is_archived, last_read_at) ON public.conversation_members TO authenticated;

REVOKE ALL ON public.messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.messages TO authenticated;
GRANT INSERT (conversation_id, sender_id, message_type, body, encrypted_payload, reply_to_message_id, forwarded_from_message_id) ON public.messages TO authenticated;
GRANT UPDATE (body, encrypted_payload, is_pinned, edited_at, deleted_at) ON public.messages TO authenticated;

REVOKE ALL ON public.message_attachments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.message_attachments TO authenticated;
GRANT INSERT (message_id, uploader_id, storage_path, file_name, mime_type, file_size_bytes, duration_ms, width, height) ON public.message_attachments TO authenticated;

REVOKE ALL ON public.message_reactions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.message_reactions TO authenticated;

REVOKE ALL ON public.message_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.message_receipts TO authenticated;
GRANT INSERT (message_id, user_id, status, delivered_at, read_at) ON public.message_receipts TO authenticated;
GRANT UPDATE (status, delivered_at, read_at) ON public.message_receipts TO authenticated;

REVOKE ALL ON public.notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.notifications TO authenticated;
GRANT UPDATE (is_read) ON public.notifications TO authenticated;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- Inventário explícito e reconciliação segura de políticas RLS nas 13 tabelas abrangidas pela 0011,
-- preservando roles internas de serviço (service_role / supabase_auth_admin) e substituindo
-- políticas administrativas legítimas por equivalente endurecido (profiles_admin_select).
DO $$
DECLARE
  v_pol RECORD;
  v_target_tables TEXT[] := ARRAY[
    'profiles',
    'user_settings',
    'invitations',
    'contact_requests',
    'contacts',
    'blocked_users',
    'conversations',
    'conversation_members',
    'messages',
    'message_attachments',
    'message_reactions',
    'message_receipts',
    'notifications'
  ];
BEGIN
  FOR v_pol IN
    SELECT schemaname, tablename, policyname, roles, cmd, permissive, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = ANY(v_target_tables)
    ORDER BY tablename, policyname
  LOOP
    RAISE NOTICE 'Inventário RLS %.% -> % (cmd=%, permissive=%, roles=%)',
      v_pol.schemaname, v_pol.tablename, v_pol.policyname, v_pol.cmd, v_pol.permissive, v_pol.roles;

    IF v_pol.roles <@ ARRAY['service_role', 'supabase_admin', 'supabase_auth_admin', 'postgres', 'authenticator']::name[] THEN
      RAISE NOTICE 'Preservando política interna de serviço %.% -> %', v_pol.schemaname, v_pol.tablename, v_pol.policyname;
    ELSE
      IF COALESCE(v_pol.qual, '') ~* 'is_platform_admin' OR v_pol.policyname ~* 'admin' THEN
        RAISE NOTICE 'Reconciliando política administrativa %.% -> % (será substituída por regra equivalente endurecida).',
          v_pol.schemaname, v_pol.tablename, v_pol.policyname;
      END IF;
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', v_pol.policyname, v_pol.schemaname, v_pol.tablename);
    END IF;
  END LOOP;
END;
$$;

-- Profiles RLS (compatível com reexecução após 0012 se private.shares_group_with_me já existir)
DROP POLICY IF EXISTS "profiles_select_authorized" ON public.profiles;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.shares_group_with_me(uuid)') IS NOT NULL THEN
    EXECUTE '
      CREATE POLICY "profiles_select_authorized" ON public.profiles
        FOR SELECT TO authenticated USING (
          id = auth.uid()
          OR (
            NOT private.am_i_suspended()
            AND (
              private.is_my_contact(id)
              OR private.shares_conversation_with_me(id)
              OR private.shares_group_with_me(id)
            )
          )
        )
    ';
  ELSE
    EXECUTE '
      CREATE POLICY "profiles_select_authorized" ON public.profiles
        FOR SELECT TO authenticated USING (
          id = auth.uid()
          OR (
            NOT private.am_i_suspended()
            AND (
              private.is_my_contact(id)
              OR private.shares_conversation_with_me(id)
            )
          )
        )
    ';
  END IF;
END;
$$;

DROP POLICY IF EXISTS "profiles_admin_select" ON public.profiles;
CREATE POLICY "profiles_admin_select" ON public.profiles
  FOR SELECT TO authenticated USING (
    private.am_i_platform_admin()
  );

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own" ON public.profiles
  FOR INSERT TO authenticated WITH CHECK (
    id = auth.uid()
    AND is_platform_admin = FALSE
    AND is_suspended = FALSE
  );

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE TO authenticated USING (
    id = auth.uid() AND NOT private.am_i_suspended()
  )
  WITH CHECK (
    id = auth.uid() AND NOT private.am_i_suspended()
  );

-- User Settings RLS
DROP POLICY IF EXISTS "user_settings_owner_all" ON public.user_settings;
CREATE POLICY "user_settings_owner_all" ON public.user_settings
  FOR ALL TO authenticated USING (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  )
  WITH CHECK (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  );

-- Invitations RLS (suporta inviter_id e creator_id)
DROP POLICY IF EXISTS "invitations_creator_all" ON public.invitations;
DROP POLICY IF EXISTS "invitations_creator_select" ON public.invitations;
CREATE POLICY "invitations_creator_select" ON public.invitations
  FOR SELECT TO authenticated USING (
    COALESCE(inviter_id, creator_id) = auth.uid()
    AND NOT private.am_i_suspended()
  );

DROP POLICY IF EXISTS "invitations_creator_insert" ON public.invitations;
CREATE POLICY "invitations_creator_insert" ON public.invitations
  FOR INSERT TO authenticated WITH CHECK (
    COALESCE(inviter_id, creator_id) = auth.uid()
    AND (inviter_id IS NULL OR inviter_id = auth.uid())
    AND (creator_id IS NULL OR creator_id = auth.uid())
    AND NOT private.am_i_suspended()
    AND expires_at > NOW()
    AND uses_count = 0
    AND revoked_at IS NULL
  );

DROP POLICY IF EXISTS "invitations_creator_update" ON public.invitations;
CREATE POLICY "invitations_creator_update" ON public.invitations
  FOR UPDATE TO authenticated USING (
    COALESCE(inviter_id, creator_id) = auth.uid()
    AND NOT private.am_i_suspended()
  )
  WITH CHECK (
    COALESCE(inviter_id, creator_id) = auth.uid()
    AND NOT private.am_i_suspended()
  );

-- Contact Requests RLS
DROP POLICY IF EXISTS "contact_requests_participants_select" ON public.contact_requests;
CREATE POLICY "contact_requests_participants_select" ON public.contact_requests
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND (initiator_id = auth.uid() OR recipient_id = auth.uid())
  );

-- Contacts RLS
DROP POLICY IF EXISTS "contacts_owner_select" ON public.contacts;
CREATE POLICY "contacts_owner_select" ON public.contacts
  FOR SELECT TO authenticated USING (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  );

DROP POLICY IF EXISTS "contacts_owner_update" ON public.contacts;
CREATE POLICY "contacts_owner_update" ON public.contacts
  FOR UPDATE TO authenticated USING (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  )
  WITH CHECK (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  );

-- Blocked Users RLS
DROP POLICY IF EXISTS "blocked_users_owner_all" ON public.blocked_users;
DROP POLICY IF EXISTS "blocked_users_owner_insert" ON public.blocked_users;
DROP POLICY IF EXISTS "blocked_users_owner_delete" ON public.blocked_users;
DROP POLICY IF EXISTS "blocked_users_owner_select" ON public.blocked_users;
CREATE POLICY "blocked_users_owner_select" ON public.blocked_users
  FOR SELECT TO authenticated USING (
    blocker_id = auth.uid() AND NOT private.am_i_suspended()
  );

-- Conversations & Members RLS
DROP POLICY IF EXISTS "conversations_member_select" ON public.conversations;
CREATE POLICY "conversations_member_select" ON public.conversations
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND private.am_i_conversation_member(id)
  );

DROP POLICY IF EXISTS "conversation_members_select" ON public.conversation_members;
CREATE POLICY "conversation_members_select" ON public.conversation_members
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND private.am_i_conversation_member(conversation_id)
  );

DROP POLICY IF EXISTS "conversation_members_update_own" ON public.conversation_members;
CREATE POLICY "conversation_members_update_own" ON public.conversation_members
  FOR UPDATE TO authenticated USING (
    user_id = auth.uid()
    AND NOT private.am_i_suspended()
    AND private.am_i_conversation_member(conversation_id)
  )
  WITH CHECK (
    user_id = auth.uid()
    AND NOT private.am_i_suspended()
    AND private.am_i_conversation_member(conversation_id)
  );

-- Messages RLS
DROP POLICY IF EXISTS "messages_participant_select" ON public.messages;
CREATE POLICY "messages_participant_select" ON public.messages
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND private.am_i_conversation_member(conversation_id)
  );

DROP POLICY IF EXISTS "messages_participant_insert" ON public.messages;
CREATE POLICY "messages_participant_insert" ON public.messages
  FOR INSERT TO authenticated WITH CHECK (
    sender_id = auth.uid()
    AND message_type <> 'system'
    AND NOT private.am_i_suspended()
    AND private.am_i_conversation_member(conversation_id)
    AND (
      reply_to_message_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.messages rm
        WHERE rm.id = reply_to_message_id AND rm.conversation_id = messages.conversation_id
      )
    )
    AND (
      forwarded_from_message_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.messages fm
        WHERE fm.id = forwarded_from_message_id AND private.am_i_conversation_member(fm.conversation_id)
      )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.conversation_members cm_other
      JOIN public.conversations c ON c.id = cm_other.conversation_id
      WHERE cm_other.conversation_id = messages.conversation_id
        AND cm_other.user_id <> auth.uid()
        AND c.kind = 'direct'
        AND private.am_i_blocked_with(cm_other.user_id)
    )
  );

DROP POLICY IF EXISTS "messages_sender_update" ON public.messages;
CREATE POLICY "messages_sender_update" ON public.messages
  FOR UPDATE TO authenticated USING (
    sender_id = auth.uid()
    AND NOT private.am_i_suspended()
    AND private.am_i_conversation_member(conversation_id)
  )
  WITH CHECK (
    sender_id = auth.uid()
    AND NOT private.am_i_suspended()
    AND private.am_i_conversation_member(conversation_id)
    AND (
      deleted_at IS NOT NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public.conversation_members cm_other
        JOIN public.conversations c ON c.id = cm_other.conversation_id
        WHERE cm_other.conversation_id = messages.conversation_id
          AND cm_other.user_id <> auth.uid()
          AND c.kind = 'direct'
          AND private.am_i_blocked_with(cm_other.user_id)
      )
    )
  );

-- Attachments RLS
DROP POLICY IF EXISTS "attachments_participant_select" ON public.message_attachments;
CREATE POLICY "attachments_participant_select" ON public.message_attachments
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_attachments.message_id
        AND private.am_i_conversation_member(m.conversation_id)
    )
  );

DROP POLICY IF EXISTS "attachments_sender_insert" ON public.message_attachments;
CREATE POLICY "attachments_sender_insert" ON public.message_attachments
  FOR INSERT TO authenticated WITH CHECK (
    uploader_id = auth.uid()
    AND NOT private.am_i_suspended()
    AND storage_path NOT LIKE '%..%'
    AND private.try_uuid(split_part(storage_path, '/', 3)) = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_attachments.message_id
        AND m.sender_id = auth.uid()
        AND m.deleted_at IS NULL
        AND private.am_i_conversation_member(m.conversation_id)
        AND private.try_uuid(split_part(message_attachments.storage_path, '/', 2)) = m.conversation_id
        AND NOT EXISTS (
          SELECT 1
          FROM public.conversation_members cm_other
          JOIN public.conversations c ON c.id = cm_other.conversation_id
          WHERE cm_other.conversation_id = m.conversation_id
            AND cm_other.user_id <> auth.uid()
            AND c.kind = 'direct'
            AND private.am_i_blocked_with(cm_other.user_id)
        )
    )
  );

-- Reactions RLS
DROP POLICY IF EXISTS "reactions_participant_select" ON public.message_reactions;
CREATE POLICY "reactions_participant_select" ON public.message_reactions
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_reactions.message_id
        AND private.am_i_conversation_member(m.conversation_id)
    )
  );

DROP POLICY IF EXISTS "reactions_own_write" ON public.message_reactions;
CREATE POLICY "reactions_own_write" ON public.message_reactions
  FOR ALL TO authenticated USING (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  )
  WITH CHECK (
    user_id = auth.uid()
    AND NOT private.am_i_suspended()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_reactions.message_id
        AND m.deleted_at IS NULL
        AND private.am_i_conversation_member(m.conversation_id)
    )
  );

-- Receipts RLS (com validação estrita de pertença à conversa)
DROP POLICY IF EXISTS "receipts_participant_select" ON public.message_receipts;
CREATE POLICY "receipts_participant_select" ON public.message_receipts
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_receipts.message_id
        AND private.am_i_conversation_member(m.conversation_id)
    )
  );

DROP POLICY IF EXISTS "receipts_own_write" ON public.message_receipts;
CREATE POLICY "receipts_own_write" ON public.message_receipts
  FOR ALL TO authenticated USING (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  )
  WITH CHECK (
    user_id = auth.uid()
    AND NOT private.am_i_suspended()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_receipts.message_id
        AND private.am_i_conversation_member(m.conversation_id)
    )
  );

-- Notifications RLS
DROP POLICY IF EXISTS "notifications_owner_all" ON public.notifications;
DROP POLICY IF EXISTS "notifications_owner_select" ON public.notifications;
CREATE POLICY "notifications_owner_select" ON public.notifications
  FOR SELECT TO authenticated USING (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  );

DROP POLICY IF EXISTS "notifications_owner_update" ON public.notifications;
CREATE POLICY "notifications_owner_update" ON public.notifications
  FOR UPDATE TO authenticated USING (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  )
  WITH CHECK (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  );

DROP POLICY IF EXISTS "notifications_owner_delete" ON public.notifications;
CREATE POLICY "notifications_owner_delete" ON public.notifications
  FOR DELETE TO authenticated USING (
    user_id = auth.uid() AND NOT private.am_i_suspended()
  );

-- =============================================================================
-- 9. TRIGGER ÚNICO DE CRIAÇÃO AUTOMÁTICA DE PERFIL EM auth.users
-- =============================================================================
CREATE OR REPLACE FUNCTION private.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_raw_username TEXT;
  v_username TEXT;
  v_candidate TEXT;
  v_full_name TEXT;
  v_avatar_url TEXT;
  v_free_plan_id UUID;
  v_attempt INTEGER := 0;
  v_has_sub BOOLEAN := FALSE;
  v_plans_ok BOOLEAN := FALSE;
  v_subs_ok BOOLEAN := FALSE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = NEW.id) THEN
    v_raw_username := NULLIF(pg_catalog.btrim(COALESCE(NEW.raw_user_meta_data->>'username', '')), '');
    v_username := lower(regexp_replace(
      COALESCE(v_raw_username, 'user_' || substr(replace(NEW.id::text, '-', ''), 1, 8)),
      '[^a-z0-9_]',
      '_',
      'g'
    ));
    v_username := substr(v_username, 1, 30);

    IF char_length(v_username) < 3 OR v_username ~ '^_+$' THEN
      v_username := 'user_' || substr(replace(NEW.id::text, '-', ''), 1, 8);
    END IF;

    v_candidate := v_username;
    WHILE EXISTS (SELECT 1 FROM public.profiles p WHERE p.username = v_candidate) LOOP
      v_attempt := v_attempt + 1;
      IF v_attempt = 1 THEN
        v_candidate := substr(v_username, 1, 21) || '_' || substr(replace(NEW.id::text, '-', ''), 1, 8);
      ELSIF v_attempt <= 5 THEN
        v_candidate := substr(v_username, 1, 20) || '_' || substr(md5(NEW.id::text || ':' || v_attempt::text || ':' || clock_timestamp()::text), 1, 9);
      ELSE
        v_candidate := 'u_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16);
      END IF;
    END LOOP;

    v_full_name := substr(
      COALESCE(NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data->>'full_name'), ''), v_candidate),
      1,
      80
    );
    v_avatar_url := NULLIF(pg_catalog.btrim(COALESCE(NEW.raw_user_meta_data->>'avatar_url', '')), '');
    IF v_avatar_url IS NOT NULL AND (
      v_avatar_url LIKE '%..%'
      OR v_avatar_url !~* ('^tobe-avatars/' || NEW.id::text || '/[^/\\]+$')
    ) THEN
      v_avatar_url := NULL;
    END IF;

    INSERT INTO public.profiles (id, username, full_name, avatar_url)
    VALUES (NEW.id, v_candidate, v_full_name, v_avatar_url)
    ON CONFLICT (id) DO NOTHING;
  END IF;

  INSERT INTO public.user_settings (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  -- Verificação explícita da estrutura de plans/subscriptions; falhas secundárias nunca bloqueiam o registo
  SELECT (
    SELECT count(*) = 2
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'plans'
      AND c.column_name IN ('id', 'code')
  ) INTO v_plans_ok;

  SELECT (
    SELECT count(*) = 4
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'subscriptions'
      AND c.column_name IN ('user_id', 'plan_id', 'provider', 'status')
  ) INTO v_subs_ok;

  IF COALESCE(v_plans_ok, FALSE) AND COALESCE(v_subs_ok, FALSE) THEN
    BEGIN
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.subscriptions WHERE user_id = $1)'
      INTO v_has_sub
      USING NEW.id;

      IF NOT COALESCE(v_has_sub, FALSE) THEN
        EXECUTE 'SELECT id FROM public.plans WHERE code = ''FREE'' LIMIT 1' INTO v_free_plan_id;
        IF v_free_plan_id IS NOT NULL THEN
          EXECUTE '
            INSERT INTO public.subscriptions (user_id, plan_id, provider, status)
            VALUES ($1, $2, ''none'', ''active'')
          ' USING NEW.id, v_free_plan_id;
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'handle_new_user: atribuição opcional de subscrição FREE ignorada para utilizador %: %', NEW.id, SQLERRM;
    END;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.handle_new_user() FROM PUBLIC, anon, authenticated;

-- Remover apenas os triggers específicos da TOBE de criação de perfil (sem pesquisas genéricas por regex/conteúdo),
-- preservando quaisquer outros triggers externos em auth.users.
DROP TRIGGER IF EXISTS on_auth_user_created_tobe ON auth.users;
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

DO $$
DECLARE
  v_trig RECORD;
BEGIN
  FOR v_trig IN
    SELECT t.tgname, n.nspname AS fn_schema, p.proname AS fn_name
    FROM pg_trigger t
    JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE t.tgrelid = 'auth.users'::regclass
      AND NOT t.tgisinternal
    ORDER BY t.tgname
  LOOP
    IF (v_trig.fn_schema IN ('public', 'private') AND v_trig.fn_name = 'handle_new_user')
       OR v_trig.tgname IN ('on_auth_user_created_tobe', 'on_auth_user_created') THEN
      RAISE NOTICE 'Removendo trigger TOBE específico em auth.users: % (%.%)',
        v_trig.tgname, v_trig.fn_schema, v_trig.fn_name;
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON auth.users', v_trig.tgname);
    ELSE
      RAISE NOTICE 'Preservando trigger externo em auth.users: % (%.%)',
        v_trig.tgname, v_trig.fn_schema, v_trig.fn_name;
    END IF;
  END LOOP;
END;
$$;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.handle_new_user();

-- =============================================================================
-- 10. RPCs TRANSACIONAIS ENDURECIDAS (inviter_id + creator_id + invitee_email)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.get_invitation_preview(p_token_hash TEXT)
RETURNS TABLE (
  invitation_id UUID,
  label TEXT,
  expires_at TIMESTAMPTZ,
  inviter_full_name TEXT,
  inviter_username TEXT,
  inviter_avatar_url TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_inv public.invitations%ROWTYPE;
  v_inv_json JSONB;
  v_inviter_id UUID;
  v_invitee_id UUID;
  v_invitee_email TEXT;
  v_caller_email TEXT;
  v_inv_status TEXT;
  v_inviter_full_name TEXT;
  v_inviter_username TEXT;
  v_inviter_avatar_url TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Token de convite inválido.';
  END IF;

  SELECT * INTO v_inv FROM public.invitations WHERE token_hash = p_token_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Convite não encontrado.';
  END IF;

  v_inv_json := pg_catalog.to_jsonb(v_inv);
  v_inviter_id := COALESCE(v_inv.inviter_id, v_inv.creator_id);
  v_invitee_id := NULLIF(pg_catalog.btrim(COALESCE(v_inv_json->>'invitee_id', '')), '')::UUID;
  v_invitee_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(v_inv_json->>'invitee_email', ''))), '');
  v_inv_status := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_inv_json->>'status', '')));

  IF v_inviter_id IS NULL THEN
    RAISE EXCEPTION 'Convite inválido.';
  END IF;
  IF v_inv.revoked_at IS NOT NULL OR v_inv_status IN ('revoked', 'cancelled') THEN
    RAISE EXCEPTION 'Convite cancelado.';
  END IF;
  IF v_inv.expires_at IS NOT NULL AND v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Convite expirado.';
  END IF;
  IF COALESCE(v_inv.uses_count, 0) >= COALESCE(v_inv.max_uses, 1) THEN
    RAISE EXCEPTION 'Convite já utilizado.';
  END IF;
  IF v_invitee_id IS NOT NULL AND v_invitee_id <> v_uid THEN
    RAISE EXCEPTION 'Este convite destina-se a outro utilizador.';
  END IF;

  IF v_invitee_email IS NOT NULL THEN
    v_caller_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(auth.jwt()->>'email', ''))), '');
    IF v_caller_email IS NULL AND pg_catalog.to_regclass('auth.users') IS NOT NULL THEN
      EXECUTE 'SELECT NULLIF(pg_catalog.lower(pg_catalog.btrim(u.email)), '''') FROM auth.users AS u WHERE u.id = $1'
      INTO v_caller_email
      USING v_uid;
    END IF;
    IF v_caller_email IS NULL OR v_caller_email <> v_invitee_email THEN
      RAISE EXCEPTION 'Este convite destina-se a outro utilizador.';
    END IF;
  END IF;

  IF v_inviter_id = v_uid THEN
    RAISE EXCEPTION 'Não pode aceitar o seu próprio convite.';
  END IF;
  IF private.is_user_suspended(v_inviter_id) THEN
    RAISE EXCEPTION 'Convite indisponível.';
  END IF;
  IF private.is_blocked_between(v_inviter_id, v_uid) THEN
    RAISE EXCEPTION 'Ligação bloqueada entre utilizadores.';
  END IF;
  IF private.are_contacts(v_inviter_id, v_uid) THEN
    RAISE EXCEPTION 'Estes utilizadores já são contactos.';
  END IF;

  SELECT
    COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'Utilizador'),
    COALESCE(p.username, 'utilizador'),
    p.avatar_url
  INTO v_inviter_full_name, v_inviter_username, v_inviter_avatar_url
  FROM public.profiles AS p
  WHERE p.id = v_inviter_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Convite indisponível.';
  END IF;

  RETURN QUERY
  SELECT
    v_inv.id,
    COALESCE(v_inv.label, '')::TEXT,
    v_inv.expires_at,
    v_inviter_full_name::TEXT,
    v_inviter_username::TEXT,
    v_inviter_avatar_url::TEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_invitation_recipient(p_token_hash TEXT, p_decision TEXT DEFAULT 'accept')
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_invite public.invitations%ROWTYPE;
  v_inv_json JSONB;
  v_inviter_id UUID;
  v_invitee_id UUID;
  v_invitee_email TEXT;
  v_caller_email TEXT;
  v_inv_status TEXT;
  v_req_id UUID;
  v_next_state TEXT;
  v_existing_state TEXT;
  v_recipient_name TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF p_decision NOT IN ('accept', 'reject') THEN
    RAISE EXCEPTION 'Decisão inválida.';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Token de convite inválido.';
  END IF;

  SELECT * INTO v_invite
  FROM public.invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Convite não encontrado.';
  END IF;

  v_inv_json := pg_catalog.to_jsonb(v_invite);
  v_inviter_id := COALESCE(v_invite.inviter_id, v_invite.creator_id);
  v_invitee_id := NULLIF(pg_catalog.btrim(COALESCE(v_inv_json->>'invitee_id', '')), '')::UUID;
  v_invitee_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(v_inv_json->>'invitee_email', ''))), '');
  v_inv_status := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_inv_json->>'status', '')));

  IF v_inviter_id IS NULL THEN
    RAISE EXCEPTION 'Convite inválido.';
  END IF;
  IF v_invite.revoked_at IS NOT NULL OR v_inv_status IN ('revoked', 'cancelled') THEN
    RAISE EXCEPTION 'Convite cancelado.';
  END IF;
  IF v_invite.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Convite expirado.';
  END IF;
  IF v_invite.uses_count >= v_invite.max_uses THEN
    RAISE EXCEPTION 'Convite já utilizado.';
  END IF;
  IF v_invitee_id IS NOT NULL AND v_invitee_id <> v_uid THEN
    RAISE EXCEPTION 'Este convite destina-se a outro utilizador.';
  END IF;

  IF v_invitee_email IS NOT NULL THEN
    v_caller_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(auth.jwt()->>'email', ''))), '');
    IF v_caller_email IS NULL AND pg_catalog.to_regclass('auth.users') IS NOT NULL THEN
      EXECUTE 'SELECT NULLIF(pg_catalog.lower(pg_catalog.btrim(u.email)), '''') FROM auth.users AS u WHERE u.id = $1'
      INTO v_caller_email
      USING v_uid;
    END IF;
    IF v_caller_email IS NULL OR v_caller_email <> v_invitee_email THEN
      RAISE EXCEPTION 'Este convite destina-se a outro utilizador.';
    END IF;
  END IF;

  IF v_inviter_id = v_uid THEN
    RAISE EXCEPTION 'Não é possível autoaprovar o próprio convite.';
  END IF;
  IF private.is_user_suspended(v_inviter_id) THEN
    RAISE EXCEPTION 'Convite indisponível.';
  END IF;
  IF private.is_blocked_between(v_inviter_id, v_uid) THEN
    RAISE EXCEPTION 'Ligação bloqueada entre utilizadores.';
  END IF;
  IF private.are_contacts(v_inviter_id, v_uid) THEN
    RAISE EXCEPTION 'Contacto já estabelecido.';
  END IF;

  SELECT state INTO v_existing_state
  FROM public.contact_requests
  WHERE LEAST(initiator_id, recipient_id) = LEAST(v_inviter_id, v_uid)
    AND GREATEST(initiator_id, recipient_id) = GREATEST(v_inviter_id, v_uid)
    AND state IN ('pending_recipient', 'pending_initiator', 'accepted')
  LIMIT 1;

  IF v_existing_state IS NOT NULL THEN
    RAISE EXCEPTION 'Já existe um pedido de ligação ativo entre os dois utilizadores.';
  END IF;

  IF p_decision = 'reject' AND EXISTS (
    SELECT 1 FROM public.contact_requests
    WHERE invitation_id = v_invite.id
      AND recipient_id = v_uid
      AND state = 'rejected'
  ) THEN
    RAISE EXCEPTION 'Já respondeu a este convite.';
  END IF;

  v_next_state := CASE WHEN p_decision = 'reject' THEN 'rejected' ELSE 'pending_initiator' END;

  INSERT INTO public.contact_requests (invitation_id, initiator_id, recipient_id, state, recipient_responded_at)
  VALUES (v_invite.id, v_inviter_id, v_uid, v_next_state, NOW())
  RETURNING id INTO v_req_id;

  IF v_next_state = 'pending_initiator' THEN
    UPDATE public.invitations
    SET uses_count = uses_count + 1,
        status = CASE WHEN uses_count + 1 >= max_uses THEN 'used' ELSE status END
    WHERE id = v_invite.id
      AND uses_count < max_uses;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Convite já utilizado.';
    END IF;

    SELECT COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'O destinatário')
    INTO v_recipient_name
    FROM public.profiles AS p
    WHERE p.id = v_uid;

    INSERT INTO public.notifications (user_id, kind, title, body, reference_id)
    VALUES (
      v_inviter_id,
      'contact_request',
      'Confirmação de convite pendente',
      COALESCE(v_recipient_name, 'O destinatário') || ' aceitou o seu convite e aguarda a sua aprovação final.',
      v_req_id
    );
  END IF;

  RETURN v_req_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_invitation_initiator(p_request_id UUID, p_approve BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_req public.contact_requests%ROWTYPE;
  v_pair_key TEXT;
  v_conv_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;

  SELECT * INTO v_req
  FROM public.contact_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado.';
  END IF;
  IF v_req.initiator_id <> v_uid THEN
    RAISE EXCEPTION 'Apenas o criador do convite pode confirmar.';
  END IF;
  IF v_req.state <> 'pending_initiator' THEN
    RAISE EXCEPTION 'Estado de pedido inválido.';
  END IF;
  IF private.is_user_suspended(v_req.recipient_id) THEN
    RAISE EXCEPTION 'Conta de destino indisponível.';
  END IF;
  IF private.is_blocked_between(v_req.initiator_id, v_req.recipient_id) THEN
    RAISE EXCEPTION 'Ligação bloqueada.';
  END IF;

  IF NOT p_approve THEN
    UPDATE public.contact_requests
    SET state = 'rejected', initiator_responded_at = NOW()
    WHERE id = v_req.id;
    RETURN 'rejected';
  END IF;

  UPDATE public.contact_requests
  SET state = 'accepted', initiator_responded_at = NOW()
  WHERE id = v_req.id;

  INSERT INTO public.contacts (user_id, contact_user_id)
  VALUES (v_req.initiator_id, v_req.recipient_id),
         (v_req.recipient_id, v_req.initiator_id)
  ON CONFLICT DO NOTHING;

  v_pair_key := LEAST(v_req.initiator_id::text, v_req.recipient_id::text)
             || ':'
             || GREATEST(v_req.initiator_id::text, v_req.recipient_id::text);

  INSERT INTO public.conversations (kind, direct_pair_key)
  VALUES ('direct', v_pair_key)
  ON CONFLICT (direct_pair_key) DO UPDATE SET updated_at = NOW()
  RETURNING id INTO v_conv_id;

  INSERT INTO public.conversation_members (conversation_id, user_id, role)
  VALUES (v_conv_id, v_req.initiator_id, 'member'),
         (v_conv_id, v_req.recipient_id, 'member')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.notifications (user_id, kind, title, body, reference_id)
  VALUES (
    v_req.recipient_id,
    'invite_accepted',
    'Ligação confirmada',
    'A sua ligação mútua foi aprovada. Já pode iniciar conversa.',
    v_conv_id
  );

  RETURN 'accepted';
END;
$$;

CREATE OR REPLACE FUNCTION public.block_user_tx(p_blocked_id UUID, p_reason TEXT DEFAULT '')
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF p_blocked_id IS NULL OR p_blocked_id = v_uid THEN
    RAISE EXCEPTION 'Não pode bloquear a própria conta.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_blocked_id) THEN
    RAISE EXCEPTION 'Utilizador não encontrado.';
  END IF;

  INSERT INTO public.blocked_users (blocker_id, blocked_id, reason)
  VALUES (v_uid, p_blocked_id, substr(COALESCE(p_reason, ''), 1, 500))
  ON CONFLICT (blocker_id, blocked_id) DO NOTHING;

  DELETE FROM public.contacts
  WHERE (user_id = v_uid AND contact_user_id = p_blocked_id)
     OR (user_id = p_blocked_id AND contact_user_id = v_uid);

  UPDATE public.contact_requests
  SET state = 'blocked', updated_at = NOW()
  WHERE ((initiator_id = v_uid AND recipient_id = p_blocked_id)
      OR (initiator_id = p_blocked_id AND recipient_id = v_uid))
    AND state IN ('pending_recipient', 'pending_initiator', 'accepted');
END;
$$;

CREATE OR REPLACE FUNCTION public.unblock_user_tx(p_blocked_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF p_blocked_id IS NULL OR p_blocked_id = v_uid THEN
    RAISE EXCEPTION 'Utilizador inválido.';
  END IF;

  DELETE FROM public.blocked_users
  WHERE blocker_id = v_uid
    AND blocked_id = p_blocked_id;

  IF NOT private.is_blocked_between(v_uid, p_blocked_id) THEN
    UPDATE public.contact_requests
    SET state = 'revoked', updated_at = NOW()
    WHERE ((initiator_id = v_uid AND recipient_id = p_blocked_id)
        OR (initiator_id = p_blocked_id AND recipient_id = v_uid))
      AND state = 'blocked';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_contact_tx(p_contact_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF p_contact_user_id IS NULL OR p_contact_user_id = v_uid THEN
    RAISE EXCEPTION 'Contacto inválido.';
  END IF;

  DELETE FROM public.contacts
  WHERE (user_id = v_uid AND contact_user_id = p_contact_user_id)
     OR (user_id = p_contact_user_id AND contact_user_id = v_uid);

  UPDATE public.contact_requests
  SET state = 'revoked', updated_at = NOW()
  WHERE ((initiator_id = v_uid AND recipient_id = p_contact_user_id)
      OR (initiator_id = p_contact_user_id AND recipient_id = v_uid))
    AND state = 'accepted';
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_invitation_tx(p_invitation_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;

  UPDATE public.invitations
  SET revoked_at = NOW(),
      status = 'revoked'
  WHERE id = p_invitation_id
    AND COALESCE(inviter_id, creator_id) = v_uid
    AND revoked_at IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_contact_requests()
RETURNS TABLE (
  id UUID,
  invitation_id UUID,
  initiator_id UUID,
  recipient_id UUID,
  state TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  peer_id UUID,
  peer_full_name TEXT,
  peer_username TEXT,
  peer_avatar_url TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;

  RETURN QUERY
  SELECT
    cr.id,
    cr.invitation_id,
    cr.initiator_id,
    cr.recipient_id,
    cr.state,
    cr.created_at,
    cr.updated_at,
    p.id AS peer_id,
    COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'Utilizador')::TEXT AS peer_full_name,
    COALESCE(p.username, 'utilizador')::TEXT AS peer_username,
    p.avatar_url AS peer_avatar_url
  FROM public.contact_requests cr
  JOIN public.profiles p
    ON p.id = CASE WHEN cr.initiator_id = v_uid THEN cr.recipient_id ELSE cr.initiator_id END
  WHERE cr.initiator_id = v_uid OR cr.recipient_id = v_uid
  ORDER BY cr.updated_at DESC
  LIMIT 100;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_blocked_users()
RETURNS TABLE (
  user_id UUID,
  full_name TEXT,
  username TEXT,
  avatar_url TEXT,
  reason TEXT,
  blocked_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;

  RETURN QUERY
  SELECT
    bu.blocked_id AS user_id,
    p.full_name,
    p.username,
    p.avatar_url,
    bu.reason,
    bu.created_at AS blocked_at
  FROM public.blocked_users bu
  JOIN public.profiles p ON p.id = bu.blocked_id
  WHERE bu.blocker_id = v_uid
  ORDER BY bu.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_conversation_read_tx(p_conversation_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := NOW();
  v_show_receipts BOOLEAN := TRUE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF NOT private.is_conversation_member(p_conversation_id, v_uid) THEN
    RAISE EXCEPTION 'Não pertence a esta conversa.';
  END IF;

  UPDATE public.conversation_members
  SET last_read_at = v_now
  WHERE conversation_id = p_conversation_id
    AND user_id = v_uid;

  SELECT COALESCE(us.show_read_receipts, TRUE)
  INTO v_show_receipts
  FROM public.user_settings us
  WHERE us.user_id = v_uid;

  IF COALESCE(v_show_receipts, TRUE) THEN
    INSERT INTO public.message_receipts (message_id, user_id, status, delivered_at, read_at, updated_at)
    SELECT m.id, v_uid, 'read', v_now, v_now, v_now
    FROM public.messages m
    WHERE m.conversation_id = p_conversation_id
      AND m.sender_id <> v_uid
      AND m.deleted_at IS NULL
    ON CONFLICT (message_id, user_id) DO UPDATE
    SET status = 'read',
        read_at = COALESCE(public.message_receipts.read_at, v_now),
        delivered_at = COALESCE(public.message_receipts.delivered_at, v_now),
        updated_at = v_now;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_notifications_read_tx(p_notification_ids UUID[] DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;

  IF p_notification_ids IS NULL THEN
    UPDATE public.notifications
    SET is_read = TRUE
    WHERE user_id = v_uid AND is_read = FALSE;
  ELSE
    UPDATE public.notifications
    SET is_read = TRUE
    WHERE user_id = v_uid AND id = ANY(p_notification_ids) AND is_read = FALSE;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.get_invitation_preview(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_invitation_recipient(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_invitation_initiator(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.block_user_tx(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unblock_user_tx(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.remove_contact_tx(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_invitation_tx(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_contact_requests() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_blocked_users() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_conversation_read_tx(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_notifications_read_tx(UUID[]) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_invitation_preview(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_invitation_recipient(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_invitation_initiator(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.block_user_tx(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unblock_user_tx(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_contact_tx(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_invitation_tx(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_contact_requests() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_blocked_users() TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_conversation_read_tx(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_notifications_read_tx(UUID[]) TO authenticated;

-- =============================================================================
-- 11. LIMPEZA SEGURA DE FUNÇÕES INTERNAS LEGADAS NO SCHEMA PUBLIC
-- =============================================================================
DO $$
DECLARE
  fn TEXT;
  legacy_internal_fns TEXT[] := ARRAY[
    'public.try_uuid(text)',
    'public.is_user_suspended(uuid)',
    'public.is_blocked_between(uuid, uuid)',
    'public.are_contacts(uuid, uuid)',
    'public.is_conversation_member(uuid, uuid)',
    'public.shares_conversation(uuid, uuid)',
    'public.set_updated_at()',
    'public.protect_profile_immutable_columns()',
    'public.protect_invitation_immutable_columns()',
    'public.protect_contact_immutable_columns()',
    'public.sync_contact_symmetric_delete()',
    'public.protect_conversation_member_immutable_columns()',
    'public.protect_message_immutable_columns()',
    'public.update_conversation_last_message()',
    'public.validate_message_attachment()',
    'public.handle_new_user()'
  ];
BEGIN
  FOREACH fn IN ARRAY legacy_internal_fns LOOP
    IF to_regprocedure(fn) IS NOT NULL THEN
      BEGIN
        EXECUTE format('DROP FUNCTION %s', fn);
      EXCEPTION WHEN dependent_objects_still_exist THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', fn);
      END;
    END IF;
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
