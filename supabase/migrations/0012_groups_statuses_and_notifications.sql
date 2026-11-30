-- =============================================================================
-- TOBE Migration 0012: Grupos Privados, Estados (24h) e Notificações Integradas
-- =============================================================================
-- Objetivo:
--   Implementar de forma 100% idempotente, não destrutiva e segura:
--   - `groups`, `group_members`, `group_invitations` (com proteção contra
--     escalação de privilégios, sincronização com `conversation_members` e
--     bloqueio entre utilizadores)
--   - `statuses`, `status_views` (estados efémeros de 24h com audiência estrita
--     entre contactos, bloqueio de visualizações duplicadas e limpeza segura)
--   - Alargamento seguro dos tipos de `notifications` (sem vazar conteúdo)
--   - Atualização de `profiles_select_authorized` para incluir membros de grupos
-- =============================================================================

-- =============================================================================
-- 1. ALARGAMENTO SEGURO DO CHECK DE NOTIFICATIONS
-- =============================================================================
DO $$
DECLARE
  v_constraint_name TEXT;
  v_unknown_kinds TEXT;
BEGIN
  SELECT string_agg(DISTINCT n.kind, ', ' ORDER BY n.kind)
  INTO v_unknown_kinds
  FROM public.notifications n
  WHERE n.kind IS NULL
     OR n.kind NOT IN (
       'message',
       'contact_request',
       'invite_accepted',
       'group_join',
       'group_invite',
       'status_view',
       'call_incoming',
       'mention',
       'reaction'
     );

  FOR v_constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.notifications'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%kind%'
  LOOP
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS %I', v_constraint_name);
  END LOOP;

  IF v_unknown_kinds IS NOT NULL THEN
    RAISE WARNING 'Encontrados valores legados de notifications.kind (%). A restrição notifications_kind_check será aplicada como NOT VALID para preservar dados existentes.', v_unknown_kinds;
    ALTER TABLE public.notifications
      ADD CONSTRAINT notifications_kind_check CHECK (
        kind IN (
          'message',
          'contact_request',
          'invite_accepted',
          'group_join',
          'group_invite',
          'status_view',
          'call_incoming',
          'mention',
          'reaction'
        )
      ) NOT VALID;
  ELSE
    ALTER TABLE public.notifications
      ADD CONSTRAINT notifications_kind_check CHECK (
        kind IN (
          'message',
          'contact_request',
          'invite_accepted',
          'group_join',
          'group_invite',
          'status_view',
          'call_incoming',
          'mention',
          'reaction'
        )
      );
  END IF;
END;
$$;

-- =============================================================================
-- 2. GRUPOS PRIVADOS (groups, group_members, group_invitations)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL UNIQUE REFERENCES public.conversations(id) ON DELETE CASCADE,
  creator_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  avatar_url TEXT,
  category TEXT NOT NULL DEFAULT 'friends' CHECK (category IN ('family', 'friends', 'school_class', 'teachers', 'guardians', 'general')),
  require_admin_approval BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS conversation_id UUID REFERENCES public.conversations(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS creator_id UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS name TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'friends',
  ADD COLUMN IF NOT EXISTS require_admin_approval BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  UPDATE public.groups SET description = '' WHERE description IS NULL;
  UPDATE public.groups SET category = 'friends'
  WHERE category IS NULL OR category NOT IN ('family', 'friends', 'school_class', 'teachers', 'guardians', 'general');
  UPDATE public.groups SET require_admin_approval = TRUE WHERE require_admin_approval IS NULL;

  ALTER TABLE public.groups
    ALTER COLUMN description SET DEFAULT '',
    ALTER COLUMN description SET NOT NULL,
    ALTER COLUMN category SET DEFAULT 'friends',
    ALTER COLUMN category SET NOT NULL,
    ALTER COLUMN require_admin_approval SET DEFAULT TRUE,
    ALTER COLUMN require_admin_approval SET NOT NULL;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.groups'::regclass AND conname = 'groups_description_len'
  ) THEN
    ALTER TABLE public.groups
      ADD CONSTRAINT groups_description_len CHECK (char_length(description) <= 500);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.groups'::regclass AND conname = 'groups_category_check'
  ) THEN
    ALTER TABLE public.groups
      ADD CONSTRAINT groups_category_check CHECK (category IN ('family', 'friends', 'school_class', 'teachers', 'guardians', 'general'));
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_groups_updated_at ON public.groups;
CREATE TRIGGER trg_groups_updated_at
  BEFORE UPDATE ON public.groups
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE OR REPLACE FUNCTION private.protect_group_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uploader_id UUID;
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
       OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Não é permitido alterar metadados estruturais do grupo.';
    END IF;

    IF NEW.avatar_url IS DISTINCT FROM OLD.avatar_url AND NEW.avatar_url IS NOT NULL THEN
      v_uploader_id := private.try_uuid(split_part(NEW.avatar_url, '/', 3));
      IF NEW.avatar_url LIKE '%..%'
         OR NEW.avatar_url !~* ('^tobe-group-media/' || NEW.id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$')
         OR v_uploader_id IS NULL
         OR v_uploader_id <> auth.uid() THEN
        RAISE EXCEPTION 'Caminho de avatar de grupo inválido.';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.protect_group_immutable_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_groups_protect_immutable ON public.groups;
CREATE TRIGGER trg_groups_protect_immutable
  BEFORE UPDATE ON public.groups
  FOR EACH ROW EXECUTE FUNCTION private.protect_group_immutable_columns();

CREATE TABLE IF NOT EXISTS public.group_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending_approval', 'removed')),
  is_muted BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT group_members_unique UNIQUE (group_id, user_id)
);

ALTER TABLE public.group_members
  ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'member',
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS is_muted BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  v_grp RECORD;
  v_keep_owner UUID;
BEGIN
  UPDATE public.group_members SET role = 'member' WHERE role IS NULL OR role NOT IN ('owner', 'admin', 'member');
  UPDATE public.group_members SET status = 'active' WHERE status IS NULL OR status NOT IN ('active', 'pending_approval', 'removed');
  UPDATE public.group_members SET is_muted = FALSE WHERE is_muted IS NULL;

  ALTER TABLE public.group_members
    ALTER COLUMN role SET DEFAULT 'member',
    ALTER COLUMN role SET NOT NULL,
    ALTER COLUMN status SET DEFAULT 'active',
    ALTER COLUMN status SET NOT NULL,
    ALTER COLUMN is_muted SET DEFAULT FALSE,
    ALTER COLUMN is_muted SET NOT NULL;

  -- Reconciliar grupos legados com mais de 1 proprietário ativo antes do índice único
  FOR v_grp IN
    SELECT group_id
    FROM public.group_members
    WHERE role = 'owner' AND status = 'active'
    GROUP BY group_id
    HAVING count(*) > 1
  LOOP
    SELECT user_id INTO v_keep_owner
    FROM public.group_members
    WHERE group_id = v_grp.group_id AND role = 'owner' AND status = 'active'
    ORDER BY joined_at ASC, id ASC
    LIMIT 1;

    UPDATE public.group_members
    SET role = 'admin'
    WHERE group_id = v_grp.group_id
      AND role = 'owner'
      AND status = 'active'
      AND user_id <> v_keep_owner;
  END LOOP;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_group_members_single_owner
  ON public.group_members(group_id)
  WHERE role = 'owner' AND status = 'active';
CREATE INDEX IF NOT EXISTS idx_group_members_user ON public.group_members(user_id, status);
CREATE INDEX IF NOT EXISTS idx_group_members_group ON public.group_members(group_id, status);

CREATE OR REPLACE FUNCTION private.protect_group_member_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.group_id IS DISTINCT FROM OLD.group_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.role IS DISTINCT FROM OLD.role
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.joined_at IS DISTINCT FROM OLD.joined_at THEN
      RAISE EXCEPTION 'Operação não autorizada: use as RPCs oficiais de gestão do grupo.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.protect_group_member_immutable_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_group_members_protect_immutable ON public.group_members;
CREATE TRIGGER trg_group_members_protect_immutable
  BEFORE UPDATE ON public.group_members
  FOR EACH ROW EXECUTE FUNCTION private.protect_group_member_immutable_columns();

CREATE TABLE IF NOT EXISTS public.group_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  creator_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  invitee_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'revoked', 'expired')),
  token_hash TEXT UNIQUE,
  requires_approval BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.group_invitations
  ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES public.groups(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS creator_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS invitee_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS token_hash TEXT,
  ADD COLUMN IF NOT EXISTS requires_approval BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '7 days'),
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS responded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'group_invitations' AND column_name = 'token_hash' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.group_invitations ALTER COLUMN token_hash DROP NOT NULL;
  END IF;

  UPDATE public.group_invitations SET status = 'pending'
  WHERE status IS NULL OR status NOT IN ('pending', 'accepted', 'rejected', 'revoked', 'expired');
  UPDATE public.group_invitations SET requires_approval = TRUE WHERE requires_approval IS NULL;
  UPDATE public.group_invitations SET expires_at = COALESCE(created_at, NOW()) + INTERVAL '7 days' WHERE expires_at IS NULL;

  ALTER TABLE public.group_invitations
    ALTER COLUMN status SET DEFAULT 'pending',
    ALTER COLUMN status SET NOT NULL,
    ALTER COLUMN requires_approval SET DEFAULT TRUE,
    ALTER COLUMN requires_approval SET NOT NULL,
    ALTER COLUMN expires_at SET NOT NULL;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.group_invitations'::regclass AND conname = 'group_invitations_target_or_token'
  ) THEN
    ALTER TABLE public.group_invitations
      ADD CONSTRAINT group_invitations_target_or_token CHECK (invitee_id IS NOT NULL OR token_hash IS NOT NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.group_invitations'::regclass AND conname = 'group_invitations_status_check'
  ) THEN
    ALTER TABLE public.group_invitations
      ADD CONSTRAINT group_invitations_status_check CHECK (status IN ('pending', 'accepted', 'rejected', 'revoked', 'expired'));
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_group_invitations_pending
  ON public.group_invitations (group_id, invitee_id)
  WHERE status = 'pending' AND invitee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_group_invitations_invitee ON public.group_invitations(invitee_id, status);

-- =============================================================================
-- 3. HELPERS DE GRUPOS E ESTADOS (schema private, non-recursivos)
-- =============================================================================
-- Helpers internos de 2 argumentos (revogados de authenticated/anon/PUBLIC)
CREATE OR REPLACE FUNCTION private.is_group_member(p_group_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = p_user_id
      AND gm.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION private.is_group_admin(p_group_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = p_user_id
      AND gm.status = 'active'
      AND gm.role IN ('owner', 'admin')
  );
$$;

CREATE OR REPLACE FUNCTION private.is_group_owner(p_group_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = p_user_id
      AND gm.status = 'active'
      AND gm.role = 'owner'
  );
$$;

CREATE OR REPLACE FUNCTION private.shares_group(user_a UUID, user_b UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.group_members gm1
    JOIN public.group_members gm2 ON gm1.group_id = gm2.group_id
    WHERE gm1.user_id = user_a
      AND gm2.user_id = user_b
      AND gm1.status = 'active'
      AND gm2.status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION private.is_group_member(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_group_admin(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_group_owner(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.shares_group(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- Wrappers RLS seguros vinculados exclusivamente a auth.uid()
CREATE OR REPLACE FUNCTION private.am_i_group_member(p_group_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_group_id IS NOT NULL
     AND private.is_group_member(p_group_id, auth.uid());
$$;

CREATE OR REPLACE FUNCTION private.am_i_group_admin(p_group_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_group_id IS NOT NULL
     AND private.is_group_admin(p_group_id, auth.uid());
$$;

CREATE OR REPLACE FUNCTION private.shares_group_with_me(p_other_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_other_user_id IS NOT NULL
     AND private.shares_group(auth.uid(), p_other_user_id);
$$;

REVOKE ALL ON FUNCTION private.am_i_group_member(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.am_i_group_admin(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.shares_group_with_me(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION private.am_i_group_member(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.am_i_group_admin(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION private.shares_group_with_me(UUID) TO authenticated;

-- Garantir leitura de perfis entre co-membros de grupos ativos
DROP POLICY IF EXISTS "profiles_select_authorized" ON public.profiles;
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
  );

-- =============================================================================
-- 4. PRIVILÉGIOS E RLS DE GRUPOS E ESTADOS
-- =============================================================================
REVOKE ALL ON public.groups FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.groups TO authenticated;
GRANT UPDATE (name, description, avatar_url, category, require_admin_approval) ON public.groups TO authenticated;

REVOKE ALL ON public.group_members FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.group_members TO authenticated;
GRANT UPDATE (is_muted) ON public.group_members TO authenticated;

REVOKE ALL ON public.group_invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.group_invitations TO authenticated;

ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.statuses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.status_views ENABLE ROW LEVEL SECURITY;

-- Inventário e reconciliação de políticas nas 5 tabelas da 0012 (preservando roles de serviço)
DO $$
DECLARE
  v_pol RECORD;
  v_target_tables TEXT[] := ARRAY['groups', 'group_members', 'group_invitations', 'statuses', 'status_views'];
BEGIN
  FOR v_pol IN
    SELECT schemaname, tablename, policyname, roles, cmd, permissive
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
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', v_pol.policyname, v_pol.schemaname, v_pol.tablename);
    END IF;
  END LOOP;
END;
$$;

CREATE POLICY "groups_member_select" ON public.groups
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND private.am_i_group_member(id)
  );

CREATE POLICY "groups_admin_update" ON public.groups
  FOR UPDATE TO authenticated USING (
    NOT private.am_i_suspended()
    AND private.am_i_group_admin(id)
  )
  WITH CHECK (
    NOT private.am_i_suspended()
    AND private.am_i_group_admin(id)
  );

CREATE POLICY "group_members_select" ON public.group_members
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND private.am_i_group_member(group_id)
  );

CREATE POLICY "group_members_update_mute_own" ON public.group_members
  FOR UPDATE TO authenticated USING (
    user_id = auth.uid()
    AND status = 'active'
    AND NOT private.am_i_suspended()
  )
  WITH CHECK (
    user_id = auth.uid()
    AND status = 'active'
    AND NOT private.am_i_suspended()
  );

CREATE POLICY "group_invitations_select" ON public.group_invitations
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND (
      invitee_id = auth.uid()
      OR private.am_i_group_admin(group_id)
    )
  );

-- =============================================================================
-- 5. RPCs TRANSACIONAIS DE GRUPOS PRIVADOS
-- =============================================================================
CREATE OR REPLACE FUNCTION public.create_group_tx(
  p_name TEXT,
  p_description TEXT DEFAULT '',
  p_category TEXT DEFAULT 'friends',
  p_require_admin_approval BOOLEAN DEFAULT TRUE,
  p_member_ids UUID[] DEFAULT '{}',
  p_avatar_url TEXT DEFAULT NULL
)
RETURNS TABLE (
  group_id UUID,
  conversation_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID := auth.uid();
  v_clean_name TEXT;
  v_clean_desc TEXT;
  v_conv_id UUID;
  v_group_id UUID;
  v_creator_name TEXT;
  v_target_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;

  v_clean_name := pg_catalog.btrim(COALESCE(p_name, ''));
  IF char_length(v_clean_name) < 2 OR char_length(v_clean_name) > 80 THEN
    RAISE EXCEPTION 'O nome do grupo deve ter entre 2 e 80 caracteres.';
  END IF;

  IF p_category NOT IN ('family', 'friends', 'school_class', 'teachers', 'guardians', 'general') THEN
    RAISE EXCEPTION 'Categoria de grupo inválida.';
  END IF;

  v_clean_desc := substr(COALESCE(p_description, ''), 1, 500);

  IF p_avatar_url IS NOT NULL THEN
    RAISE EXCEPTION 'O avatar inicial do grupo deve ser carregado para tobe-group-media após a criação do grupo.';
  END IF;

  INSERT INTO public.conversations (kind)
  VALUES ('group')
  RETURNING id INTO v_conv_id;

  INSERT INTO public.groups (conversation_id, creator_id, name, description, avatar_url, category, require_admin_approval)
  VALUES (v_conv_id, v_uid, v_clean_name, v_clean_desc, NULL, p_category, COALESCE(p_require_admin_approval, TRUE))
  RETURNING id INTO v_group_id;

  INSERT INTO public.group_members (group_id, user_id, role, status)
  VALUES (v_group_id, v_uid, 'owner', 'active');

  INSERT INTO public.conversation_members (conversation_id, user_id, role)
  VALUES (v_conv_id, v_uid, 'owner')
  ON CONFLICT (conversation_id, user_id) DO UPDATE SET role = 'owner';

  SELECT COALESCE(NULLIF(pg_catalog.btrim(full_name), ''), username, 'Contacto')
  INTO v_creator_name
  FROM public.profiles
  WHERE id = v_uid;

  INSERT INTO public.messages (conversation_id, sender_id, message_type, body)
  VALUES (v_conv_id, v_uid, 'system', v_creator_name || ' criou o grupo "' || v_clean_name || '".');

  IF p_member_ids IS NOT NULL AND array_length(p_member_ids, 1) IS NOT NULL THEN
    FOR v_target_id IN
      SELECT DISTINCT u
      FROM unnest(p_member_ids) AS u
      WHERE u IS NOT NULL AND u <> v_uid
    LOOP
      IF private.are_contacts(v_uid, v_target_id)
         AND NOT private.is_blocked_between(v_uid, v_target_id)
         AND NOT private.is_user_suspended(v_target_id) THEN
        INSERT INTO public.group_invitations (
          group_id, creator_id, invitee_id, status, requires_approval, expires_at
        ) VALUES (
          v_group_id, v_uid, v_target_id, 'pending', COALESCE(p_require_admin_approval, TRUE), NOW() + INTERVAL '7 days'
        )
        ON CONFLICT DO NOTHING;

        INSERT INTO public.notifications (user_id, kind, title, body, reference_id)
        VALUES (
          v_target_id,
          'group_invite',
          'Convite para grupo privado',
          v_creator_name || ' convidou-o para o grupo "' || v_clean_name || '".',
          v_group_id
        );
      END IF;
    END LOOP;
  END IF;

  RETURN QUERY SELECT v_group_id, v_conv_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_group_tx(
  p_group_id UUID,
  p_name TEXT DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_category TEXT DEFAULT NULL,
  p_avatar_url TEXT DEFAULT NULL,
  p_clear_avatar BOOLEAN DEFAULT FALSE,
  p_require_admin_approval BOOLEAN DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_clean_name TEXT;
  v_uploader_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF NOT private.is_group_admin(p_group_id, v_uid) THEN
    RAISE EXCEPTION 'Apenas administradores do grupo podem editar estas definições.';
  END IF;

  IF p_name IS NOT NULL THEN
    v_clean_name := pg_catalog.btrim(p_name);
    IF char_length(v_clean_name) < 2 OR char_length(v_clean_name) > 80 THEN
      RAISE EXCEPTION 'O nome do grupo deve ter entre 2 e 80 caracteres.';
    END IF;
  END IF;

  IF p_category IS NOT NULL AND p_category NOT IN ('family', 'friends', 'school_class', 'teachers', 'guardians', 'general') THEN
    RAISE EXCEPTION 'Categoria inválida.';
  END IF;

  IF NOT COALESCE(p_clear_avatar, FALSE) AND p_avatar_url IS NOT NULL THEN
    v_uploader_id := private.try_uuid(split_part(p_avatar_url, '/', 3));
    IF p_avatar_url LIKE '%..%'
       OR p_avatar_url !~* ('^tobe-group-media/' || p_group_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$')
       OR v_uploader_id IS NULL
       OR v_uploader_id <> v_uid THEN
      RAISE EXCEPTION 'Caminho de avatar de grupo inválido.';
    END IF;
  END IF;

  UPDATE public.groups
  SET name = COALESCE(v_clean_name, name),
      description = CASE WHEN p_description IS NOT NULL THEN substr(p_description, 1, 500) ELSE description END,
      category = COALESCE(p_category, category),
      avatar_url = CASE
        WHEN COALESCE(p_clear_avatar, FALSE) THEN NULL
        WHEN p_avatar_url IS NOT NULL THEN p_avatar_url
        ELSE avatar_url
      END,
      require_admin_approval = COALESCE(p_require_admin_approval, require_admin_approval),
      updated_at = NOW()
  WHERE id = p_group_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.invite_to_group_tx(p_group_id UUID, p_invitee_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_group public.groups%ROWTYPE;
  v_allow_invites BOOLEAN := TRUE;
  v_inviter_name TEXT;
  v_inv_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF p_invitee_id IS NULL OR p_invitee_id = v_uid THEN
    RAISE EXCEPTION 'Destinatário inválido.';
  END IF;

  SELECT * INTO v_group FROM public.groups WHERE id = p_group_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Grupo não encontrado.';
  END IF;

  IF NOT private.is_group_member(p_group_id, v_uid) THEN
    RAISE EXCEPTION 'Não pertence a este grupo.';
  END IF;
  IF v_group.require_admin_approval AND NOT private.is_group_admin(p_group_id, v_uid) THEN
    RAISE EXCEPTION 'Apenas administradores podem convidar novos membros para este grupo.';
  END IF;

  IF private.is_user_suspended(p_invitee_id) THEN
    RAISE EXCEPTION 'O contacto selecionado não está disponível.';
  END IF;
  IF NOT private.are_contacts(v_uid, p_invitee_id) THEN
    RAISE EXCEPTION 'Só pode convidar contactos mútuos autorizados.';
  END IF;
  IF private.is_blocked_between(v_uid, p_invitee_id) THEN
    RAISE EXCEPTION 'Não é possível convidar um utilizador bloqueado.';
  END IF;
  IF private.is_group_member(p_group_id, p_invitee_id) THEN
    RAISE EXCEPTION 'Este contacto já é membro do grupo.';
  END IF;

  IF pg_catalog.to_regclass('public.user_settings') IS NOT NULL THEN
    SELECT COALESCE(us.allow_group_invites, TRUE)
    INTO v_allow_invites
    FROM public.user_settings us
    WHERE us.user_id = p_invitee_id;
    IF NOT COALESCE(v_allow_invites, TRUE) THEN
      RAISE EXCEPTION 'Este contacto desativou convites para grupos.';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('group_invite:' || p_group_id::text || ':' || p_invitee_id::text));

  IF EXISTS (
    SELECT 1 FROM public.group_invitations gi
    WHERE gi.group_id = p_group_id
      AND gi.invitee_id = p_invitee_id
      AND gi.status = 'pending'
      AND gi.expires_at > NOW()
  ) THEN
    RAISE EXCEPTION 'Já existe um convite pendente para este contacto neste grupo.';
  END IF;

  INSERT INTO public.group_invitations (
    group_id, creator_id, invitee_id, status, requires_approval, expires_at
  ) VALUES (
    p_group_id, v_uid, p_invitee_id, 'pending', v_group.require_admin_approval, NOW() + INTERVAL '7 days'
  )
  RETURNING id INTO v_inv_id;

  SELECT COALESCE(NULLIF(pg_catalog.btrim(full_name), ''), username, 'Contacto')
  INTO v_inviter_name
  FROM public.profiles
  WHERE id = v_uid;

  INSERT INTO public.notifications (user_id, kind, title, body, reference_id)
  VALUES (
    p_invitee_id,
    'group_invite',
    'Convite para grupo privado',
    v_inviter_name || ' convidou-o para o grupo "' || v_group.name || '".',
    p_group_id
  );

  RETURN v_inv_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.respond_group_invitation_tx(p_invitation_id UUID, p_accept BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_inv public.group_invitations%ROWTYPE;
  v_group public.groups%ROWTYPE;
  v_user_name TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;

  SELECT * INTO v_inv
  FROM public.group_invitations
  WHERE id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Convite de grupo não encontrado.';
  END IF;
  IF v_inv.invitee_id <> v_uid THEN
    RAISE EXCEPTION 'Este convite não lhe pertence.';
  END IF;
  IF v_inv.status <> 'pending' OR v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Este convite já foi respondido ou revogado.';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    UPDATE public.group_invitations SET status = 'expired' WHERE id = v_inv.id;
    RAISE EXCEPTION 'Este convite expirou.';
  END IF;

  SELECT * INTO v_group FROM public.groups WHERE id = v_inv.group_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Grupo não encontrado.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.group_members gm
    WHERE gm.group_id = v_group.id
      AND gm.status = 'active'
      AND private.is_blocked_between(v_uid, gm.user_id)
  ) THEN
    RAISE EXCEPTION 'Não é possível aderir a este grupo devido às definições de privacidade.';
  END IF;

  IF NOT COALESCE(p_accept, FALSE) THEN
    UPDATE public.group_invitations
    SET status = 'rejected', responded_at = NOW()
    WHERE id = v_inv.id;
    RETURN 'rejected';
  END IF;

  UPDATE public.group_invitations
  SET status = 'accepted', responded_at = NOW()
  WHERE id = v_inv.id;

  INSERT INTO public.group_members (group_id, user_id, role, status, joined_at)
  VALUES (v_group.id, v_uid, 'member', 'active', NOW())
  ON CONFLICT (group_id, user_id) DO UPDATE
  SET status = 'active',
      role = CASE WHEN public.group_members.status = 'removed' THEN 'member' ELSE public.group_members.role END,
      joined_at = NOW();

  INSERT INTO public.conversation_members (conversation_id, user_id, role)
  VALUES (v_group.conversation_id, v_uid, 'member')
  ON CONFLICT (conversation_id, user_id) DO NOTHING;

  SELECT COALESCE(NULLIF(pg_catalog.btrim(full_name), ''), username, 'Contacto')
  INTO v_user_name
  FROM public.profiles
  WHERE id = v_uid;

  INSERT INTO public.messages (conversation_id, sender_id, message_type, body)
  VALUES (v_group.conversation_id, v_uid, 'system', v_user_name || ' entrou no grupo.');

  INSERT INTO public.notifications (user_id, kind, title, body, reference_id)
  SELECT
    gm.user_id,
    'group_join',
    v_group.name,
    v_user_name || ' juntou-se ao grupo.',
    v_group.conversation_id
  FROM public.group_members gm
  WHERE gm.group_id = v_group.id
    AND gm.status = 'active'
    AND gm.role IN ('owner', 'admin')
    AND gm.user_id <> v_uid
    AND NOT private.is_user_suspended(gm.user_id);

  RETURN 'accepted';
END;
$$;

CREATE OR REPLACE FUNCTION public.update_group_member_role_tx(
  p_group_id UUID,
  p_target_user_id UUID,
  p_role TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_conv_id UUID;
  v_target_role TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF NOT private.is_group_owner(p_group_id, v_uid) THEN
    RAISE EXCEPTION 'Apenas o proprietário do grupo pode gerir cargos de administradores.';
  END IF;
  IF p_role NOT IN ('admin', 'member') THEN
    RAISE EXCEPTION 'Cargo inválido.';
  END IF;
  IF p_target_user_id = v_uid THEN
    RAISE EXCEPTION 'O proprietário não pode remover o seu próprio cargo diretamente.';
  END IF;

  SELECT role INTO v_target_role
  FROM public.group_members
  WHERE group_id = p_group_id AND user_id = p_target_user_id AND status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado no grupo.';
  END IF;
  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'Não é possível alterar o cargo do proprietário.';
  END IF;

  UPDATE public.group_members
  SET role = p_role
  WHERE group_id = p_group_id AND user_id = p_target_user_id;

  SELECT conversation_id INTO v_conv_id FROM public.groups WHERE id = p_group_id;
  IF v_conv_id IS NOT NULL THEN
    UPDATE public.conversation_members
    SET role = p_role
    WHERE conversation_id = v_conv_id AND user_id = p_target_user_id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_or_leave_group_tx(
  p_group_id UUID,
  p_target_user_id UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_target UUID := COALESCE(p_target_user_id, v_uid);
  v_caller_role TEXT;
  v_target_role TEXT;
  v_conv_id UUID;
  v_next_owner UUID;
  v_target_name TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;

  SELECT role INTO v_caller_role
  FROM public.group_members
  WHERE group_id = p_group_id AND user_id = v_uid AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Não pertence a este grupo.';
  END IF;

  SELECT role INTO v_target_role
  FROM public.group_members
  WHERE group_id = p_group_id AND user_id = v_target AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'O utilizador já não é membro ativo do grupo.';
  END IF;

  IF v_target <> v_uid THEN
    IF v_caller_role NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Sem permissão para remover membros.';
    END IF;
    IF v_target_role = 'owner' OR (v_caller_role = 'admin' AND v_target_role = 'admin') THEN
      RAISE EXCEPTION 'Sem permissão para remover este membro.';
    END IF;
  END IF;

  SELECT conversation_id INTO v_conv_id FROM public.groups WHERE id = p_group_id;

  -- Se o proprietário sair, promove exclusivamente outro administrador elegível;
  -- caso não exista sucessor administrador, impede saída normal e exige promoção prévia ou encerramento controlado.
  IF v_target = v_uid AND v_target_role = 'owner' THEN
    SELECT gm.user_id INTO v_next_owner
    FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id <> v_uid
      AND gm.status = 'active'
      AND gm.role = 'admin'
      AND NOT private.is_user_suspended(gm.user_id)
    ORDER BY gm.joined_at ASC
    LIMIT 1;

    IF v_next_owner IS NULL THEN
      RAISE EXCEPTION 'Como proprietário do grupo, promova outro administrador elegível antes de sair ou encerre o grupo de forma controlada.';
    END IF;

    UPDATE public.group_members
    SET role = 'owner'
    WHERE group_id = p_group_id AND user_id = v_next_owner;

    IF v_conv_id IS NOT NULL THEN
      UPDATE public.conversation_members
      SET role = 'owner'
      WHERE conversation_id = v_conv_id AND user_id = v_next_owner;
    END IF;
  END IF;

  UPDATE public.group_members
  SET status = 'removed', role = 'member'
  WHERE group_id = p_group_id AND user_id = v_target;

  IF v_conv_id IS NOT NULL THEN
    DELETE FROM public.conversation_members
    WHERE conversation_id = v_conv_id AND user_id = v_target;

    SELECT COALESCE(NULLIF(pg_catalog.btrim(full_name), ''), username, 'Utilizador')
    INTO v_target_name
    FROM public.profiles
    WHERE id = v_target;

    IF v_target = v_uid THEN
      INSERT INTO public.messages (conversation_id, sender_id, message_type, body)
      VALUES (v_conv_id, v_uid, 'system', v_target_name || ' saiu do grupo.');
    ELSE
      INSERT INTO public.messages (conversation_id, sender_id, message_type, body)
      VALUES (v_conv_id, v_uid, 'system', v_target_name || ' foi removido do grupo.');
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_group_tx(p_group_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_conv_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF NOT private.is_group_owner(p_group_id, v_uid) THEN
    RAISE EXCEPTION 'Apenas o proprietário pode encerrar o grupo.';
  END IF;

  SELECT g.conversation_id INTO v_conv_id
  FROM public.groups g
  WHERE g.id = p_group_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Grupo não encontrado.';
  END IF;

  -- Elimina a conversa do grupo (em cascata remove grupo, membros, convites e mensagens)
  DELETE FROM public.conversations WHERE id = v_conv_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_group_muted_tx(p_group_id UUID, p_muted BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_conv_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF NOT private.is_group_member(p_group_id, v_uid) THEN
    RAISE EXCEPTION 'Não pertence a este grupo.';
  END IF;

  UPDATE public.group_members
  SET is_muted = COALESCE(p_muted, FALSE)
  WHERE group_id = p_group_id AND user_id = v_uid;

  SELECT conversation_id INTO v_conv_id FROM public.groups WHERE id = p_group_id;
  IF v_conv_id IS NOT NULL THEN
    UPDATE public.conversation_members
    SET is_muted = COALESCE(p_muted, FALSE)
    WHERE conversation_id = v_conv_id AND user_id = v_uid;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_groups()
RETURNS TABLE (
  id UUID,
  conversation_id UUID,
  name TEXT,
  description TEXT,
  avatar_url TEXT,
  category TEXT,
  require_admin_approval BOOLEAN,
  my_role TEXT,
  my_status TEXT,
  is_muted BOOLEAN,
  member_count BIGINT,
  created_at TIMESTAMPTZ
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
    g.id,
    g.conversation_id,
    g.name,
    g.description,
    g.avatar_url,
    g.category,
    g.require_admin_approval,
    gm.role AS my_role,
    gm.status AS my_status,
    gm.is_muted,
    (
      SELECT count(*) FROM public.group_members gm2
      WHERE gm2.group_id = g.id AND gm2.status = 'active'
    ) AS member_count,
    g.created_at
  FROM public.groups g
  JOIN public.group_members gm ON gm.group_id = g.id
  WHERE gm.user_id = v_uid
    AND gm.status = 'active'
  ORDER BY g.updated_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_group_members(p_group_id UUID)
RETURNS TABLE (
  user_id UUID,
  role TEXT,
  status TEXT,
  joined_at TIMESTAMPTZ,
  full_name TEXT,
  username TEXT,
  avatar_url TEXT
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
  IF NOT private.is_group_member(p_group_id, v_uid) THEN
    RAISE EXCEPTION 'Não pertence a este grupo.';
  END IF;

  RETURN QUERY
  SELECT
    gm.user_id,
    gm.role,
    gm.status,
    gm.joined_at,
    p.full_name,
    p.username,
    p.avatar_url
  FROM public.group_members gm
  JOIN public.profiles p ON p.id = gm.user_id
  WHERE gm.group_id = p_group_id
    AND gm.status = 'active'
  ORDER BY CASE gm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, gm.joined_at ASC;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_group_invitations()
RETURNS TABLE (
  id UUID,
  group_id UUID,
  group_name TEXT,
  group_description TEXT,
  group_avatar_url TEXT,
  group_category TEXT,
  inviter_id UUID,
  inviter_name TEXT,
  inviter_username TEXT,
  inviter_avatar_url TEXT,
  status TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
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
    gi.id,
    g.id AS group_id,
    g.name AS group_name,
    g.description AS group_description,
    g.avatar_url AS group_avatar_url,
    g.category AS group_category,
    p.id AS inviter_id,
    p.full_name AS inviter_name,
    p.username AS inviter_username,
    p.avatar_url AS inviter_avatar_url,
    gi.status,
    gi.expires_at,
    gi.created_at
  FROM public.group_invitations gi
  JOIN public.groups g ON g.id = gi.group_id
  JOIN public.profiles p ON p.id = gi.creator_id
  WHERE gi.invitee_id = v_uid
    AND gi.status = 'pending'
    AND gi.revoked_at IS NULL
    AND gi.expires_at > NOW()
    AND NOT private.is_blocked_between(v_uid, gi.creator_id)
  ORDER BY gi.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.create_group_tx(TEXT, TEXT, TEXT, BOOLEAN, UUID[], TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_group_tx(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.invite_to_group_tx(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.respond_group_invitation_tx(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_group_member_role_tx(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.remove_or_leave_group_tx(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.close_group_tx(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_group_muted_tx(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_groups() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_group_members(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_group_invitations() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_group_tx(TEXT, TEXT, TEXT, BOOLEAN, UUID[], TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_group_tx(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.invite_to_group_tx(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.respond_group_invitation_tx(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_group_member_role_tx(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_or_leave_group_tx(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_group_tx(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_group_muted_tx(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_groups() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_group_members(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_group_invitations() TO authenticated;

-- =============================================================================
-- 6. ESTADOS EFÉMEROS 24H (statuses, status_views)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.statuses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL DEFAULT 'text' CHECK (media_type IN ('text', 'image', 'video')),
  content TEXT NOT NULL DEFAULT '',
  media_path TEXT,
  background_color TEXT DEFAULT '#087E8B',
  privacy_mode TEXT NOT NULL DEFAULT 'all_contacts' CHECK (
    privacy_mode IN ('all_contacts', 'selected_contacts', 'exclude_contacts')
  ),
  allowed_contact_ids UUID[] NOT NULL DEFAULT '{}',
  excluded_contact_ids UUID[] NOT NULL DEFAULT '{}',
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.statuses
  ADD COLUMN IF NOT EXISTS media_type TEXT DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS content TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS media_path TEXT,
  ADD COLUMN IF NOT EXISTS background_color TEXT DEFAULT '#087E8B',
  ADD COLUMN IF NOT EXISTS privacy_mode TEXT DEFAULT 'all_contacts',
  ADD COLUMN IF NOT EXISTS allowed_contact_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS excluded_contact_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  -- Garantir que estados antigos respeitam o teto estrito de 24h sem apagar dados
  UPDATE public.statuses
  SET expires_at = created_at + INTERVAL '24 hours'
  WHERE expires_at > created_at + INTERVAL '24 hours';

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.statuses'::regclass AND conname = 'statuses_content_len'
  ) THEN
    ALTER TABLE public.statuses
      ADD CONSTRAINT statuses_content_len CHECK (char_length(content) <= 700);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.statuses'::regclass AND conname = 'statuses_expiry_max_24h'
  ) THEN
    ALTER TABLE public.statuses
      ADD CONSTRAINT statuses_expiry_max_24h CHECK (expires_at <= created_at + INTERVAL '24 hours');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.statuses'::regclass AND conname = 'statuses_media_path_format'
  ) THEN
    ALTER TABLE public.statuses
      ADD CONSTRAINT statuses_media_path_format CHECK (
        media_path IS NULL
        OR (
          media_path NOT LIKE '%..%'
          AND media_path ~* '^tobe-status-media/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
        )
      );
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_statuses_user_expires ON public.statuses(user_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_statuses_expires_at ON public.statuses(expires_at);

CREATE TABLE IF NOT EXISTS public.status_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  status_id UUID NOT NULL REFERENCES public.statuses(id) ON DELETE CASCADE,
  viewer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reaction TEXT,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT status_views_unique UNIQUE (status_id, viewer_id)
);

CREATE INDEX IF NOT EXISTS idx_status_views_status ON public.status_views(status_id, viewed_at DESC);

-- Helper interno de 2 argumentos (revogado de authenticated/anon/PUBLIC)
CREATE OR REPLACE FUNCTION private.can_view_status(p_status_id UUID, p_viewer_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.statuses s
    WHERE s.id = p_status_id
      AND NOT private.is_user_suspended(p_viewer_id)
      AND (
        s.user_id = p_viewer_id
        OR (
          s.expires_at > NOW()
          AND NOT private.is_user_suspended(s.user_id)
          AND private.are_contacts(p_viewer_id, s.user_id)
          AND NOT private.is_blocked_between(p_viewer_id, s.user_id)
          AND (
            s.privacy_mode = 'all_contacts'
            OR (s.privacy_mode = 'selected_contacts' AND p_viewer_id = ANY(s.allowed_contact_ids))
            OR (s.privacy_mode = 'exclude_contacts' AND NOT (p_viewer_id = ANY(s.excluded_contact_ids)))
          )
        )
      )
  );
$$;
REVOKE ALL ON FUNCTION private.can_view_status(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- Wrapper RLS seguro vinculado exclusivamente a auth.uid()
CREATE OR REPLACE FUNCTION private.can_i_view_status(p_status_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_status_id IS NOT NULL
     AND private.can_view_status(p_status_id, auth.uid());
$$;
REVOKE ALL ON FUNCTION private.can_i_view_status(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.can_i_view_status(UUID) TO authenticated;

REVOKE ALL ON public.statuses FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.statuses TO authenticated;

REVOKE ALL ON public.status_views FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.status_views TO authenticated;

CREATE POLICY "statuses_authorized_select" ON public.statuses
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND (
      user_id = auth.uid()
      OR private.can_i_view_status(id)
    )
  );

CREATE POLICY "statuses_owner_insert" ON public.statuses
  FOR INSERT TO authenticated WITH CHECK (
    user_id = auth.uid()
    AND NOT private.am_i_suspended()
    AND expires_at > NOW()
    AND expires_at <= NOW() + INTERVAL '24 hours'
    AND (
      media_path IS NULL
      OR private.try_uuid(split_part(media_path, '/', 2)) = auth.uid()
    )
  );

CREATE POLICY "statuses_owner_delete" ON public.statuses
  FOR DELETE TO authenticated USING (
    user_id = auth.uid()
    AND NOT private.am_i_suspended()
  );

CREATE POLICY "status_views_authorized_select" ON public.status_views
  FOR SELECT TO authenticated USING (
    NOT private.am_i_suspended()
    AND (
      viewer_id = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.statuses s
        WHERE s.id = status_views.status_id AND s.user_id = auth.uid()
      )
    )
  );

CREATE OR REPLACE FUNCTION public.record_status_view_tx(p_status_id UUID, p_reaction TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_author_id UUID;
  v_already_viewed BOOLEAN := FALSE;
  v_prev_reaction TEXT;
  v_viewer_name TEXT;
  v_clean_reaction TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;
  IF private.is_user_suspended(v_uid) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;
  IF NOT private.can_view_status(p_status_id, v_uid) THEN
    RAISE EXCEPTION 'Estado indisponível ou sem permissão de visualização.';
  END IF;

  SELECT s.user_id INTO v_author_id FROM public.statuses s WHERE s.id = p_status_id;
  IF v_author_id IS NULL OR v_author_id = v_uid THEN
    RETURN;
  END IF;

  v_clean_reaction := NULLIF(substr(pg_catalog.btrim(COALESCE(p_reaction, '')), 1, 16), '');

  PERFORM pg_advisory_xact_lock(hashtext('status_view:' || p_status_id::text || ':' || v_uid::text));

  SELECT TRUE, sv.reaction
  INTO v_already_viewed, v_prev_reaction
  FROM public.status_views sv
  WHERE sv.status_id = p_status_id AND sv.viewer_id = v_uid
  FOR UPDATE;

  INSERT INTO public.status_views (status_id, viewer_id, reaction, viewed_at)
  VALUES (p_status_id, v_uid, v_clean_reaction, NOW())
  ON CONFLICT (status_id, viewer_id) DO UPDATE
  SET reaction = COALESCE(EXCLUDED.reaction, public.status_views.reaction);

  IF NOT COALESCE(v_already_viewed, FALSE)
     OR (v_clean_reaction IS NOT NULL AND v_clean_reaction IS DISTINCT FROM v_prev_reaction) THEN
    SELECT COALESCE(NULLIF(pg_catalog.btrim(full_name), ''), username, 'Contacto')
    INTO v_viewer_name
    FROM public.profiles
    WHERE id = v_uid;

    INSERT INTO public.notifications (user_id, kind, title, body, reference_id)
    VALUES (
      v_author_id,
      'status_view',
      CASE WHEN v_clean_reaction IS NOT NULL THEN 'Reação ao seu estado' ELSE 'Estado visualizado' END,
      CASE
        WHEN v_clean_reaction IS NOT NULL THEN v_viewer_name || ' reagiu (' || v_clean_reaction || ') ao seu estado.'
        ELSE v_viewer_name || ' visualizou o seu estado.'
      END,
      p_status_id
    );
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.cleanup_expired_statuses_tx()
RETURNS TABLE (deleted_media_path TEXT)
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

  RETURN QUERY
  WITH deleted AS (
    DELETE FROM public.statuses s
    WHERE s.user_id = v_uid
      AND s.expires_at <= NOW()
    RETURNING s.media_path
  )
  SELECT d.media_path
  FROM deleted d
  WHERE d.media_path IS NOT NULL;
END;
$$;

-- Registo interno de objetos Storage órfãos de estados expirados para remoção
-- assíncrona via Supabase Storage API (Edge Function com service_role + pg_cron),
-- evitando DELETE direto em storage.objects que não remove blobs S3.
CREATE TABLE IF NOT EXISTS private.orphaned_storage_objects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_path TEXT NOT NULL UNIQUE,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);
REVOKE ALL ON TABLE private.orphaned_storage_objects FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.purge_expired_statuses()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  v_deleted INTEGER := 0;
BEGIN
  WITH purged AS (
    DELETE FROM public.statuses
    WHERE expires_at <= NOW() - INTERVAL '1 hour'
    RETURNING media_path
  ),
  queued AS (
    INSERT INTO private.orphaned_storage_objects (storage_path)
    SELECT p.media_path
    FROM purged p
    WHERE p.media_path IS NOT NULL
    ON CONFLICT (storage_path) DO NOTHING
  )
  SELECT count(*)::integer INTO v_deleted FROM purged;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.record_status_view_tx(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_expired_statuses_tx() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.purge_expired_statuses() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.record_status_view_tx(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_statuses_tx() TO authenticated;

NOTIFY pgrst, 'reload schema';
