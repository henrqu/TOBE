-- =============================================================================
-- TOBE — Diagnóstico Remoto Read-Only Pré-Migration (0011, 0012, 0013)
-- =============================================================================
-- REGRAS DE SEGURANÇA:
--   - Ficheiro ESTRITAMENTE READ-ONLY (apenas consultas SELECT).
--   - Não altera tabelas, dados, políticas, funções, buckets ou publicações.
--   - Execute no Supabase SQL Editor antes de aplicar 0011 -> 0012 -> 0013.
-- =============================================================================

-- 1. Histórico de migrations aplicadas (se a tabela supabase_migrations existir)
SELECT
  to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS has_supabase_migrations_table;

-- Nota: Se a consulta acima devolver TRUE, pode inspecionar as versões aplicadas com:
-- SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version;

-- 2. Inventário de tabelas TOBE, estado RLS e REPLICA IDENTITY
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced,
  CASE c.relreplident
    WHEN 'd' THEN 'DEFAULT'
    WHEN 'f' THEN 'FULL'
    WHEN 'i' THEN 'INDEX'
    WHEN 'n' THEN 'NOTHING'
    ELSE c.relreplident::text
  END AS replica_identity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE (
  n.nspname = 'public'
  AND c.relname IN (
    'profiles', 'user_settings', 'invitations', 'contact_requests', 'contacts',
    'blocked_users', 'conversations', 'conversation_members', 'messages',
    'message_attachments', 'message_reactions', 'message_receipts',
    'groups', 'group_members', 'group_invitations', 'statuses', 'status_views',
    'notifications', 'plans', 'subscriptions'
  )
) OR (
  n.nspname = 'storage' AND c.relname IN ('buckets', 'objects')
) OR (
  n.nspname = 'private'
)
ORDER BY n.nspname, c.relname;

-- 3. Colunas existentes, nulabilidade e defaults nas tabelas TOBE (deteta colunas legadas como profiles.email e invitations.token)
SELECT
  c.table_schema,
  c.table_name,
  c.ordinal_position,
  c.column_name,
  c.data_type,
  c.is_nullable,
  c.column_default
FROM information_schema.columns c
WHERE c.table_schema = 'public'
  AND c.table_name IN (
    'profiles', 'user_settings', 'invitations', 'contact_requests', 'contacts',
    'blocked_users', 'conversations', 'conversation_members', 'messages',
    'message_attachments', 'message_reactions', 'message_receipts',
    'groups', 'group_members', 'group_invitations', 'statuses', 'status_views',
    'notifications'
  )
ORDER BY c.table_name, c.ordinal_position;

-- 4. Constraints (PK, UNIQUE, CHECK, FK) nas tabelas TOBE
SELECT
  n.nspname AS schema_name,
  t.relname AS table_name,
  c.conname AS constraint_name,
  c.contype AS constraint_type,
  c.convalidated AS is_validated,
  pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND t.relname IN (
    'profiles', 'user_settings', 'invitations', 'contact_requests', 'contacts',
    'blocked_users', 'conversations', 'conversation_members', 'messages',
    'message_attachments', 'message_reactions', 'message_receipts',
    'groups', 'group_members', 'group_invitations', 'statuses', 'status_views',
    'notifications'
  )
ORDER BY t.relname, c.contype, c.conname;

-- 5. Índices existentes nas tabelas TOBE
SELECT
  schemaname,
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN (
    'profiles', 'user_settings', 'invitations', 'contact_requests', 'contacts',
    'blocked_users', 'conversations', 'conversation_members', 'messages',
    'message_attachments', 'message_reactions', 'message_receipts',
    'groups', 'group_members', 'group_invitations', 'statuses', 'status_views',
    'notifications'
  )
ORDER BY tablename, indexname;

-- 6. Triggers em auth.users, public.* e storage.objects (deteta on_auth_user_created_tobe e triggers externos)
SELECT
  ns_tbl.nspname AS table_schema,
  cls.relname AS table_name,
  trg.tgname AS trigger_name,
  trg.tgenabled AS enabled_mode,
  ns_fn.nspname AS function_schema,
  proc.proname AS function_name,
  pg_get_triggerdef(trg.oid) AS trigger_definition
FROM pg_trigger trg
JOIN pg_class cls ON cls.oid = trg.tgrelid
JOIN pg_namespace ns_tbl ON ns_tbl.oid = cls.relnamespace
JOIN pg_proc proc ON proc.oid = trg.tgfoid
JOIN pg_namespace ns_fn ON ns_fn.oid = proc.pronamespace
WHERE NOT trg.tgisinternal
  AND (
    (ns_tbl.nspname = 'auth' AND cls.relname = 'users')
    OR ns_tbl.nspname = 'public'
    OR (ns_tbl.nspname = 'storage' AND cls.relname = 'objects')
  )
ORDER BY ns_tbl.nspname, cls.relname, trg.tgname;

-- 7. Auditoria de funções SECURITY DEFINER e funções em public/private (search_path + EXECUTE para anon/authenticated/PUBLIC)
SELECT
  n.nspname AS function_schema,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS args,
  pg_get_userbyid(p.proowner) AS owner_role,
  p.prosecdef AS is_security_definer,
  p.proconfig AS function_config,
  has_function_privilege('public', p.oid, 'EXECUTE') AS public_can_execute,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'private')
  AND p.prokind = 'f'
ORDER BY n.nspname, p.proname, args;

-- 8. Privilégios de tabela e coluna para anon/authenticated/PUBLIC (verifica especialmente se profiles.email está exposto)
SELECT
  grantee,
  table_schema,
  table_name,
  privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
ORDER BY table_name, grantee, privilege_type;

SELECT
  grantee,
  table_schema,
  table_name,
  column_name,
  privilege_type
FROM information_schema.role_column_grants
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
  AND table_name IN ('profiles', 'invitations', 'conversation_members', 'contacts', 'messages', 'message_receipts', 'notifications', 'groups', 'group_members')
ORDER BY table_name, grantee, privilege_type, column_name;

-- 9. Políticas RLS existentes em public.* e storage.objects (deteta políticas legadas permissivas ou sem filtro de bucket)
SELECT
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
FROM pg_policies
WHERE schemaname = 'public'
   OR (schemaname = 'storage' AND tablename = 'objects')
ORDER BY schemaname, tablename, policyname;

-- 10. Configuração dos buckets Storage (incluindo buckets TOBE e eventuais buckets externos)
SELECT
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types,
  created_at,
  updated_at
FROM storage.buckets
ORDER BY id;

-- 11. Estado da publicação Supabase Realtime e tabelas subscritas
SELECT
  pubname,
  puballtables,
  pubinsert,
  pubupdate,
  pubdelete,
  pubtruncate
FROM pg_publication
WHERE pubname = 'supabase_realtime';

SELECT
  pubname,
  schemaname,
  tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
ORDER BY schemaname, tablename;

-- 12. Diagnóstico prévio de dados em public.profiles e public.invitations
SELECT
  count(*) AS total_profiles,
  count(*) FILTER (WHERE username IS NULL OR username !~ '^[a-z0-9_]{3,30}$') AS invalid_usernames,
  count(*) FILTER (WHERE full_name IS NULL OR char_length(btrim(full_name)) = 0) AS missing_full_names
FROM public.profiles;

SELECT
  count(*) AS total_invitations,
  count(*) FILTER (WHERE inviter_id IS NULL AND creator_id IS NULL) AS missing_both_owners,
  count(*) FILTER (WHERE inviter_id IS DISTINCT FROM creator_id) AS mismatched_owner_columns,
  count(*) FILTER (WHERE token_hash IS NULL OR token_hash !~ '^[a-f0-9]{64}$') AS missing_or_invalid_token_hash
FROM public.invitations;

-- 13. Diagnóstico prévio de conversas diretas sem direct_pair_key (alerta antes da constraint conversations_direct_pair_required)
SELECT
  c.id AS conversation_id,
  count(DISTINCT cm.user_id) AS distinct_members,
  min(cm.user_id::text) || ':' || max(cm.user_id::text) AS candidate_pair_key,
  c.created_at
FROM public.conversations c
LEFT JOIN public.conversation_members cm ON cm.conversation_id = c.id
WHERE c.kind = 'direct'
  AND c.direct_pair_key IS NULL
GROUP BY c.id, c.created_at
ORDER BY c.created_at ASC;

-- 14. Diagnóstico prévio de notifications.kind fora da lista permitida pela 0012
SELECT
  COALESCE(kind, '<NULL>') AS legacy_kind,
  count(*) AS row_count
FROM public.notifications
WHERE kind IS NULL
   OR kind NOT IN (
     'message', 'contact_request', 'invite_accepted',
     'group_join', 'group_invite', 'status_view',
     'call_incoming', 'mention', 'reaction'
   )
GROUP BY 1
ORDER BY row_count DESC;
