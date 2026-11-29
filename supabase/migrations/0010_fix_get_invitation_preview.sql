-- =============================================================================
-- TOBE Migration 0010: Correção idempotente de public.get_invitation_preview
-- =============================================================================
-- Objetivo:
--   Criar/atualizar exclusivamente a RPC public.get_invitation_preview(p_token_hash TEXT)
--   compatível com src/services/supabaseData.ts, mantendo o fluxo de aprovação mútua
--   (pré-visualização não aceita nem confirma o convite) e sem alterar políticas RLS,
--   tabelas ou funções não relacionadas.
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
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_inv public.invitations%ROWTYPE;
  v_inv_json JSONB;
  v_inviter_id UUID;
  v_invitee_id UUID;
  v_inv_status TEXT;
  v_caller_suspended BOOLEAN := FALSE;
  v_inviter_suspended BOOLEAN := FALSE;
  v_is_blocked BOOLEAN := FALSE;
  v_are_contacts BOOLEAN := FALSE;
  v_inviter_full_name TEXT;
  v_inviter_username TEXT;
  v_inviter_avatar_url TEXT;
BEGIN
  -- 1. Exigir sessão autenticada (nunca expor dados a utilizadores anónimos)
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;

  -- 2. Verificar se o utilizador autenticado está suspenso
  SELECT COALESCE((pg_catalog.to_jsonb(p)->>'is_suspended')::BOOLEAN, FALSE)
  INTO v_caller_suspended
  FROM public.profiles AS p
  WHERE p.id = v_uid;

  IF COALESCE(v_caller_suspended, FALSE) THEN
    RAISE EXCEPTION 'Conta suspensa.';
  END IF;

  -- 3. Validar formato SHA-256 hex (64 caracteres); nunca aceitar token em claro
  IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Token de convite inválido.';
  END IF;

  -- 4. Procurar o convite exclusivamente pelo token_hash
  SELECT *
  INTO v_inv
  FROM public.invitations AS inv
  WHERE inv.token_hash = p_token_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Convite não encontrado.';
  END IF;

  v_inv_json := pg_catalog.to_jsonb(v_inv);
  v_inviter_id := COALESCE(
    NULLIF(v_inv_json->>'creator_id', '')::UUID,
    NULLIF(v_inv_json->>'inviter_id', '')::UUID
  );
  v_invitee_id := NULLIF(v_inv_json->>'invitee_id', '')::UUID;
  v_inv_status := LOWER(COALESCE(v_inv_json->>'status', ''));

  IF v_inviter_id IS NULL THEN
    RAISE EXCEPTION 'Convite inválido.';
  END IF;

  -- 5. Validar revogação, expiração, utilizações disponíveis e destinatário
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

  IF v_inviter_id = v_uid THEN
    RAISE EXCEPTION 'Não pode aceitar o seu próprio convite.';
  END IF;

  -- 6. Verificar estado do criador, bloqueios e contactos já existentes
  SELECT
    COALESCE((pg_catalog.to_jsonb(p)->>'is_suspended')::BOOLEAN, FALSE),
    COALESCE(NULLIF(trim(p.full_name), ''), p.username, 'Utilizador'),
    COALESCE(p.username, 'utilizador'),
    p.avatar_url
  INTO
    v_inviter_suspended,
    v_inviter_full_name,
    v_inviter_username,
    v_inviter_avatar_url
  FROM public.profiles AS p
  WHERE p.id = v_inviter_id;

  IF NOT FOUND OR COALESCE(v_inviter_suspended, FALSE) THEN
    RAISE EXCEPTION 'Convite indisponível.';
  END IF;

  IF pg_catalog.to_regclass('public.blocked_users') IS NOT NULL THEN
    EXECUTE '
      SELECT EXISTS (
        SELECT 1
        FROM public.blocked_users AS bu
        WHERE (bu.blocker_id = $1 AND bu.blocked_id = $2)
           OR (bu.blocker_id = $2 AND bu.blocked_id = $1)
      )
    '
    INTO v_is_blocked
    USING v_inviter_id, v_uid;

    IF COALESCE(v_is_blocked, FALSE) THEN
      RAISE EXCEPTION 'Ligação bloqueada entre utilizadores.';
    END IF;
  END IF;

  IF pg_catalog.to_regclass('public.contacts') IS NOT NULL THEN
    EXECUTE '
      SELECT EXISTS (
        SELECT 1
        FROM public.contacts AS c1
        WHERE c1.user_id = $1 AND c1.contact_user_id = $2
      ) AND EXISTS (
        SELECT 1
        FROM public.contacts AS c2
        WHERE c2.user_id = $2 AND c2.contact_user_id = $1
      )
    '
    INTO v_are_contacts
    USING v_inviter_id, v_uid;

    IF COALESCE(v_are_contacts, FALSE) THEN
      RAISE EXCEPTION 'Estes utilizadores já são contactos.';
    END IF;
  END IF;

  -- 7. Devolver apenas metadados mínimos de pré-visualização (sem dados privados e sem aceitar)
  RETURN QUERY
  SELECT
    v_inv.id AS invitation_id,
    COALESCE(v_inv.label, '')::TEXT AS label,
    v_inv.expires_at,
    v_inviter_full_name::TEXT AS inviter_full_name,
    v_inviter_username::TEXT AS inviter_username,
    v_inviter_avatar_url::TEXT AS inviter_avatar_url;
END;
$$;

-- Permissões restritas exclusivamente a utilizadores autenticados (sem PUBLIC nem anon)
REVOKE ALL ON FUNCTION public.get_invitation_preview(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_invitation_preview(TEXT) TO authenticated;

-- Atualizar imediatamente a schema cache do PostgREST no Supabase
NOTIFY pgrst, 'reload schema';
