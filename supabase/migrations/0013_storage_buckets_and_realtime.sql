-- =============================================================================
-- TOBE Migration 0013: Storage Privado (4 Buckets), Barreiras RESTRICTIVE e Realtime Seletivo
-- =============================================================================
-- Objetivo:
--   - Garantir todos os 4 buckets estritamente privados (`public = FALSE`),
--     preservando limites/MIME existentes nos 3 buckets já existentes e
--     configurando `tobe-group-media`.
--   - Auditar políticas em `storage.objects` (preservando buckets não-TOBE e
--     roles de serviço) e aplicar barreiras `AS RESTRICTIVE` + políticas TOBE
--     usando exclusivamente wrappers `private.am_i_*` / `private.can_i_*`.
--   - Aplicar `REPLICA IDENTITY` seletivo (`FULL` apenas nas 5 tabelas com
--     filtros de subscrição Realtime por colunas não-PK; `DEFAULT` nas 10 restantes)
--     e validar/subscrever todas as 15 tabelas na publicação `supabase_realtime`.
-- =============================================================================

-- =============================================================================
-- 1. HELPERS PRIVADOS DE STORAGE (2 args revogados; wrappers auth.uid() granted)
-- =============================================================================
CREATE OR REPLACE FUNCTION private.can_view_avatar(p_viewer_id UUID, p_owner_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT
    p_viewer_id IS NOT NULL
    AND p_owner_id IS NOT NULL
    AND NOT private.is_user_suspended(p_viewer_id)
    AND (
      p_viewer_id = p_owner_id
      OR (
        NOT private.is_blocked_between(p_viewer_id, p_owner_id)
        AND (
          private.are_contacts(p_viewer_id, p_owner_id)
          OR private.shares_conversation(p_viewer_id, p_owner_id)
          OR private.shares_group(p_viewer_id, p_owner_id)
          OR private.has_pending_request_with(p_viewer_id, p_owner_id)
          OR EXISTS (
            SELECT 1 FROM public.group_invitations gi
            WHERE gi.status = 'pending'
              AND gi.revoked_at IS NULL
              AND gi.expires_at > NOW()
              AND (
                (gi.invitee_id = p_viewer_id AND gi.creator_id = p_owner_id)
                OR (gi.invitee_id = p_owner_id AND gi.creator_id = p_viewer_id)
              )
          )
        )
      )
    );
$$;
REVOKE ALL ON FUNCTION private.can_view_avatar(UUID, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.can_i_view_avatar(p_owner_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_owner_id IS NOT NULL
     AND private.can_view_avatar(auth.uid(), p_owner_id);
$$;
REVOKE ALL ON FUNCTION private.can_i_view_avatar(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.can_i_view_avatar(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION private.can_i_upload_chat_media(p_conversation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_conversation_id IS NOT NULL
     AND NOT private.is_user_suspended(auth.uid())
     AND private.is_conversation_member(p_conversation_id, auth.uid())
     AND NOT EXISTS (
       SELECT 1
       FROM public.conversation_members cm_other
       JOIN public.conversations c ON c.id = cm_other.conversation_id
       WHERE cm_other.conversation_id = p_conversation_id
         AND cm_other.user_id <> auth.uid()
         AND c.kind = 'direct'
         AND private.is_blocked_between(auth.uid(), cm_other.user_id)
     );
$$;
REVOKE ALL ON FUNCTION private.can_i_upload_chat_media(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.can_i_upload_chat_media(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION private.can_i_view_status_media(p_object_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_object_name IS NOT NULL
     AND NOT private.is_user_suspended(auth.uid())
     AND array_length(storage.foldername(p_object_name), 1) = 1
     AND private.try_uuid((storage.foldername(p_object_name))[1]) IS NOT NULL
     AND (
       auth.uid() = private.try_uuid((storage.foldername(p_object_name))[1])
       OR EXISTS (
         SELECT 1
         FROM public.statuses s
         WHERE s.media_path = ('tobe-status-media/' || p_object_name)
           AND s.expires_at > NOW()
           AND private.can_view_status(s.id, auth.uid())
       )
     );
$$;
REVOKE ALL ON FUNCTION private.can_i_view_status_media(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.can_i_view_status_media(TEXT) TO authenticated;

-- =============================================================================
-- 2. BUCKETS PRIVADOS (public = FALSE, preservando configurações remotas)
-- =============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('tobe-avatars', 'tobe-avatars', FALSE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('tobe-chat-media', 'tobe-chat-media', FALSE, 52428800, ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'audio/webm', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'application/pdf', 'text/plain']),
  ('tobe-status-media', 'tobe-status-media', FALSE, 20971520, ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']),
  ('tobe-group-media', 'tobe-group-media', FALSE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = COALESCE(storage.buckets.file_size_limit, EXCLUDED.file_size_limit),
  allowed_mime_types = COALESCE(storage.buckets.allowed_mime_types, EXCLUDED.allowed_mime_types);

-- =============================================================================
-- 3. AUDITORIA E LIMPEZA SELETIVA DE POLÍTICAS EM storage.objects
-- =============================================================================
DO $$
DECLARE
  v_pol RECORD;
  v_expr TEXT;
  v_non_tobe_expr TEXT;
BEGIN
  FOR v_pol IN
    SELECT schemaname, tablename, policyname, roles, cmd, permissive, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
    ORDER BY policyname
  LOOP
    RAISE NOTICE 'Inventário Storage %.% -> % (cmd=%, permissive=%, roles=%)',
      v_pol.schemaname, v_pol.tablename, v_pol.policyname, v_pol.cmd, v_pol.permissive, v_pol.roles;

    IF v_pol.roles <@ ARRAY['service_role', 'supabase_admin', 'supabase_auth_admin', 'postgres', 'authenticator']::name[] THEN
      RAISE NOTICE 'Preservando política Storage de serviço: %', v_pol.policyname;
    ELSIF v_pol.policyname ~* '^tobe_' THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', v_pol.policyname);
    ELSE
      v_expr := COALESCE(v_pol.qual, '') || ' ' || COALESCE(v_pol.with_check, '');
      IF v_expr ~* '(tobe-avatars|tobe-chat-media|tobe-status-media|tobe-group-media)' THEN
        v_non_tobe_expr := regexp_replace(
          v_expr,
          '''(tobe-avatars|tobe-chat-media|tobe-status-media|tobe-group-media)''',
          '',
          'gi'
        );
        IF v_non_tobe_expr !~* 'bucket_id' THEN
          RAISE NOTICE 'Substituindo política TOBE legada em storage.objects: %', v_pol.policyname;
          EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', v_pol.policyname);
        ELSE
          RAISE WARNING 'Política mista em storage.objects (%) menciona buckets TOBE e outros buckets; preservada para revisão manual.', v_pol.policyname;
        END IF;
      ELSIF v_expr !~* 'bucket_id' THEN
        RAISE WARNING 'Política Storage externa sem filtro de bucket_id detetada em storage.objects: % (cmd=%, roles=%). Preservada, mas verifique se permite acesso indevido fora da barreira RESTRICTIVE.', v_pol.policyname, v_pol.cmd, v_pol.roles;
      ELSE
        RAISE NOTICE 'Preservando política Storage de bucket não-TOBE: %', v_pol.policyname;
      END IF;
    END IF;
  END LOOP;
END;
$$;

-- =============================================================================
-- 4. BARREIRAS AS RESTRICTIVE PARA OS 4 BUCKETS TOBE (preservando outros buckets)
-- =============================================================================
-- Barreira explícita para anon (sem depender do schema private nem bloquear buckets não-TOBE)
DROP POLICY IF EXISTS "tobe_buckets_restrictive_anon_select" ON storage.objects;
CREATE POLICY "tobe_buckets_restrictive_anon_select" ON storage.objects
  AS RESTRICTIVE FOR SELECT TO anon USING (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
  );

DROP POLICY IF EXISTS "tobe_buckets_restrictive_anon_insert" ON storage.objects;
CREATE POLICY "tobe_buckets_restrictive_anon_insert" ON storage.objects
  AS RESTRICTIVE FOR INSERT TO anon WITH CHECK (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
  );

DROP POLICY IF EXISTS "tobe_buckets_restrictive_anon_update" ON storage.objects;
CREATE POLICY "tobe_buckets_restrictive_anon_update" ON storage.objects
  AS RESTRICTIVE FOR UPDATE TO anon USING (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
  )
  WITH CHECK (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
  );

DROP POLICY IF EXISTS "tobe_buckets_restrictive_anon_delete" ON storage.objects;
CREATE POLICY "tobe_buckets_restrictive_anon_delete" ON storage.objects
  AS RESTRICTIVE FOR DELETE TO anon USING (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
  );

-- Barreira explícita para authenticated (impede bypass por políticas legadas permissivas)
DROP POLICY IF EXISTS "tobe_buckets_restrictive_select" ON storage.objects;
CREATE POLICY "tobe_buckets_restrictive_select" ON storage.objects
  AS RESTRICTIVE FOR SELECT TO authenticated USING (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
    OR (
      auth.uid() IS NOT NULL
      AND NOT private.am_i_suspended()
      AND name NOT LIKE '%..%'
      AND (
        (
          bucket_id = 'tobe-avatars'
          AND array_length(storage.foldername(name), 1) = 1
          AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
          AND private.can_i_view_avatar(private.try_uuid((storage.foldername(name))[1]))
        )
        OR (
          bucket_id = 'tobe-chat-media'
          AND array_length(storage.foldername(name), 1) = 2
          AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
          AND private.am_i_conversation_member(private.try_uuid((storage.foldername(name))[1]))
        )
        OR (
          bucket_id = 'tobe-status-media'
          AND private.can_i_view_status_media(name)
        )
        OR (
          bucket_id = 'tobe-group-media'
          AND array_length(storage.foldername(name), 1) = 2
          AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
          AND private.am_i_group_member(private.try_uuid((storage.foldername(name))[1]))
        )
      )
    )
  );

DROP POLICY IF EXISTS "tobe_buckets_restrictive_insert" ON storage.objects;
CREATE POLICY "tobe_buckets_restrictive_insert" ON storage.objects
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
    OR (
      auth.uid() IS NOT NULL
      AND NOT private.am_i_suspended()
      AND name NOT LIKE '%..%'
      AND (
        (
          bucket_id = 'tobe-avatars'
          AND array_length(storage.foldername(name), 1) = 1
          AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
          AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
        )
        OR (
          bucket_id = 'tobe-chat-media'
          AND array_length(storage.foldername(name), 1) = 2
          AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
          AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
          AND private.can_i_upload_chat_media(private.try_uuid((storage.foldername(name))[1]))
        )
        OR (
          bucket_id = 'tobe-status-media'
          AND array_length(storage.foldername(name), 1) = 1
          AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
          AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
        )
        OR (
          bucket_id = 'tobe-group-media'
          AND array_length(storage.foldername(name), 1) = 2
          AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
          AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
          AND private.am_i_group_admin(private.try_uuid((storage.foldername(name))[1]))
        )
      )
    )
  );

DROP POLICY IF EXISTS "tobe_buckets_restrictive_update" ON storage.objects;
CREATE POLICY "tobe_buckets_restrictive_update" ON storage.objects
  AS RESTRICTIVE FOR UPDATE TO authenticated USING (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
    OR (
      auth.uid() IS NOT NULL
      AND NOT private.am_i_suspended()
      AND (
        (
          bucket_id = 'tobe-avatars'
          AND array_length(storage.foldername(name), 1) = 1
          AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
        )
        OR (
          bucket_id = 'tobe-group-media'
          AND array_length(storage.foldername(name), 1) = 2
          AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
          AND private.am_i_group_admin(private.try_uuid((storage.foldername(name))[1]))
        )
      )
    )
  )
  WITH CHECK (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
    OR (
      auth.uid() IS NOT NULL
      AND NOT private.am_i_suspended()
      AND name NOT LIKE '%..%'
      AND (
        (
          bucket_id = 'tobe-avatars'
          AND array_length(storage.foldername(name), 1) = 1
          AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
          AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
        )
        OR (
          bucket_id = 'tobe-group-media'
          AND array_length(storage.foldername(name), 1) = 2
          AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
          AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
          AND private.am_i_group_admin(private.try_uuid((storage.foldername(name))[1]))
        )
      )
    )
  );

DROP POLICY IF EXISTS "tobe_buckets_restrictive_delete" ON storage.objects;
CREATE POLICY "tobe_buckets_restrictive_delete" ON storage.objects
  AS RESTRICTIVE FOR DELETE TO authenticated USING (
    bucket_id NOT IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')
    OR (
      auth.uid() IS NOT NULL
      AND NOT private.am_i_suspended()
      AND (
        (
          bucket_id = 'tobe-avatars'
          AND array_length(storage.foldername(name), 1) = 1
          AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
        )
        OR (
          bucket_id = 'tobe-chat-media'
          AND array_length(storage.foldername(name), 1) = 2
          AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
        )
        OR (
          bucket_id = 'tobe-status-media'
          AND array_length(storage.foldername(name), 1) = 1
          AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
        )
        OR (
          bucket_id = 'tobe-group-media'
          AND array_length(storage.foldername(name), 1) = 2
          AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
          AND private.am_i_group_admin(private.try_uuid((storage.foldername(name))[1]))
        )
      )
    )
  );

-- =============================================================================
-- 5. POLÍTICAS PERMISSIVAS TOBE — tobe-avatars (<user_id>/<ficheiro>)
-- =============================================================================
CREATE POLICY "tobe_avatars_insert_own" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-avatars'
    AND NOT private.am_i_suspended()
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 1
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

CREATE POLICY "tobe_avatars_update_own" ON storage.objects
  FOR UPDATE TO authenticated USING (
    bucket_id = 'tobe-avatars'
    AND NOT private.am_i_suspended()
    AND array_length(storage.foldername(name), 1) = 1
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  )
  WITH CHECK (
    bucket_id = 'tobe-avatars'
    AND NOT private.am_i_suspended()
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 1
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

CREATE POLICY "tobe_avatars_delete_own" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-avatars'
    AND NOT private.am_i_suspended()
    AND array_length(storage.foldername(name), 1) = 1
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

CREATE POLICY "tobe_avatars_select_authorized" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-avatars'
    AND NOT private.am_i_suspended()
    AND array_length(storage.foldername(name), 1) = 1
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.can_i_view_avatar(private.try_uuid((storage.foldername(name))[1]))
  );

-- =============================================================================
-- 6. POLÍTICAS PERMISSIVAS TOBE — tobe-chat-media (<conversation_id>/<user_id>/<ficheiro>)
-- =============================================================================
CREATE POLICY "tobe_chat_media_insert_member" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-chat-media'
    AND NOT private.am_i_suspended()
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 2
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
    AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.can_i_upload_chat_media(private.try_uuid((storage.foldername(name))[1]))
  );

CREATE POLICY "tobe_chat_media_select_member" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-chat-media'
    AND NOT private.am_i_suspended()
    AND array_length(storage.foldername(name), 1) = 2
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.am_i_conversation_member(private.try_uuid((storage.foldername(name))[1]))
  );

CREATE POLICY "tobe_chat_media_delete_own" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-chat-media'
    AND NOT private.am_i_suspended()
    AND array_length(storage.foldername(name), 1) = 2
    AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
  );

-- =============================================================================
-- 7. POLÍTICAS PERMISSIVAS TOBE — tobe-status-media (<user_id>/<ficheiro>)
-- =============================================================================
CREATE POLICY "tobe_status_media_insert_own" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-status-media'
    AND NOT private.am_i_suspended()
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 1
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

CREATE POLICY "tobe_status_media_delete_own" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-status-media'
    AND NOT private.am_i_suspended()
    AND array_length(storage.foldername(name), 1) = 1
    AND auth.uid() = private.try_uuid((storage.foldername(name))[1])
  );

CREATE POLICY "tobe_status_media_select_authorized" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-status-media'
    AND NOT private.am_i_suspended()
    AND name NOT LIKE '%..%'
    AND private.can_i_view_status_media(name)
  );

-- =============================================================================
-- 8. POLÍTICAS PERMISSIVAS TOBE — tobe-group-media (<group_id>/<user_id>/<ficheiro>)
-- =============================================================================
CREATE POLICY "tobe_group_media_insert_admin" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-group-media'
    AND NOT private.am_i_suspended()
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 2
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
    AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.am_i_group_admin(private.try_uuid((storage.foldername(name))[1]))
  );

CREATE POLICY "tobe_group_media_update_admin" ON storage.objects
  FOR UPDATE TO authenticated USING (
    bucket_id = 'tobe-group-media'
    AND NOT private.am_i_suspended()
    AND array_length(storage.foldername(name), 1) = 2
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.am_i_group_admin(private.try_uuid((storage.foldername(name))[1]))
  )
  WITH CHECK (
    bucket_id = 'tobe-group-media'
    AND NOT private.am_i_suspended()
    AND name NOT LIKE '%..%'
    AND array_length(storage.foldername(name), 1) = 2
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$'
    AND auth.uid() = private.try_uuid((storage.foldername(name))[2])
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.am_i_group_admin(private.try_uuid((storage.foldername(name))[1]))
  );

CREATE POLICY "tobe_group_media_delete_admin" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-group-media'
    AND NOT private.am_i_suspended()
    AND array_length(storage.foldername(name), 1) = 2
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.am_i_group_admin(private.try_uuid((storage.foldername(name))[1]))
  );

CREATE POLICY "tobe_group_media_select_member" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-group-media'
    AND NOT private.am_i_suspended()
    AND array_length(storage.foldername(name), 1) = 2
    AND private.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND private.am_i_group_member(private.try_uuid((storage.foldername(name))[1]))
  );

-- =============================================================================
-- 9. SUPABASE REALTIME SELETIVO (REPLICA IDENTITY + publicação supabase_realtime)
-- =============================================================================
DO $$
DECLARE
  t TEXT;
  v_full_tables TEXT[] := ARRAY[
    'conversation_members',
    'contacts',
    'messages',
    'group_members',
    'notifications'
  ];
  v_default_tables TEXT[] := ARRAY[
    'profiles',
    'contact_requests',
    'blocked_users',
    'conversations',
    'message_reactions',
    'message_receipts',
    'groups',
    'group_invitations',
    'statuses',
    'status_views'
  ];
  v_all_realtime_tables TEXT[] := ARRAY[
    'profiles',
    'contact_requests',
    'contacts',
    'blocked_users',
    'conversations',
    'conversation_members',
    'messages',
    'message_reactions',
    'message_receipts',
    'groups',
    'group_members',
    'group_invitations',
    'statuses',
    'status_views',
    'notifications'
  ];
BEGIN
  -- FULL apenas nas 5 tabelas que possuem filtros Realtime por colunas não-PK (user_id / conversation_id)
  FOREACH t IN ARRAY v_full_tables LOOP
    IF pg_catalog.to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL', t);
    ELSE
      RAISE WARNING 'Tabela esperada para REPLICA IDENTITY FULL não existe: public.%', t;
    END IF;
  END LOOP;

  -- DEFAULT nas 10 restantes (apenas invalidam caches por evento sem filtro não-PK ou leitura de payload.old)
  FOREACH t IN ARRAY v_default_tables LOOP
    IF pg_catalog.to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY DEFAULT', t);
    ELSE
      RAISE WARNING 'Tabela esperada para REPLICA IDENTITY DEFAULT não existe: public.%', t;
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE WARNING 'Publicação supabase_realtime não encontrada neste servidor PostgreSQL. Nenhuma tabela foi subscrita.';
  ELSE
    FOREACH t IN ARRAY v_all_realtime_tables LOOP
      IF pg_catalog.to_regclass('public.' || t) IS NULL THEN
        RAISE WARNING 'Tabela Realtime esperada não existe: public.%', t;
      ELSIF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
      END IF;
    END LOOP;
  END IF;
END;
$$;

-- =============================================================================
-- 10. LIMPEZA PÓS-STORAGE DAS FUNÇÕES INTERNAS LEGADAS NO SCHEMA PUBLIC
-- =============================================================================
DO $$
DECLARE
  fn TEXT;
  legacy_public_fns TEXT[] := ARRAY[
    'public.try_uuid(text)',
    'public.is_user_suspended(uuid)',
    'public.is_blocked_between(uuid, uuid)',
    'public.are_contacts(uuid, uuid)',
    'public.is_conversation_member(uuid, uuid)',
    'public.shares_conversation(uuid, uuid)'
  ];
BEGIN
  FOREACH fn IN ARRAY legacy_public_fns LOOP
    IF to_regprocedure(fn) IS NOT NULL THEN
      BEGIN
        EXECUTE format('DROP FUNCTION %s', fn);
      EXCEPTION WHEN dependent_objects_still_exist THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
      END;
    END IF;
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
