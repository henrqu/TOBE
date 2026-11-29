-- TOBE Migration 0008: Private Storage Buckets (tobe-avatars, tobe-chat-media, tobe-status-media),
-- Storage RLS Policies, and Mutual-Approval Invite / Block RPC Functions

-- 1. Create strictly PRIVATE storage buckets (public = FALSE)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('tobe-avatars', 'tobe-avatars', FALSE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('tobe-chat-media', 'tobe-chat-media', FALSE, 52428800, ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'audio/webm', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'application/pdf', 'text/plain']),
  ('tobe-status-media', 'tobe-status-media', FALSE, 20971520, ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'])
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Safe UUID parser so malformed folder names fail RLS cleanly instead of raising 22P02
CREATE OR REPLACE FUNCTION public.try_uuid(p_text TEXT)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_text::uuid
    ELSE NULL
  END;
$$;

-- 2. Storage Policies for tobe-avatars (path convention: <user_id>/<filename>)
DROP POLICY IF EXISTS "tobe_avatars_insert_own" ON storage.objects;
CREATE POLICY "tobe_avatars_insert_own" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-avatars'
    AND auth.uid() = public.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_avatars_update_own" ON storage.objects;
CREATE POLICY "tobe_avatars_update_own" ON storage.objects
  FOR UPDATE TO authenticated USING (
    bucket_id = 'tobe-avatars'
    AND auth.uid() = public.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_avatars_delete_own" ON storage.objects;
CREATE POLICY "tobe_avatars_delete_own" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-avatars'
    AND auth.uid() = public.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_avatars_select_authorized" ON storage.objects;
CREATE POLICY "tobe_avatars_select_authorized" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-avatars'
    AND public.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND (
      auth.uid() = public.try_uuid((storage.foldername(name))[1])
      OR public.are_contacts(auth.uid(), public.try_uuid((storage.foldername(name))[1]))
      OR public.shares_conversation(auth.uid(), public.try_uuid((storage.foldername(name))[1]))
    )
  );

-- 3. Storage Policies for tobe-chat-media (path convention: <conversation_id>/<user_id>/<filename>)
DROP POLICY IF EXISTS "tobe_chat_media_insert_member" ON storage.objects;
CREATE POLICY "tobe_chat_media_insert_member" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-chat-media'
    AND auth.uid() = public.try_uuid((storage.foldername(name))[2])
    AND public.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND public.is_conversation_member(public.try_uuid((storage.foldername(name))[1]), auth.uid())
  );

DROP POLICY IF EXISTS "tobe_chat_media_select_member" ON storage.objects;
CREATE POLICY "tobe_chat_media_select_member" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-chat-media'
    AND public.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND public.is_conversation_member(public.try_uuid((storage.foldername(name))[1]), auth.uid())
  );

DROP POLICY IF EXISTS "tobe_chat_media_delete_own" ON storage.objects;
CREATE POLICY "tobe_chat_media_delete_own" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-chat-media'
    AND auth.uid() = public.try_uuid((storage.foldername(name))[2])
  );

-- 4. Storage Policies for tobe-status-media (path convention: <user_id>/<filename>)
DROP POLICY IF EXISTS "tobe_status_media_insert_own" ON storage.objects;
CREATE POLICY "tobe_status_media_insert_own" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'tobe-status-media'
    AND auth.uid() = public.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_status_media_delete_own" ON storage.objects;
CREATE POLICY "tobe_status_media_delete_own" ON storage.objects
  FOR DELETE TO authenticated USING (
    bucket_id = 'tobe-status-media'
    AND auth.uid() = public.try_uuid((storage.foldername(name))[1])
  );

DROP POLICY IF EXISTS "tobe_status_media_select_authorized" ON storage.objects;
CREATE POLICY "tobe_status_media_select_authorized" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'tobe-status-media'
    AND public.try_uuid((storage.foldername(name))[1]) IS NOT NULL
    AND (
      auth.uid() = public.try_uuid((storage.foldername(name))[1])
      OR (
        public.are_contacts(auth.uid(), public.try_uuid((storage.foldername(name))[1]))
        AND NOT public.is_blocked_between(auth.uid(), public.try_uuid((storage.foldername(name))[1]))
      )
    )
  );

-- 5. Transactional RPC: Safe invitation preview without public invitations SELECT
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
SET search_path = public
AS $$
DECLARE
  v_inv public.invitations%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT * INTO v_inv FROM public.invitations WHERE token_hash = p_token_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Convite não encontrado';
  END IF;
  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Convite cancelado';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Convite expirado';
  END IF;
  IF v_inv.uses_count >= v_inv.max_uses THEN
    RAISE EXCEPTION 'Convite já utilizado';
  END IF;
  IF v_inv.creator_id = auth.uid() THEN
    RAISE EXCEPTION 'Não pode aceitar o seu próprio convite';
  END IF;
  IF public.is_blocked_between(v_inv.creator_id, auth.uid()) THEN
    RAISE EXCEPTION 'Ligação bloqueada entre utilizadores';
  END IF;
  IF public.are_contacts(v_inv.creator_id, auth.uid()) THEN
    RAISE EXCEPTION 'Contacto já estabelecido';
  END IF;

  RETURN QUERY
  SELECT v_inv.id, v_inv.label, v_inv.expires_at, p.full_name, p.username, p.avatar_url
  FROM public.profiles p
  WHERE p.id = v_inv.creator_id;
END;
$$;

-- 6. Transactional RPC: Recipient opens an invite token and submits initial acceptance
CREATE OR REPLACE FUNCTION public.accept_invitation_recipient(p_token_hash TEXT, p_decision TEXT DEFAULT 'accept')
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invite public.invitations%ROWTYPE;
  v_req_id UUID;
  v_next_state TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT * INTO v_invite
  FROM public.invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Convite não encontrado';
  END IF;
  IF v_invite.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Convite cancelado';
  END IF;
  IF v_invite.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Convite expirado';
  END IF;
  IF v_invite.uses_count >= v_invite.max_uses THEN
    RAISE EXCEPTION 'Convite já utilizado';
  END IF;
  IF v_invite.creator_id = auth.uid() THEN
    RAISE EXCEPTION 'Não é possível autoaprovar o próprio convite';
  END IF;
  IF public.is_blocked_between(v_invite.creator_id, auth.uid()) THEN
    RAISE EXCEPTION 'Ligação bloqueada entre utilizadores';
  END IF;
  IF public.are_contacts(v_invite.creator_id, auth.uid()) THEN
    RAISE EXCEPTION 'Contacto já estabelecido';
  END IF;

  v_next_state := CASE WHEN p_decision = 'reject' THEN 'rejected' ELSE 'pending_initiator' END;

  INSERT INTO public.contact_requests (invitation_id, initiator_id, recipient_id, state, recipient_responded_at)
  VALUES (v_invite.id, v_invite.creator_id, auth.uid(), v_next_state, NOW())
  RETURNING id INTO v_req_id;

  UPDATE public.invitations
  SET uses_count = uses_count + 1
  WHERE id = v_invite.id;

  IF v_next_state = 'pending_initiator' THEN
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

-- 7. Transactional RPC: Initiator performs final mutual approval
CREATE OR REPLACE FUNCTION public.confirm_invitation_initiator(p_request_id UUID, p_approve BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.contact_requests%ROWTYPE;
  v_pair_key TEXT;
  v_conv_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT * INTO v_req
  FROM public.contact_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado';
  END IF;
  IF v_req.initiator_id <> auth.uid() THEN
    RAISE EXCEPTION 'Apenas o criador do convite pode confirmar';
  END IF;
  IF v_req.state <> 'pending_initiator' THEN
    RAISE EXCEPTION 'Estado de pedido inválido';
  END IF;
  IF public.is_blocked_between(v_req.initiator_id, v_req.recipient_id) THEN
    RAISE EXCEPTION 'Utilizador bloqueado';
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
  VALUES (v_req.initiator_id, v_req.recipient_id), (v_req.recipient_id, v_req.initiator_id)
  ON CONFLICT DO NOTHING;

  v_pair_key := LEAST(v_req.initiator_id::text, v_req.recipient_id::text) || ':' || GREATEST(v_req.initiator_id::text, v_req.recipient_id::text);
  INSERT INTO public.conversations (kind, direct_pair_key)
  VALUES ('direct', v_pair_key)
  ON CONFLICT (direct_pair_key) DO UPDATE SET updated_at = NOW()
  RETURNING id INTO v_conv_id;

  INSERT INTO public.conversation_members (conversation_id, user_id, role)
  VALUES (v_conv_id, v_req.initiator_id, 'member'), (v_conv_id, v_req.recipient_id, 'member')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.notifications (user_id, kind, title, body, reference_id)
  VALUES (v_req.recipient_id, 'invite_accepted', 'Ligação confirmada', 'A sua ligação mútua foi aprovada. Já pode iniciar conversa.', v_conv_id);

  RETURN 'accepted';
END;
$$;

-- 8. Transactional RPC: Block user & revoke mutual contacts / pending requests
CREATE OR REPLACE FUNCTION public.block_user_tx(p_blocked_id UUID, p_reason TEXT DEFAULT '')
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF p_blocked_id = auth.uid() THEN
    RAISE EXCEPTION 'Não pode bloquear a própria conta';
  END IF;

  INSERT INTO public.blocked_users (blocker_id, blocked_id, reason)
  VALUES (auth.uid(), p_blocked_id, COALESCE(p_reason, ''))
  ON CONFLICT (blocker_id, blocked_id) DO NOTHING;

  DELETE FROM public.contacts
  WHERE (user_id = auth.uid() AND contact_user_id = p_blocked_id)
     OR (user_id = p_blocked_id AND contact_user_id = auth.uid());

  UPDATE public.contact_requests
  SET state = 'blocked', updated_at = NOW()
  WHERE ((initiator_id = auth.uid() AND recipient_id = p_blocked_id)
      OR (initiator_id = p_blocked_id AND recipient_id = auth.uid()))
    AND state IN ('pending_recipient', 'pending_initiator', 'accepted');
END;
$$;
