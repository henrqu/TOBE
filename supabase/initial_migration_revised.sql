-- =============================================================================
-- TOBE — Migração SQL Inicial Revista e Endurecida (Supabase / PostgreSQL)
-- Compatível com execução direta no Supabase SQL Editor (100% idempotente,
-- segura para primeira execução, reexecuções e atualização sobre 0001–0009).
--
-- Tabelas incluídas:
--   1. profiles
--   2. invitations
--   3. contact_requests
--   4. contacts
--   5. blocked_users
--   6. conversations
--   7. conversation_members
--   8. messages
--   9. message_attachments
--  10. notifications
--
-- Política explícita de bloqueio (histórico vs novas ações):
--   - Após bloqueio entre dois utilizadores numa conversa direta:
--     1) Os contactos mútuos são removidos simetricamente e pedidos ativos
--        transitam para 'blocked' via block_user_tx().
--     2) Ficam BLOQUEADOS: envio de novas mensagens, edição/fixação de mensagens,
--        inserção em message_attachments, uploads para tobe-chat-media e leitura
--        de tobe-status-media.
--     3) Ficam PRESERVADOS em leitura (SELECT) apenas para os membros da conversa
--        (se não suspensos): o histórico de mensagens e anexos anteriores ao
--        bloqueio, tanto em public.messages / public.message_attachments como no
--        bucket privado tobe-chat-media.
--     4) O desbloqueio ocorre apenas via unblock_user_tx() e NÃO restaura
--        contactos automaticamente (exige novo convite com aprovação mútua).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============================================================================
-- SCHEMA PRIVADO PARA FUNÇÕES INTERNAS E TRIGGERS (não exposto via PostgREST)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO authenticated;

-- -----------------------------------------------------------------------------
-- Helper interno: atualização automática de updated_at
-- -----------------------------------------------------------------------------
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

-- =============================================================================
-- 1. PROFILES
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
  CONSTRAINT profiles_full_name_len CHECK (char_length(trim(full_name)) BETWEEN 1 AND 80),
  CONSTRAINT profiles_bio_len CHECK (char_length(bio) <= 500),
  CONSTRAINT profiles_status_len CHECK (char_length(status_text) <= 120)
);

-- Idempotência / atualização segura sobre versões anteriores (0001)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_bio_len'
  ) THEN
    UPDATE public.profiles SET bio = '' WHERE bio IS NULL;
    ALTER TABLE public.profiles
      ALTER COLUMN bio SET DEFAULT '',
      ALTER COLUMN bio SET NOT NULL,
      ADD CONSTRAINT profiles_bio_len CHECK (char_length(bio) <= 500);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_status_len'
  ) THEN
    UPDATE public.profiles SET status_text = 'Disponível' WHERE status_text IS NULL;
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
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.is_platform_admin IS DISTINCT FROM OLD.is_platform_admin
       OR NEW.is_suspended IS DISTINCT FROM OLD.is_suspended THEN
      RAISE EXCEPTION 'Operação não autorizada sobre campos protegidos do perfil.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.protect_profile_immutable_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_profiles_protect_immutable ON public.profiles;
CREATE TRIGGER trg_profiles_protect_immutable
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.protect_profile_immutable_columns();

-- =============================================================================
-- 2. INVITATIONS (apenas hash SHA-256 armazenado, nunca o token em claro)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1 AND max_uses <= 10),
  uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count >= 0 AND uses_count <= max_uses),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT invitations_token_hash_sha256 CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT invitations_label_len CHECK (char_length(label) <= 100)
);

DO $$
BEGIN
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
    UPDATE public.invitations SET label = '' WHERE label IS NULL;
    ALTER TABLE public.invitations
      ALTER COLUMN label SET DEFAULT '',
      ALTER COLUMN label SET NOT NULL,
      ADD CONSTRAINT invitations_label_len CHECK (char_length(label) <= 100);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invitations'::regclass AND conname = 'invitations_uses_bounds'
  ) THEN
    ALTER TABLE public.invitations
      ADD CONSTRAINT invitations_uses_bounds CHECK (uses_count >= 0 AND uses_count <= max_uses);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_invitations_creator ON public.invitations(creator_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invitations_expires ON public.invitations(expires_at);

CREATE OR REPLACE FUNCTION private.protect_invitation_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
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
-- 3. CONTACT_REQUESTS (máquina de estados de aprovação mútua)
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

-- =============================================================================
-- 4. CONTACTS (estabelecido exclusivamente após aprovação mútua)
-- =============================================================================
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

-- =============================================================================
-- 5. BLOCKED_USERS (escrita exclusiva via block_user_tx / unblock_user_tx)
-- =============================================================================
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
-- 6. CONVERSATIONS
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

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.conversations'::regclass AND conname = 'conversations_direct_pair_required'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_direct_pair_required CHECK (kind <> 'direct' OR direct_pair_key IS NOT NULL);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_conversations_last_msg ON public.conversations(last_message_at DESC NULLS LAST);

DROP TRIGGER IF EXISTS trg_conversations_updated_at ON public.conversations;
CREATE TRIGGER trg_conversations_updated_at
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

-- =============================================================================
-- 7. CONVERSATION_MEMBERS (apenas is_muted, muted_until, last_read_at editáveis)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.conversation_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  is_muted BOOLEAN NOT NULL DEFAULT FALSE,
  muted_until TIMESTAMPTZ,
  last_read_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT conversation_members_unique UNIQUE (conversation_id, user_id)
);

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
      RAISE EXCEPTION 'Operação não autorizada: apenas preferências de leitura/silêncio podem ser alteradas.';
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

-- =============================================================================
-- 8. MESSAGES
-- =============================================================================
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

-- =============================================================================
-- 9. MESSAGE_ATTACHMENTS
-- =============================================================================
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT message_attachments_storage_path_format CHECK (
    storage_path NOT LIKE '%..%'
    AND storage_path ~* '^tobe-chat-media/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
  ),
  CONSTRAINT message_attachments_file_name_safe CHECK (
    char_length(trim(file_name)) BETWEEN 1 AND 255
    AND file_name NOT LIKE '%/%'
    AND file_name NOT LIKE '%\\%'
  ),
  CONSTRAINT message_attachments_mime_allowlist CHECK (
    mime_type IN (
      'image/jpeg', 'image/png', 'image/webp',
      'video/mp4', 'video/webm',
      'audio/webm', 'audio/mpeg', 'audio/ogg', 'audio/wav',
      'application/pdf', 'text/plain'
    )
  )
);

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

-- =============================================================================
-- 10. NOTIFICATIONS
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

CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications(user_id, is_read, created_at DESC);

-- =============================================================================
-- FUNÇÕES AUXILIARES INTERNAS (schema private, nunca expostas a anon/PUBLIC)
-- =============================================================================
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

CREATE OR REPLACE FUNCTION private.is_user_suspended(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT COALESCE((SELECT p.is_suspended FROM public.profiles p WHERE p.id = p_user_id), TRUE);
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

REVOKE ALL ON FUNCTION private.try_uuid(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_user_suspended(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_blocked_between(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.are_contacts(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_conversation_member(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.shares_conversation(UUID, UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION private.try_uuid(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_user_suspended(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_blocked_between(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.are_contacts(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_conversation_member(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.shares_conversation(UUID, UUID) TO authenticated;

-- Trigger de validação estrita de anexos (coerência entre mensagem, remetente, conversa e caminho Storage)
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

-- =============================================================================
-- PRIVILÉGIOS DE TABELA E COLUNA (defesa em profundidade com PostgREST)
-- =============================================================================
REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT INSERT (id, username, full_name, avatar_url, bio, status_text, identity_public_key) ON public.profiles TO authenticated;
GRANT UPDATE (username, full_name, avatar_url, bio, status_text, identity_public_key, last_seen_at) ON public.profiles TO authenticated;

REVOKE ALL ON public.invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.invitations TO authenticated;
GRANT INSERT (creator_id, token_hash, label, max_uses, expires_at) ON public.invitations TO authenticated;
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
GRANT UPDATE (is_muted, muted_until, last_read_at) ON public.conversation_members TO authenticated;

REVOKE ALL ON public.messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.messages TO authenticated;
GRANT INSERT (conversation_id, sender_id, message_type, body, encrypted_payload, reply_to_message_id, forwarded_from_message_id) ON public.messages TO authenticated;
GRANT UPDATE (body, encrypted_payload, is_pinned, edited_at, deleted_at) ON public.messages TO authenticated;

REVOKE ALL ON public.message_attachments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.message_attachments TO authenticated;
GRANT INSERT (message_id, uploader_id, storage_path, file_name, mime_type, file_size_bytes, duration_ms, width, height) ON public.message_attachments TO authenticated;

REVOKE ALL ON public.notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.notifications TO authenticated;
GRANT UPDATE (is_read) ON public.notifications TO authenticated;

-- =============================================================================
-- ROW LEVEL SECURITY (RLS) EM TODAS AS TABELAS PRIVADAS
-- =============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- 1. profiles: próprio, contactos mútuos ou membros de conversa partilhada (suspensos apenas leem o próprio registo)
DROP POLICY IF EXISTS "profiles_select_authorized" ON public.profiles;
CREATE POLICY "profiles_select_authorized" ON public.profiles
  FOR SELECT TO authenticated USING (
    id = auth.uid()
    OR (
      NOT private.is_user_suspended(auth.uid())
      AND (
        private.are_contacts(auth.uid(), id)
        OR private.shares_conversation(auth.uid(), id)
      )
    )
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
    id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  )
  WITH CHECK (
    id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  );

-- 2. invitations: apenas o criador (não suspenso) lê, cria ou revoga os seus convites
DROP POLICY IF EXISTS "invitations_creator_all" ON public.invitations;
DROP POLICY IF EXISTS "invitations_creator_select" ON public.invitations;
CREATE POLICY "invitations_creator_select" ON public.invitations
  FOR SELECT TO authenticated USING (
    creator_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  );

DROP POLICY IF EXISTS "invitations_creator_insert" ON public.invitations;
CREATE POLICY "invitations_creator_insert" ON public.invitations
  FOR INSERT TO authenticated WITH CHECK (
    creator_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
    AND expires_at > NOW()
    AND uses_count = 0
    AND revoked_at IS NULL
  );

DROP POLICY IF EXISTS "invitations_creator_update" ON public.invitations;
CREATE POLICY "invitations_creator_update" ON public.invitations
  FOR UPDATE TO authenticated USING (
    creator_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  )
  WITH CHECK (
    creator_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  );

-- 3. contact_requests: leitura por participantes não suspensos; escrita apenas via RPCs
DROP POLICY IF EXISTS "contact_requests_participants_select" ON public.contact_requests;
CREATE POLICY "contact_requests_participants_select" ON public.contact_requests
  FOR SELECT TO authenticated USING (
    NOT private.is_user_suspended(auth.uid())
    AND (initiator_id = auth.uid() OR recipient_id = auth.uid())
  );

-- 4. contacts: leitura e personalização (nickname/is_favorite) pelo próprio não suspenso
DROP POLICY IF EXISTS "contacts_owner_select" ON public.contacts;
CREATE POLICY "contacts_owner_select" ON public.contacts
  FOR SELECT TO authenticated USING (
    user_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  );

DROP POLICY IF EXISTS "contacts_owner_update" ON public.contacts;
CREATE POLICY "contacts_owner_update" ON public.contacts
  FOR UPDATE TO authenticated USING (
    user_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  )
  WITH CHECK (
    user_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  );

-- 5. blocked_users: leitura estritamente privada ao bloqueador; mutações apenas via block_user_tx / unblock_user_tx
DROP POLICY IF EXISTS "blocked_users_owner_all" ON public.blocked_users;
DROP POLICY IF EXISTS "blocked_users_owner_insert" ON public.blocked_users;
DROP POLICY IF EXISTS "blocked_users_owner_delete" ON public.blocked_users;
DROP POLICY IF EXISTS "blocked_users_owner_select" ON public.blocked_users;
CREATE POLICY "blocked_users_owner_select" ON public.blocked_users
  FOR SELECT TO authenticated USING (
    blocker_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  );

-- 6. conversations: apenas membros não suspensos
DROP POLICY IF EXISTS "conversations_member_select" ON public.conversations;
CREATE POLICY "conversations_member_select" ON public.conversations
  FOR SELECT TO authenticated USING (
    NOT private.is_user_suspended(auth.uid())
    AND private.is_conversation_member(id, auth.uid())
  );

-- 7. conversation_members: leitura por membros; atualização apenas de is_muted / muted_until / last_read_at
DROP POLICY IF EXISTS "conversation_members_select" ON public.conversation_members;
CREATE POLICY "conversation_members_select" ON public.conversation_members
  FOR SELECT TO authenticated USING (
    NOT private.is_user_suspended(auth.uid())
    AND private.is_conversation_member(conversation_id, auth.uid())
  );

DROP POLICY IF EXISTS "conversation_members_update_own" ON public.conversation_members;
CREATE POLICY "conversation_members_update_own" ON public.conversation_members
  FOR UPDATE TO authenticated USING (
    user_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
    AND private.is_conversation_member(conversation_id, auth.uid())
  )
  WITH CHECK (
    user_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
    AND private.is_conversation_member(conversation_id, auth.uid())
  );

-- 8. messages: participantes leem histórico (incluindo pré-bloqueio); envio/edição bloqueados se houver bloqueio ou suspensão
DROP POLICY IF EXISTS "messages_participant_select" ON public.messages;
CREATE POLICY "messages_participant_select" ON public.messages
  FOR SELECT TO authenticated USING (
    NOT private.is_user_suspended(auth.uid())
    AND private.is_conversation_member(conversation_id, auth.uid())
  );

DROP POLICY IF EXISTS "messages_participant_insert" ON public.messages;
CREATE POLICY "messages_participant_insert" ON public.messages
  FOR INSERT TO authenticated WITH CHECK (
    sender_id = auth.uid()
    AND message_type <> 'system'
    AND NOT private.is_user_suspended(auth.uid())
    AND private.is_conversation_member(conversation_id, auth.uid())
    AND (
      reply_to_message_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.messages rm
        WHERE rm.id = reply_to_message_id
          AND rm.conversation_id = messages.conversation_id
      )
    )
    AND (
      forwarded_from_message_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.messages fm
        WHERE fm.id = forwarded_from_message_id
          AND private.is_conversation_member(fm.conversation_id, auth.uid())
      )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.conversation_members cm_other
      JOIN public.conversations c ON c.id = cm_other.conversation_id
      WHERE cm_other.conversation_id = messages.conversation_id
        AND cm_other.user_id <> auth.uid()
        AND c.kind = 'direct'
        AND private.is_blocked_between(auth.uid(), cm_other.user_id)
    )
  );

DROP POLICY IF EXISTS "messages_sender_update" ON public.messages;
CREATE POLICY "messages_sender_update" ON public.messages
  FOR UPDATE TO authenticated USING (
    sender_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
    AND private.is_conversation_member(conversation_id, auth.uid())
  )
  WITH CHECK (
    sender_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
    AND private.is_conversation_member(conversation_id, auth.uid())
    AND (
      deleted_at IS NOT NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public.conversation_members cm_other
        JOIN public.conversations c ON c.id = cm_other.conversation_id
        WHERE cm_other.conversation_id = messages.conversation_id
          AND cm_other.user_id <> auth.uid()
          AND c.kind = 'direct'
          AND private.is_blocked_between(auth.uid(), cm_other.user_id)
      )
    )
  );

-- 9. message_attachments: leitura alinhada ao histórico da conversa; inserção exige remetente = uploader, conversa coincidente no caminho Storage e ausência de bloqueio
DROP POLICY IF EXISTS "attachments_participant_select" ON public.message_attachments;
CREATE POLICY "attachments_participant_select" ON public.message_attachments
  FOR SELECT TO authenticated USING (
    NOT private.is_user_suspended(auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_attachments.message_id
        AND private.is_conversation_member(m.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "attachments_sender_insert" ON public.message_attachments;
CREATE POLICY "attachments_sender_insert" ON public.message_attachments
  FOR INSERT TO authenticated WITH CHECK (
    uploader_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
    AND storage_path NOT LIKE '%..%'
    AND private.try_uuid(split_part(storage_path, '/', 3)) = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_attachments.message_id
        AND m.sender_id = auth.uid()
        AND m.deleted_at IS NULL
        AND private.is_conversation_member(m.conversation_id, auth.uid())
        AND private.try_uuid(split_part(message_attachments.storage_path, '/', 2)) = m.conversation_id
        AND NOT EXISTS (
          SELECT 1
          FROM public.conversation_members cm_other
          JOIN public.conversations c ON c.id = cm_other.conversation_id
          WHERE cm_other.conversation_id = m.conversation_id
            AND cm_other.user_id <> auth.uid()
            AND c.kind = 'direct'
            AND private.is_blocked_between(auth.uid(), cm_other.user_id)
        )
    )
  );

-- 10. notifications: leitura/atualização(is_read)/eliminação estritamente pelo destinatário não suspenso
DROP POLICY IF EXISTS "notifications_owner_all" ON public.notifications;
DROP POLICY IF EXISTS "notifications_owner_select" ON public.notifications;
CREATE POLICY "notifications_owner_select" ON public.notifications
  FOR SELECT TO authenticated USING (
    user_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  );

DROP POLICY IF EXISTS "notifications_owner_update" ON public.notifications;
CREATE POLICY "notifications_owner_update" ON public.notifications
  FOR UPDATE TO authenticated USING (
    user_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  )
  WITH CHECK (
    user_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  );

DROP POLICY IF EXISTS "notifications_owner_delete" ON public.notifications;
CREATE POLICY "notifications_owner_delete" ON public.notifications
  FOR DELETE TO authenticated USING (
    user_id = auth.uid()
    AND NOT private.is_user_suspended(auth.uid())
  );

-- =============================================================================
-- TRIGGER SEGURO DE CRIAÇÃO DE PERFIL APÓS REGISTO NO SUPABASE AUTH
-- =============================================================================
CREATE OR REPLACE FUNCTION private.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_username TEXT;
  v_full_name TEXT;
  v_avatar_url TEXT;
BEGIN
  v_username := lower(regexp_replace(
    COALESCE(NEW.raw_user_meta_data->>'username', 'user_' || substr(NEW.id::text, 1, 8)),
    '[^a-z0-9_]',
    '_',
    'g'
  ));
  v_username := substr(v_username, 1, 30);

  IF char_length(v_username) < 3 THEN
    v_username := 'user_' || substr(replace(NEW.id::text, '-', ''), 1, 8);
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles WHERE username = v_username) THEN
    v_username := substr(v_username, 1, 22) || '_' || substr(replace(NEW.id::text, '-', ''), 1, 6);
  END IF;

  v_full_name := COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''), v_username);
  v_avatar_url := NULLIF(trim(COALESCE(NEW.raw_user_meta_data->>'avatar_url', '')), '');

  INSERT INTO public.profiles (id, username, full_name, avatar_url)
  VALUES (NEW.id, v_username, substr(v_full_name, 1, 80), v_avatar_url)
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.handle_new_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.handle_new_user();

-- =============================================================================
-- RPCs TRANSACIONAIS ENDURECIDAS (acessíveis exclusivamente a authenticated)
-- =============================================================================

-- 1. Pré-visualização segura do convite sem expor profiles nem invitations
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
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_inv public.invitations%ROWTYPE;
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
  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Convite cancelado.';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Convite expirado.';
  END IF;
  IF v_inv.uses_count >= v_inv.max_uses THEN
    RAISE EXCEPTION 'Convite já utilizado.';
  END IF;
  IF v_inv.creator_id = v_uid THEN
    RAISE EXCEPTION 'Não pode aceitar o seu próprio convite.';
  END IF;
  IF private.is_user_suspended(v_inv.creator_id) THEN
    RAISE EXCEPTION 'Convite indisponível.';
  END IF;
  IF private.is_blocked_between(v_inv.creator_id, v_uid) THEN
    RAISE EXCEPTION 'Ligação bloqueada entre utilizadores.';
  END IF;
  IF private.are_contacts(v_inv.creator_id, v_uid) THEN
    RAISE EXCEPTION 'Estes utilizadores já são contactos.';
  END IF;

  RETURN QUERY
  SELECT v_inv.id, v_inv.label, v_inv.expires_at, p.full_name, p.username, p.avatar_url
  FROM public.profiles p
  WHERE p.id = v_inv.creator_id;
END;
$$;

-- 2. Destinatário responde ao convite (rejeição NÃO consome uses_count; aceitação consome exatamente 1)
CREATE OR REPLACE FUNCTION public.accept_invitation_recipient(p_token_hash TEXT, p_decision TEXT DEFAULT 'accept')
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_invite public.invitations%ROWTYPE;
  v_req_id UUID;
  v_next_state TEXT;
  v_existing_state TEXT;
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
  IF v_invite.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Convite cancelado.';
  END IF;
  IF v_invite.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Convite expirado.';
  END IF;
  IF v_invite.uses_count >= v_invite.max_uses THEN
    RAISE EXCEPTION 'Convite já utilizado.';
  END IF;
  IF v_invite.creator_id = v_uid THEN
    RAISE EXCEPTION 'Não é possível autoaprovar o próprio convite.';
  END IF;
  IF private.is_user_suspended(v_invite.creator_id) THEN
    RAISE EXCEPTION 'Convite indisponível.';
  END IF;
  IF private.is_blocked_between(v_invite.creator_id, v_uid) THEN
    RAISE EXCEPTION 'Ligação bloqueada entre utilizadores.';
  END IF;
  IF private.are_contacts(v_invite.creator_id, v_uid) THEN
    RAISE EXCEPTION 'Contacto já estabelecido.';
  END IF;

  SELECT state INTO v_existing_state
  FROM public.contact_requests
  WHERE LEAST(initiator_id, recipient_id) = LEAST(v_invite.creator_id, v_uid)
    AND GREATEST(initiator_id, recipient_id) = GREATEST(v_invite.creator_id, v_uid)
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
  VALUES (v_invite.id, v_invite.creator_id, v_uid, v_next_state, NOW())
  RETURNING id INTO v_req_id;

  IF v_next_state = 'pending_initiator' THEN
    UPDATE public.invitations
    SET uses_count = uses_count + 1
    WHERE id = v_invite.id
      AND uses_count < max_uses;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Convite já utilizado.';
    END IF;

    INSERT INTO public.notifications (user_id, kind, title, body, reference_id)
    VALUES (
      v_invite.creator_id,
      'contact_request',
      'Confirmação de convite pendente',
      'O destinatário aceitou o seu convite e aguarda a sua aprovação final.',
      v_req_id
    );
  END IF;

  RETURN v_req_id;
END;
$$;

-- 3. Remetente confirma ou recusa a aprovação mútua final (passo 2)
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

-- 4. Bloqueio transacional de utilizador (remove contactos mútuos e marca pedidos como 'blocked')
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

-- 5. Desbloqueio transacional de utilizador (remove apenas o bloqueio do próprio; exige novo convite mútuo para voltar a ligar)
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

-- 6. Remoção simétrica de contacto (exige novo convite mútuo para voltar a ligar)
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

-- 7. Revogação segura de convite pelo criador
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
  SET revoked_at = NOW()
  WHERE id = p_invitation_id
    AND creator_id = v_uid
    AND revoked_at IS NULL;
END;
$$;

-- 8. Leitura segura dos pedidos de contacto (apenas campos públicos mínimos do par, sem alargar RLS de profiles)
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
    p.full_name AS peer_full_name,
    p.username AS peer_username,
    p.avatar_url AS peer_avatar_url
  FROM public.contact_requests cr
  JOIN public.profiles p
    ON p.id = CASE WHEN cr.initiator_id = v_uid THEN cr.recipient_id ELSE cr.initiator_id END
  WHERE cr.initiator_id = v_uid OR cr.recipient_id = v_uid
  ORDER BY cr.updated_at DESC
  LIMIT 100;
END;
$$;

-- 9. Leitura segura dos utilizadores bloqueados pelo próprio (sem expor perfil completo via RLS)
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

-- Permissões explícitas nas RPCs públicas (exclusivamente authenticated)
REVOKE ALL ON FUNCTION public.get_invitation_preview(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_invitation_recipient(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_invitation_initiator(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.block_user_tx(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unblock_user_tx(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.remove_contact_tx(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_invitation_tx(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_contact_requests() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_blocked_users() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_invitation_preview(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_invitation_recipient(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_invitation_initiator(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.block_user_tx(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unblock_user_tx(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_contact_tx(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_invitation_tx(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_contact_requests() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_blocked_users() TO authenticated;

-- =============================================================================
-- STORAGE PRIVADO (tobe-avatars, tobe-chat-media, tobe-status-media)
-- =============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('tobe-avatars', 'tobe-avatars', FALSE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('tobe-chat-media', 'tobe-chat-media', FALSE, 52428800, ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'audio/webm', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'application/pdf', 'text/plain']),
  ('tobe-status-media', 'tobe-status-media', FALSE, 20971520, ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'])
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Políticas de tobe-avatars (<user_id>/<ficheiro>)
DROP POLICY IF EXISTS "tobe_avatars_insert_own" ON storage.objects;
CREATE POLICY "tobe_avatars_insert_own" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-avatars'
    AND NOT private.is_user_suspended(auth.uid())
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 1
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_avatars_update_own" ON storage.objects;
CREATE POLICY "tobe_avatars_update_own" ON storage.objects
  FOR UPDATE TO authenticated USING (
    bucket_id = 'tobe-avatars'
    AND NOT private.is_user_suspended(auth.uid())
    AND array_length(storage.foldername(name), 1) = 1
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  )
  WITH CHECK (
    bucket_id = 'tobe-avatars'
    AND NOT private.is_user_suspended(auth.uid())
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 1
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_avatars_delete_own" ON storage.objects;
CREATE POLICY "tobe_avatars_delete_own" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-avatars'
    AND NOT private.is_user_suspended(auth.uid())
    AND array_length(storage.foldername(name), 1) = 1
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_avatars_select_authorized" ON storage.objects;
CREATE POLICY "tobe_avatars_select_authorized" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-avatars'
    AND NOT private.is_user_suspended(auth.uid())
    AND array_length(storage.foldername(name), 1) = 1
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND (
      auth.uid() = private.try_uuid((storage.foldername(name))[1])
      OR private.are_contacts(auth.uid(), private.try_uuid((storage.foldername(name))[1]))
      OR private.shares_conversation(auth.uid(), private.try_uuid((storage.foldername(name))[1]))
    )
  );

-- Políticas de tobe-chat-media (<conversation_id>/<user_id>/<ficheiro>)
-- Nota: leitura alinha-se com messages/message_attachments (histórico pré-bloqueio legível por membros não suspensos;
--       novos uploads bloqueados quando houver bloqueio numa conversa direta).
DROP POLICY IF EXISTS "tobe_chat_media_insert_member" ON storage.objects;
CREATE POLICY "tobe_chat_media_insert_member" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-chat-media'
    AND NOT private.is_user_suspended(auth.uid())
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 2
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
    AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.is_conversation_member(private.try_uuid((storage.foldername(name))[1]), auth.uid())
    AND NOT EXISTS (
      SELECT 1
      FROM public.conversation_members cm_other
      JOIN public.conversations c ON c.id = cm_other.conversation_id
      WHERE cm_other.conversation_id = private.try_uuid((storage.foldername(name))[1])
        AND cm_other.user_id <> auth.uid()
        AND c.kind = 'direct'
        AND private.is_blocked_between(auth.uid(), cm_other.user_id)
    )
  );

DROP POLICY IF EXISTS "tobe_chat_media_select_member" ON storage.objects;
CREATE POLICY "tobe_chat_media_select_member" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-chat-media'
    AND NOT private.is_user_suspended(auth.uid())
    AND array_length(storage.foldername(name), 1) = 2
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.is_conversation_member(private.try_uuid((storage.foldername(name))[1]), auth.uid())
  );

DROP POLICY IF EXISTS "tobe_chat_media_delete_own" ON storage.objects;
CREATE POLICY "tobe_chat_media_delete_own" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-chat-media'
    AND NOT private.is_user_suspended(auth.uid())
    AND array_length(storage.foldername(name), 1) = 2
    AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
  );

-- Políticas de tobe-status-media (<user_id>/<ficheiro>)
DROP POLICY IF EXISTS "tobe_status_media_insert_own" ON storage.objects;
CREATE POLICY "tobe_status_media_insert_own" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-status-media'
    AND NOT private.is_user_suspended(auth.uid())
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 1
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_status_media_delete_own" ON storage.objects;
CREATE POLICY "tobe_status_media_delete_own" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-status-media'
    AND NOT private.is_user_suspended(auth.uid())
    AND array_length(storage.foldername(name), 1) = 1
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_status_media_select_authorized" ON storage.objects;
CREATE POLICY "tobe_status_media_select_authorized" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-status-media'
    AND NOT private.is_user_suspended(auth.uid())
    AND array_length(storage.foldername(name), 1) = 1
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND (
      auth.uid() = private.try_uuid((storage.foldername(name))[1])
      OR (
        private.are_contacts(auth.uid(), private.try_uuid((storage.foldername(name))[1]))
        AND NOT private.is_blocked_between(auth.uid(), private.try_uuid((storage.foldername(name))[1]))
      )
    )
  );

-- =============================================================================
-- LIMPEZA SEGURA DE FUNÇÕES INTERNAS ANTIGAS NO SCHEMA PUBLIC
-- (executada após migrar todas as políticas e triggers para o schema private;
--  caso alguma tabela legada de 0004–0007 ainda dependa de uma função, apenas
--  revoga PUBLIC/anon em vez de falhar ou apagar políticas existentes)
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
    'public.protect_message_immutable_columns()',
    'public.update_conversation_last_message()',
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

-- =============================================================================
-- SUPABASE REALTIME
-- =============================================================================
ALTER TABLE public.messages REPLICA IDENTITY FULL;
ALTER TABLE public.contact_requests REPLICA IDENTITY FULL;
ALTER TABLE public.contacts REPLICA IDENTITY FULL;
ALTER TABLE public.conversations REPLICA IDENTITY FULL;
ALTER TABLE public.notifications REPLICA IDENTITY FULL;

DO $$
DECLARE
  t TEXT;
  realtime_tables TEXT[] := ARRAY[
    'contact_requests',
    'contacts',
    'conversations',
    'messages',
    'notifications'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH t IN ARRAY realtime_tables LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
      END IF;
    END LOOP;
  END IF;
END;
$$;
