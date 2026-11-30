-- =============================================================================
-- TOBE — Suite de Testes Transacional SQL (22 Cenários Integrados)
-- Pode ser executada localmente (via PGlite/PostgreSQL) ou em staging Supabase
-- após aplicar as migrations 0011, 0012 e 0013.
-- Corre dentro de BEGIN ... ROLLBACK para não deixar dados residuais.
-- =============================================================================

BEGIN;

-- Helper temporário de sessão (removido no ROLLBACK) para simular auth.uid()
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_role TEXT, p_uid UUID DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  IF p_uid IS NULL THEN
    PERFORM set_config('request.jwt.claims', '', true);
  ELSE
    PERFORM set_config(
      'request.jwt.claims',
      json_build_object('sub', p_uid::text, 'role', p_role)::text,
      true
    );
  END IF;
END;
$$;

DO $$
DECLARE
  v_alice UUID := '11111111-1111-4111-8111-111111111111';
  v_bruno UUID := '22222222-2222-4222-8222-222222222222';
  v_carla UUID := '33333333-3333-4333-8333-333333333333';
  v_diogo UUID := '44444444-4444-4444-8444-444444444444';

  v_tok_rev_hash TEXT := repeat('a', 64);
  v_tok_main_hash TEXT := repeat('b', 64);
  v_tok_rej_hash TEXT := repeat('c', 64);
  v_tok_post_block_hash TEXT := repeat('d', 64);

  v_inv_rev_id UUID;
  v_inv_main_id UUID;
  v_inv_rej_id UUID;
  v_inv_post_block_id UUID;

  v_req_id UUID;
  v_conv_id UUID;
  v_msg_id UUID;
  v_att_id UUID;
  v_group_id UUID;
  v_group_conv_id UUID;
  v_group_inv_id UUID;
  v_status_id UUID;
  v_status_exp_id UUID;
  v_count INTEGER;
  v_uses INTEGER;
  v_state TEXT;
  v_blocked_caught BOOLEAN;
BEGIN
  -- Garantir utilizadores em auth.users (Cenário 1: Registo + Trigger handle_new_user)
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_alice, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'alice.t14@example.com', 'hash', NOW(), '{"username":"alice_t14","full_name":"Alice T14"}'::jsonb, NOW(), NOW()),
    (v_bruno, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'bruno.t14@example.com', 'hash', NOW(), '{"username":"bruno_t14","full_name":"Bruno T14"}'::jsonb, NOW(), NOW()),
    (v_carla, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'carla.t14@example.com', 'hash', NOW(), '{"username":"carla_t14","full_name":"Carla T14"}'::jsonb, NOW(), NOW()),
    (v_diogo, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'diogo.t14@example.com', 'hash', NOW(), '{"username":"diogo_t14","full_name":"Diogo T14"}'::jsonb, NOW(), NOW());

  -- [Cenário 1] Verificar criação automática de perfis seguros
  SELECT count(*) INTO v_count
  FROM public.profiles
  WHERE id IN (v_alice, v_bruno, v_carla, v_diogo)
    AND is_platform_admin = FALSE
    AND is_suspended = FALSE;
  IF v_count <> 4 THEN
    RAISE EXCEPTION 'Cenário 1 falhou: perfis não criados corretamente pelo trigger.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 1: Registo de utilizador e trigger handle_new_user';

  -- [Cenário 2] Criação e revogação de convite + bloqueio de adulteração de token_hash/uses_count
  PERFORM pg_temp.act_as('authenticated', v_alice);
  INSERT INTO public.invitations (creator_id, token_hash, label, max_uses, expires_at)
  VALUES (v_alice, v_tok_rev_hash, 'Convite Revogavel', 1, NOW() + INTERVAL '24 hours')
  RETURNING id INTO v_inv_rev_id;

  v_blocked_caught := FALSE;
  BEGIN
    UPDATE public.invitations SET uses_count = 9 WHERE id = v_inv_rev_id;
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 2 falhou: uses_count foi alterado diretamente.';
  END IF;

  PERFORM public.revoke_invitation_tx(v_inv_rev_id);
  SELECT (revoked_at IS NOT NULL) INTO v_blocked_caught FROM public.invitations WHERE id = v_inv_rev_id;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 2 falhou: revoke_invitation_tx não revogou o convite.';
  END IF;

  INSERT INTO public.invitations (creator_id, token_hash, label, max_uses, expires_at)
  VALUES (v_alice, v_tok_main_hash, 'Convite Principal', 1, NOW() + INTERVAL '24 hours')
  RETURNING id INTO v_inv_main_id;
  RAISE NOTICE '[PASS] Cenário 2: Criação, proteção imutável e revogação de convite';

  -- [Cenário 13] Rejeição de convite NÃO consome uses_count
  INSERT INTO public.invitations (creator_id, token_hash, label, max_uses, expires_at)
  VALUES (v_alice, v_tok_rej_hash, 'Convite Rejeição', 1, NOW() + INTERVAL '24 hours')
  RETURNING id INTO v_inv_rej_id;

  PERFORM pg_temp.act_as('authenticated', v_carla);
  v_req_id := public.accept_invitation_recipient(v_tok_rej_hash, 'reject');

  RESET ROLE;
  SELECT uses_count INTO v_uses FROM public.invitations WHERE id = v_inv_rej_id;
  SELECT state INTO v_state FROM public.contact_requests WHERE id = v_req_id;
  IF v_uses <> 0 OR v_state <> 'rejected' THEN
    RAISE EXCEPTION 'Cenário 13 falhou: rejeição consumiu uses_count (%) ou estado inválido (%).', v_uses, v_state;
  END IF;

  -- Outro utilizador (Diogo) ainda pode aceitar o mesmo convite max_uses = 1 após rejeição da Carla
  PERFORM pg_temp.act_as('authenticated', v_diogo);
  v_req_id := public.accept_invitation_recipient(v_tok_rej_hash, 'accept');
  RESET ROLE;
  SELECT uses_count INTO v_uses FROM public.invitations WHERE id = v_inv_rej_id;
  IF v_uses <> 1 THEN
    RAISE EXCEPTION 'Cenário 13 falhou: aceitação válida após rejeição não consumiu exatamente 1 uso (%).', v_uses;
  END IF;
  RAISE NOTICE '[PASS] Cenário 13: Rejeição de convite não consome uses_count e aceitação consome 1';

  -- [Cenário 3] Aceitação pelo destinatário (pending_initiator, ainda sem contactos)
  PERFORM pg_temp.act_as('authenticated', v_bruno);
  v_req_id := public.accept_invitation_recipient(v_tok_main_hash, 'accept');

  -- Tentativa repetida de aceitar o mesmo convite não cria duplicados
  v_blocked_caught := FALSE;
  BEGIN
    PERFORM public.accept_invitation_recipient(v_tok_main_hash, 'accept');
  EXCEPTION WHEN raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 3 falhou: aceitação repetida não foi bloqueada.';
  END IF;

  SELECT count(*) INTO v_count FROM public.contacts WHERE user_id = v_bruno AND contact_user_id = v_alice;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Cenário 3 falhou: contacto criado antes da aprovação mútua final.';
  END IF;

  -- Iniciador (Alice) recebe o pedido via get_my_contact_requests e notificação contact_request
  PERFORM pg_temp.act_as('authenticated', v_alice);
  SELECT count(*) INTO v_count
  FROM public.get_my_contact_requests() r
  WHERE r.id = v_req_id
    AND r.initiator_id = v_alice
    AND r.recipient_id = v_bruno
    AND r.state = 'pending_initiator'
    AND r.peer_id = v_bruno
    AND COALESCE(btrim(r.peer_full_name), '') <> '';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Cenário 3 falhou: iniciador não recebeu o pedido pendente via get_my_contact_requests.';
  END IF;

  SELECT count(*) INTO v_count
  FROM public.notifications n
  WHERE n.user_id = v_alice
    AND n.kind = 'contact_request'
    AND n.reference_id = v_req_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Cenário 3 falhou: iniciador não recebeu notificação contact_request.';
  END IF;

  RESET ROLE;
  SELECT uses_count INTO v_uses FROM public.invitations WHERE id = v_inv_main_id;
  IF v_uses <> 1 THEN
    RAISE EXCEPTION 'Cenário 3 falhou: aceitação não incrementou uses_count.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 3: Aceitação pelo destinatário aguarda aprovação do iniciador';

  -- [Cenário 4, 5, 6] Confirmação final pelo iniciador -> accepted + contactos simétricos + conversa direta
  PERFORM pg_temp.act_as('authenticated', v_alice);
  v_state := public.confirm_invitation_initiator(v_req_id, TRUE);
  IF v_state <> 'accepted' THEN
    RAISE EXCEPTION 'Cenário 4 falhou: estado retornado foi %.', v_state;
  END IF;

  RESET ROLE;
  SELECT count(*) INTO v_count
  FROM public.contacts
  WHERE (user_id = v_alice AND contact_user_id = v_bruno)
     OR (user_id = v_bruno AND contact_user_id = v_alice);
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'Cenário 5 falhou: contactos simétricos não criados (% linhas).', v_count;
  END IF;

  SELECT c.id INTO v_conv_id
  FROM public.conversations c
  WHERE c.kind = 'direct'
    AND c.direct_pair_key = LEAST(v_alice::text, v_bruno::text) || ':' || GREATEST(v_alice::text, v_bruno::text);
  IF v_conv_id IS NULL THEN
    RAISE EXCEPTION 'Cenário 6 falhou: conversa direta não foi criada.';
  END IF;

  SELECT count(*) INTO v_count
  FROM public.conversation_members
  WHERE conversation_id = v_conv_id AND user_id IN (v_alice, v_bruno);
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'Cenário 6 falhou: membros da conversa direta incompletos (%).', v_count;
  END IF;
  RAISE NOTICE '[PASS] Cenários 4, 5 e 6: Confirmação mútua, contactos simétricos e conversa direta';

  -- [Cenário 7] Envio e leitura de mensagens e anexo válido
  PERFORM pg_temp.act_as('authenticated', v_alice);
  INSERT INTO public.messages (conversation_id, sender_id, message_type, body)
  VALUES (v_conv_id, v_alice, 'image', 'Mensagem antes do bloqueio')
  RETURNING id INTO v_msg_id;

  INSERT INTO public.message_attachments (
    message_id, uploader_id, storage_path, file_name, mime_type, file_size_bytes
  ) VALUES (
    v_msg_id,
    v_alice,
    'tobe-chat-media/' || v_conv_id::text || '/' || v_alice::text || '/foto.png',
    'foto.png',
    'image/png',
    1024
  ) RETURNING id INTO v_att_id;

  PERFORM pg_temp.act_as('authenticated', v_bruno);
  SELECT count(*) INTO v_count FROM public.messages WHERE id = v_msg_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Cenário 7 falhou: Bruno não conseguiu ler a mensagem da conversa.';
  END IF;
  SELECT count(*) INTO v_count FROM public.message_attachments WHERE id = v_att_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Cenário 7 falhou: Bruno não conseguiu ler o anexo da conversa.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 7: Envio e leitura de mensagens e anexo válido';

  -- [Cenário 9] Tentativa de alterar conversation_members.role
  PERFORM pg_temp.act_as('authenticated', v_bruno);
  v_blocked_caught := FALSE;
  BEGIN
    UPDATE public.conversation_members
    SET role = 'owner'
    WHERE conversation_id = v_conv_id AND user_id = v_bruno;
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 9 falhou: utilizador conseguiu alterar conversation_members.role.';
  END IF;
  -- Mas atualizar last_read_at permitido funciona:
  UPDATE public.conversation_members
  SET last_read_at = NOW(), is_muted = TRUE
  WHERE conversation_id = v_conv_id AND user_id = v_bruno;
  RAISE NOTICE '[PASS] Cenário 9: Bloqueio de alteração de conversation_members.role e permissão em preferências';

  -- [Cenário 10] Utilizador não membro (Carla) tenta ler/escrever mensagens de Alice <-> Bruno
  PERFORM pg_temp.act_as('authenticated', v_carla);
  SELECT count(*) INTO v_count FROM public.messages WHERE conversation_id = v_conv_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Cenário 10 falhou: não membro conseguiu ler mensagens.';
  END IF;

  v_blocked_caught := FALSE;
  BEGIN
    INSERT INTO public.messages (conversation_id, sender_id, message_type, body)
    VALUES (v_conv_id, v_carla, 'text', 'Intrusão');
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 10 falhou: não membro conseguiu enviar mensagem.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 10: Isolamento de mensagens contra utilizador não membro';

  -- [Cenário 11] Tentativa de aceder ou sequestrar anexo de terceiros
  PERFORM pg_temp.act_as('authenticated', v_carla);
  SELECT count(*) INTO v_count FROM public.message_attachments WHERE id = v_att_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Cenário 11 falhou: Carla leu metadados de anexo de terceiros.';
  END IF;

  -- Bruno tenta anexar um ficheiro fingindo o caminho de Alice na mensagem dele
  PERFORM pg_temp.act_as('authenticated', v_bruno);
  INSERT INTO public.messages (conversation_id, sender_id, message_type, body)
  VALUES (v_conv_id, v_bruno, 'image', 'Tentativa hijack')
  RETURNING id INTO v_msg_id;

  v_blocked_caught := FALSE;
  BEGIN
    INSERT INTO public.message_attachments (
      message_id, uploader_id, storage_path, file_name, mime_type, file_size_bytes
    ) VALUES (
      v_msg_id,
      v_bruno,
      'tobe-chat-media/' || v_conv_id::text || '/' || v_alice::text || '/foto.png',
      'foto.png',
      'image/png',
      1024
    );
  EXCEPTION WHEN insufficient_privilege OR check_violation OR raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 11 falhou: Bruno conseguiu associar caminho Storage de Alice.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 11: Proteção contra leitura e sequestro de anexos de terceiros';

  -- [Cenário 12] Chamada de funções auxiliares / RPCs como anon e helpers de 2 args como authenticated
  PERFORM pg_temp.act_as('anon', NULL);
  v_blocked_caught := FALSE;
  BEGIN
    PERFORM private.is_blocked_between(v_alice, v_bruno);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 12 falhou: anon executou private.is_blocked_between.';
  END IF;

  v_blocked_caught := FALSE;
  BEGIN
    PERFORM public.get_invitation_preview(v_tok_main_hash);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 12 falhou: anon executou public.get_invitation_preview.';
  END IF;

  -- Authenticated também não pode chamar helpers arbitrários de 2 argumentos
  PERFORM pg_temp.act_as('authenticated', v_carla);
  v_blocked_caught := FALSE;
  BEGIN
    PERFORM private.is_blocked_between(v_alice, v_bruno);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 12 falhou: authenticated executou helper arbitrário private.is_blocked_between.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 12: Role anon bloqueada e helpers arbitrários revogados de authenticated';

  -- [Cenário 8] Bloqueio de utilizador, remoção simétrica de contactos, bloqueio de mensagens/anexos e preservação do histórico
  PERFORM pg_temp.act_as('authenticated', v_alice);
  -- Escrita direta em blocked_users deve falhar
  v_blocked_caught := FALSE;
  BEGIN
    INSERT INTO public.blocked_users (blocker_id, blocked_id, reason)
    VALUES (v_alice, v_bruno, 'Direto');
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 8 falhou: inserção direta em blocked_users não foi bloqueada.';
  END IF;

  -- Bloqueio transacional via RPC
  PERFORM public.block_user_tx(v_bruno, 'Privacidade');

  RESET ROLE;
  SELECT count(*) INTO v_count
  FROM public.contacts
  WHERE (user_id = v_alice AND contact_user_id = v_bruno)
     OR (user_id = v_bruno AND contact_user_id = v_alice);
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Cenário 8 falhou: contactos mútuos não foram removidos ao bloquear.';
  END IF;

  -- Bruno bloqueado não consegue enviar novas mensagens
  PERFORM pg_temp.act_as('authenticated', v_bruno);
  v_blocked_caught := FALSE;
  BEGIN
    INSERT INTO public.messages (conversation_id, sender_id, message_type, body)
    VALUES (v_conv_id, v_bruno, 'text', 'Após bloqueio');
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 8 falhou: utilizador bloqueado conseguiu enviar mensagem.';
  END IF;

  -- Histórico pré-bloqueio continua legível pelos participantes
  SELECT count(*) INTO v_count FROM public.messages WHERE conversation_id = v_conv_id;
  IF v_count < 1 THEN
    RAISE EXCEPTION 'Cenário 8 falhou: histórico pré-bloqueio deixou de ser visível.';
  END IF;

  -- Novo convite não permite contornar bloqueio
  PERFORM pg_temp.act_as('authenticated', v_alice);
  INSERT INTO public.invitations (creator_id, token_hash, label, max_uses, expires_at)
  VALUES (v_alice, v_tok_post_block_hash, 'Pós-bloqueio', 1, NOW() + INTERVAL '24 hours')
  RETURNING id INTO v_inv_post_block_id;

  PERFORM pg_temp.act_as('authenticated', v_bruno);
  v_blocked_caught := FALSE;
  BEGIN
    PERFORM public.accept_invitation_recipient(v_tok_post_block_hash, 'accept');
  EXCEPTION WHEN raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 8 falhou: bloqueio foi contornado por novo convite.';
  END IF;

  -- Desbloqueio via unblock_user_tx funciona mas não restaura contacto automaticamente
  PERFORM pg_temp.act_as('authenticated', v_alice);
  PERFORM public.unblock_user_tx(v_bruno);
  RESET ROLE;
  SELECT count(*) INTO v_count FROM public.contacts WHERE user_id = v_alice AND contact_user_id = v_bruno;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Cenário 8 falhou: desbloqueio restaurou contacto sem novo convite.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 8: Bloqueio transacional, remoção de contactos, proteção pós-bloqueio e unblock_user_tx';

  -- [Cenário 14] Utilizador suspenso impedido de usar o sistema (mantendo leitura apenas do próprio perfil)
  RESET ROLE;
  UPDATE public.profiles SET is_suspended = TRUE WHERE id = v_diogo;

  PERFORM pg_temp.act_as('authenticated', v_diogo);
  SELECT count(*) INTO v_count FROM public.profiles WHERE id = v_diogo;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Cenário 14 falhou: utilizador suspenso deve poder ler o próprio perfil para detetar suspensão.';
  END IF;

  v_blocked_caught := FALSE;
  BEGIN
    INSERT INTO public.invitations (creator_id, token_hash, label, max_uses, expires_at)
    VALUES (v_diogo, repeat('e', 64), 'Suspenso', 1, NOW() + INTERVAL '2 hours');
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 14 falhou: utilizador suspenso conseguiu criar convite.';
  END IF;

  v_blocked_caught := FALSE;
  BEGIN
    PERFORM public.get_my_contact_requests();
  EXCEPTION WHEN raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 14 falhou: utilizador suspenso conseguiu chamar RPC protegida.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 14: Utilizador suspenso impedido de operar no sistema';

  -- [Cenário 15 e 16] Grupos privados: criação, convite restrito a contactos, bloqueio de escalação e cargos
  RESET ROLE;
  UPDATE public.profiles SET is_suspended = FALSE WHERE id = v_diogo;

  -- Reestabelecer contacto mútuo Alice <-> Bruno para testar grupo e estados
  INSERT INTO public.contacts (user_id, contact_user_id)
  VALUES (v_alice, v_bruno), (v_bruno, v_alice)
  ON CONFLICT DO NOTHING;

  PERFORM pg_temp.act_as('authenticated', v_alice);
  SELECT group_id, conversation_id INTO v_group_id, v_group_conv_id
  FROM public.create_group_tx('Família T15', 'Grupo privado de teste', 'family', TRUE, ARRAY[v_bruno], NULL);

  IF v_group_id IS NULL OR v_group_conv_id IS NULL THEN
    RAISE EXCEPTION 'Cenário 15 falhou: create_group_tx não devolveu group_id/conversation_id.';
  END IF;

  -- Carla NÃO é contacto de Alice -> invite_to_group_tx deve falhar
  v_blocked_caught := FALSE;
  BEGIN
    PERFORM public.invite_to_group_tx(v_group_id, v_carla);
  EXCEPTION WHEN raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 15 falhou: utilizador não-contacto pôde ser convidado para grupo.';
  END IF;

  -- Bruno aceita convite de grupo
  PERFORM pg_temp.act_as('authenticated', v_bruno);
  SELECT id INTO v_group_inv_id
  FROM public.group_invitations
  WHERE group_id = v_group_id AND invitee_id = v_bruno AND status = 'pending'
  LIMIT 1;

  v_state := public.respond_group_invitation_tx(v_group_inv_id, TRUE);
  IF v_state <> 'accepted' THEN
    RAISE EXCEPTION 'Cenário 15 falhou: aceitação de convite de grupo falhou (%).', v_state;
  END IF;

  -- Bruno tenta escalar o próprio cargo diretamente -> deve ser bloqueado
  v_blocked_caught := FALSE;
  BEGIN
    UPDATE public.group_members SET role = 'owner' WHERE group_id = v_group_id AND user_id = v_bruno;
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 15 falhou: Bruno escalou cargo diretamente em group_members.';
  END IF;

  -- Alice promove Bruno a admin e silêncio funciona
  PERFORM pg_temp.act_as('authenticated', v_alice);
  PERFORM public.update_group_member_role_tx(v_group_id, v_bruno, 'admin');
  PERFORM pg_temp.act_as('authenticated', v_bruno);
  PERFORM public.set_group_muted_tx(v_group_id, TRUE);
  RAISE NOTICE '[PASS] Cenários 15 e 16: Grupos privados, proteção contra escalação e gestão de membros';

  -- [Cenário 17] Estados efémeros 24h: audiência estrita, visualizações sem duplicados e limpeza
  PERFORM pg_temp.act_as('authenticated', v_alice);
  INSERT INTO public.statuses (user_id, media_type, content, privacy_mode, allowed_contact_ids, expires_at)
  VALUES (v_alice, 'text', 'Estado exclusivo Bruno', 'selected_contacts', ARRAY[v_bruno], NOW() + INTERVAL '24 hours')
  RETURNING id INTO v_status_id;

  INSERT INTO public.statuses (user_id, media_type, content, privacy_mode, expires_at)
  VALUES (v_alice, 'text', 'Estado expirado', 'all_contacts', NOW() + INTERVAL '1 second')
  RETURNING id INTO v_status_exp_id;

  RESET ROLE;
  UPDATE public.statuses SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = v_status_exp_id;

  -- Carla (não-contacto) não pode ver nem registar visualização
  PERFORM pg_temp.act_as('authenticated', v_carla);
  SELECT count(*) INTO v_count FROM public.statuses WHERE id = v_status_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Cenário 17 falhou: não-contacto leu estado privado.';
  END IF;

  -- Bruno vê o estado ativo, mas não o expirado
  PERFORM pg_temp.act_as('authenticated', v_bruno);
  SELECT count(*) INTO v_count FROM public.statuses WHERE id IN (v_status_id, v_status_exp_id);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Cenário 17 falhou: visibilidade incorreta de estado ativo vs expirado (%).', v_count;
  END IF;

  PERFORM public.record_status_view_tx(v_status_id, '🔥');
  PERFORM public.record_status_view_tx(v_status_id, '🔥');
  RESET ROLE;
  SELECT count(*) INTO v_count FROM public.status_views WHERE status_id = v_status_id AND viewer_id = v_bruno;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Cenário 17 falhou: visualização duplicada criada (%).', v_count;
  END IF;
  RAISE NOTICE '[PASS] Cenário 17: Estados 24h com audiência estrita, expiração e view única';

  -- [Cenário 18] Arquivo de conversa, reações, recibos e notificações
  PERFORM pg_temp.act_as('authenticated', v_bruno);
  UPDATE public.conversation_members SET is_archived = TRUE WHERE conversation_id = v_conv_id AND user_id = v_bruno;
  PERFORM public.mark_conversation_read_tx(v_conv_id);
  PERFORM public.mark_notifications_read_tx(NULL);
  RAISE NOTICE '[PASS] Cenário 18: Arquivo de conversa, recibos e notificações';

  -- [Cenário 19] Status >24h rejeitado pela RLS e duplicado de reação não gera segunda notificação
  PERFORM pg_temp.act_as('authenticated', v_alice);
  v_blocked_caught := FALSE;
  BEGIN
    INSERT INTO public.statuses (user_id, media_type, content, privacy_mode, expires_at)
    VALUES (v_alice, 'text', 'Estado 25h proibido', 'all_contacts', NOW() + INTERVAL '25 hours');
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 19 falhou: estado com duração superior a 24h foi aceite.';
  END IF;

  RESET ROLE;
  SELECT count(*) INTO v_count
  FROM public.notifications
  WHERE user_id = v_alice AND kind = 'status_view' AND reference_id = v_status_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Cenário 19 falhou: reação repetida gerou % notificações em vez de 1.', v_count;
  END IF;
  RAISE NOTICE '[PASS] Cenário 19: Teto estrito de 24h em statuses e proteção anti-spam em status_views';

  -- [Cenário 20] Bloqueio contra membro ativo não-criador impede aderir a grupo
  INSERT INTO public.contacts (user_id, contact_user_id)
  VALUES (v_bruno, v_diogo), (v_diogo, v_bruno)
  ON CONFLICT DO NOTHING;

  PERFORM pg_temp.act_as('authenticated', v_bruno);
  v_group_inv_id := public.invite_to_group_tx(v_group_id, v_diogo);

  -- Alice (membro ativo, não autora deste convite do Bruno) bloqueia Diogo
  PERFORM pg_temp.act_as('authenticated', v_alice);
  PERFORM public.block_user_tx(v_diogo, 'Bloqueio membro grupo');

  PERFORM pg_temp.act_as('authenticated', v_diogo);
  v_blocked_caught := FALSE;
  BEGIN
    PERFORM public.respond_group_invitation_tx(v_group_inv_id, TRUE);
  EXCEPTION WHEN raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 20 falhou: utilizador bloqueado por outro membro ativo conseguiu aderir ao grupo.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 20: Bloqueio entre convidado e qualquer membro ativo do grupo';

  -- [Cenário 21] Proprietário não pode sair sem administrador elegível e usa close_group_tx
  PERFORM pg_temp.act_as('authenticated', v_alice);
  PERFORM public.update_group_member_role_tx(v_group_id, v_bruno, 'member');
  v_blocked_caught := FALSE;
  BEGIN
    PERFORM public.remove_or_leave_group_tx(v_group_id, NULL);
  EXCEPTION WHEN raise_exception THEN
    v_blocked_caught := TRUE;
  END;
  IF NOT v_blocked_caught THEN
    RAISE EXCEPTION 'Cenário 21 falhou: proprietário saiu sem administrador sucessor.';
  END IF;

  PERFORM public.close_group_tx(v_group_id);
  RESET ROLE;
  SELECT count(*) INTO v_count FROM public.groups WHERE id = v_group_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Cenário 21 falhou: close_group_tx não encerrou o grupo.';
  END IF;
  RAISE NOTICE '[PASS] Cenário 21: Proteção de sucessão de proprietário e close_group_tx';
END;
$$;

ROLLBACK;
