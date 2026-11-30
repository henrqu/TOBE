# TOBE — Supabase Backend Setup & Migrations

## Ordem de Execução das Migrations (Não-Destrutivas)
Executar no Supabase SQL Editor (ou via `supabase db push` após ligar o projeto) pela ordem numérica:

1. `0001_phase1_profiles_settings.sql` — `profiles`, `user_settings`, triggers `updated_at`.
2. `0002_phase2_invitations_contacts.sql` — `invitations`, `contact_requests`, `contacts`, `blocked_users`.
3. `0003_phase3_conversations_messages.sql` — `conversations`, `conversation_members`, `messages`, `message_attachments`, `message_reactions`, `message_receipts`.
4. `0004_phase4_groups_statuses_notifications.sql` — `groups`, `group_members`, `group_invitations`, `statuses`, `status_views`, `notifications`.
5. `0005_phase5_calls_spaces.sql` — `calls`, `schools`, `school_members`, `family_spaces`, `family_members`.
6. `0006_phase6_plans_admin_reports.sql` — `plans`, `subscriptions`, `reports` (seed de planos `FREE`, `PLUS`, `PRO`, `FAMILY`).
7. `0007_rls_security_policies.sql` — Ativação de RLS e políticas com funções `SECURITY DEFINER` (`is_blocked_between`, `are_contacts`, `is_conversation_member`, `shares_conversation`) sem recursão infinita.
8. `0008_storage_and_invite_rpc.sql` — Buckets privados (`tobe-avatars`, `tobe-chat-media`, `tobe-status-media`), políticas de Storage RLS e RPCs de convite com aprovação mútua (`get_invitation_preview`, `accept_invitation_recipient`, `confirm_invitation_initiator`, `block_user_tx`).
9. `0009_realtime_and_auth_trigger.sql` — Trigger `on_auth_user_created` (`handle_new_user`) e publicação `supabase_realtime`.
10. `0010_fix_get_invitation_preview.sql` — Correção idempotente e segura da RPC `get_invitation_preview`.
11. `0011_consolidate_core_invitations_messaging.sql` — Consolidação global (schema `private`, `profiles`, `invitations` compatível com `inviter_id`/`creator_id`/`invitee_email`, `contact_requests`, `contacts`, `blocked_users`, `conversations`, `conversation_members` c/ `is_archived`, `messages`, `message_attachments`, `message_reactions`, `message_receipts`, `notifications` e todas as RPCs core).
12. `0012_groups_statuses_and_notifications.sql` — Grupos privados (`groups`, `group_members`, `group_invitations` + RPCs sem escalação de privilégios), Estados efémeros 24h (`statuses`, `status_views` + limpeza segura) e notificações alargadas.
13. `0013_storage_buckets_and_realtime.sql` — Os 4 buckets privados (`tobe-avatars`, `tobe-chat-media`, `tobe-status-media`, `tobe-group-media`), Storage RLS completo e subscrição completa em `supabase_realtime`.

## Variáveis Necessárias para Verificação Remota
Configurar nos Secrets / variáveis de ambiente:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

Depois executar:
```bash
npx tsx scripts/supabase-backend-verify.ts
```
