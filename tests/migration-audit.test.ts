import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const migrationPath = path.resolve(process.cwd(), 'supabase/initial_migration_revised.sql');
const m0011Path = path.resolve(process.cwd(), 'supabase/migrations/0011_consolidate_core_invitations_messaging.sql');
const m0012Path = path.resolve(process.cwd(), 'supabase/migrations/0012_groups_statuses_and_notifications.sql');
const m0013Path = path.resolve(process.cwd(), 'supabase/migrations/0013_storage_buckets_and_realtime.sql');
const sqlTestPath = path.resolve(process.cwd(), 'tests/supabase_security_14_scenarios.sql');
const supabaseDataPath = path.resolve(process.cwd(), 'src/services/supabaseData.ts');

const migrationSql = fs.readFileSync(migrationPath, 'utf8');
const m0011Sql = fs.readFileSync(m0011Path, 'utf8');
const m0012Sql = fs.readFileSync(m0012Path, 'utf8');
const m0013Sql = fs.readFileSync(m0013Path, 'utf8');
const fullMigrationChainSql = [migrationSql, m0011Sql, m0012Sql, m0013Sql].join('\n');
const scenariosSql = fs.readFileSync(sqlTestPath, 'utf8');
const supabaseDataTs = fs.readFileSync(supabaseDataPath, 'utf8');

test('All 10 core tables exist and enable Row Level Security', () => {
  const tables = [
    'profiles',
    'invitations',
    'contact_requests',
    'contacts',
    'blocked_users',
    'conversations',
    'conversation_members',
    'messages',
    'message_attachments',
    'notifications',
  ];

  for (const table of tables) {
    assert.match(
      migrationSql,
      new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\b`),
      `Missing table definition public.${table}`,
    );
    assert.match(
      migrationSql,
      new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`),
      `RLS not enabled on public.${table}`,
    );
  }
});

test('Internal helper and trigger functions live in private schema with PUBLIC/anon revoked', () => {
  assert.match(migrationSql, /CREATE SCHEMA IF NOT EXISTS private;/);
  assert.match(migrationSql, /REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;/);
  assert.match(migrationSql, /GRANT USAGE ON SCHEMA private TO authenticated;/);

  const privateHelpers = [
    'try_uuid',
    'is_user_suspended',
    'is_blocked_between',
    'are_contacts',
    'is_conversation_member',
    'shares_conversation',
  ];

  for (const fn of privateHelpers) {
    assert.match(
      migrationSql,
      new RegExp(`CREATE OR REPLACE FUNCTION private\\.${fn}\\(`),
      `Helper ${fn} must be defined in private schema`,
    );
    assert.match(
      migrationSql,
      new RegExp(`REVOKE ALL ON FUNCTION private\\.${fn}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`),
      `Helper private.${fn} must revoke PUBLIC/anon`,
    );
    assert.match(
      migrationSql,
      new RegExp(`GRANT EXECUTE ON FUNCTION private\\.${fn}\\([^)]*\\) TO authenticated;`),
      `Helper private.${fn} must grant EXECUTE to authenticated only`,
    );
  }

  const privateTriggers = [
    'set_updated_at',
    'protect_profile_immutable_columns',
    'protect_invitation_immutable_columns',
    'protect_contact_immutable_columns',
    'sync_contact_symmetric_delete',
    'protect_conversation_member_immutable_columns',
    'protect_message_immutable_columns',
    'update_conversation_last_message',
    'validate_message_attachment',
    'handle_new_user',
  ];

  for (const fn of privateTriggers) {
    assert.match(
      migrationSql,
      new RegExp(`CREATE OR REPLACE FUNCTION private\\.${fn}\\(`),
      `Trigger function ${fn} must be defined in private schema`,
    );
    assert.match(
      migrationSql,
      new RegExp(`REVOKE ALL ON FUNCTION private\\.${fn}\\(\\) FROM PUBLIC, anon, authenticated;`),
      `Trigger function private.${fn} must revoke all direct execution`,
    );
  }

  // Legacy helper names in public schema are cleaned up safely after policies migrate to private.*
  assert.match(migrationSql, /legacy_internal_fns TEXT\[\]/);
  assert.match(migrationSql, /EXCEPTION WHEN dependent_objects_still_exist THEN/);
});

test('conversation_members restricts updates to is_muted, muted_until, last_read_at via column GRANTs and trigger', () => {
  assert.match(
    migrationSql,
    /REVOKE ALL ON public\.conversation_members FROM PUBLIC, anon, authenticated;/,
  );
  assert.match(
    migrationSql,
    /GRANT UPDATE \(is_muted, muted_until, last_read_at\) ON public\.conversation_members TO authenticated;/,
  );
  assert.match(
    migrationSql,
    /CREATE TRIGGER trg_conv_members_protect_immutable[\s\S]*?EXECUTE FUNCTION private\.protect_conversation_member_immutable_columns\(\);/,
  );
});

test('blocked_users removes direct write policies and routes mutations through block_user_tx and unblock_user_tx', () => {
  assert.match(migrationSql, /DROP POLICY IF EXISTS "blocked_users_owner_all" ON public\.blocked_users;/);
  assert.match(migrationSql, /DROP POLICY IF EXISTS "blocked_users_owner_insert" ON public\.blocked_users;/);
  assert.match(migrationSql, /DROP POLICY IF EXISTS "blocked_users_owner_delete" ON public\.blocked_users;/);
  assert.doesNotMatch(migrationSql, /CREATE POLICY "blocked_users_owner_insert"/);
  assert.doesNotMatch(migrationSql, /CREATE POLICY "blocked_users_owner_delete"/);

  assert.match(migrationSql, /REVOKE ALL ON public\.blocked_users FROM PUBLIC, anon, authenticated;/);
  assert.match(migrationSql, /GRANT SELECT ON public\.blocked_users TO authenticated;/);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.block_user_tx\(/);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.unblock_user_tx\(/);
});

test('message_attachments and storage.objects enforce sender, conversation path coherence, MIME allowlist, and block state', () => {
  assert.match(migrationSql, /message_attachments_storage_path_format CHECK/);
  assert.match(migrationSql, /message_attachments_mime_allowlist CHECK/);
  assert.match(migrationSql, /CREATE TRIGGER trg_message_attachments_validate[\s\S]*?private\.validate_message_attachment\(\)/);
  assert.match(
    migrationSql,
    /CREATE POLICY "attachments_sender_insert"[\s\S]*?private\.try_uuid\(split_part\(storage_path, '\/', 3\)\) = auth\.uid\(\)[\s\S]*?private\.try_uuid\(split_part\(message_attachments\.storage_path, '\/', 2\)\) = m\.conversation_id/,
  );
  assert.match(
    migrationSql,
    /CREATE POLICY "tobe_chat_media_insert_member" ON storage\.objects[\s\S]*?array_length\(storage\.foldername\(name\), 1\) = 2[\s\S]*?private\.is_blocked_between/,
  );
});

test('accept_invitation_recipient only increments uses_count on accept, never on reject', () => {
  const fnMatch = migrationSql.match(
    /CREATE OR REPLACE FUNCTION public\.accept_invitation_recipient[\s\S]*?RETURN v_req_id;\s*END;\s*\$\$;/,
  );
  assert.ok(fnMatch, 'accept_invitation_recipient function body must exist');
  const fnBody = fnMatch[0];

  assert.match(
    fnBody,
    /IF v_next_state = 'pending_initiator' THEN[\s\S]*?UPDATE public\.invitations[\s\S]*?SET uses_count = uses_count \+ 1/,
    'uses_count increment must be guarded inside v_next_state = pending_initiator',
  );
});

test('Frontend supabaseData.ts RPC names match hardened public RPCs across the consolidated migration chain', () => {
  const rpcMatches = Array.from(
    new Set(Array.from(supabaseDataTs.matchAll(/supabase\.rpc\(\s*'([a-z0-9_]+)'/g)).map((m) => m[1])),
  );
  assert.ok(rpcMatches.length >= 20, 'Expected at least 20 distinct RPC invocations in supabaseData.ts');

  for (const rpcName of rpcMatches) {
    assert.match(
      fullMigrationChainSql,
      new RegExp(`CREATE OR REPLACE FUNCTION public\\.${rpcName}\\(`),
      `Frontend RPC ${rpcName} missing from consolidated SQL migration chain`,
    );
    assert.match(
      fullMigrationChainSql,
      new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${rpcName}\\([^)]*\\) TO authenticated;`),
      `Frontend RPC ${rpcName} not granted to authenticated`,
    );
  }

  assert.ok(rpcMatches.includes('unblock_user_tx'), 'unblockUser must call unblock_user_tx RPC');
  assert.doesNotMatch(supabaseDataTs, /\.from\('blocked_users'\)\s*\.delete\(/);
});

test('Prepared PostgreSQL test suite covers all 14 required scenarios inside ROLLBACK transaction', () => {
  assert.match(scenariosSql, /^BEGIN;/m);
  assert.match(scenariosSql, /^ROLLBACK;\s*$/m);
  for (let i = 1; i <= 14; i += 1) {
    assert.match(
      scenariosSql,
      new RegExp(`Cenário(?:s)?[^\\n]*\\b${i}\\b`),
      `Scenario ${i} missing from tests/supabase_security_14_scenarios.sql`,
    );
  }
});

test('Migration 0010_fix_get_invitation_preview.sql is secure, idempotent, read-only, and frontend-compatible', () => {
  const fixPath = path.resolve(
    process.cwd(),
    'supabase/migrations/0010_fix_get_invitation_preview.sql',
  );
  const fixSql = fs.readFileSync(fixPath, 'utf8');

  // Signature and return columns match getInvitationPreview in src/services/supabaseData.ts
  assert.match(
    fixSql,
    /CREATE OR REPLACE FUNCTION public\.get_invitation_preview\(p_token_hash TEXT\)/,
  );
  assert.match(supabaseDataTs, /rpc\('get_invitation_preview',\s*\{\s*p_token_hash:/);

  for (const col of [
    'invitation_id UUID',
    'label TEXT',
    'expires_at TIMESTAMPTZ',
    'inviter_full_name TEXT',
    'inviter_username TEXT',
    'inviter_avatar_url TEXT',
  ]) {
    assert.match(fixSql, new RegExp(col));
  }

  // Security Definer, pinned search_path, strict permissions, and PostgREST cache reload
  assert.match(fixSql, /\bSTABLE\b/);
  assert.match(fixSql, /\bSECURITY DEFINER\b/);
  assert.match(fixSql, /SET search_path = pg_catalog, public\b/);
  assert.match(
    fixSql,
    /REVOKE ALL ON FUNCTION public\.get_invitation_preview\(TEXT\) FROM PUBLIC, anon, authenticated;/,
  );
  assert.match(
    fixSql,
    /GRANT EXECUTE ON FUNCTION public\.get_invitation_preview\(TEXT\) TO authenticated;/,
  );
  assert.match(fixSql, /NOTIFY pgrst, 'reload schema';/);

  // Validates auth, SHA-256 hash, expiry, revocation, uses_count, invitee_id/email, blocks, and contacts
  assert.match(fixSql, /auth\.uid\(\)/);
  assert.match(fixSql, /\^\[a-f0-9\]\{64\}\$/);
  assert.match(fixSql, /revoked_at/);
  assert.match(fixSql, /expires_at/);
  assert.match(fixSql, /uses_count/);
  assert.match(fixSql, /max_uses/);
  assert.match(fixSql, /COALESCE\([\s\S]*?inviter_id[\s\S]*?creator_id/);
  assert.match(fixSql, /invitee_email/);
  assert.match(fixSql, /pg_catalog\.lower\(pg_catalog\.btrim\(/);
  assert.match(fixSql, /auth\.jwt\(\)->>'email'/);

  // Read-only preview: never auto-accepts, never modifies data, never alters unrelated RLS/tables
  assert.doesNotMatch(fixSql, /\b(INSERT INTO|UPDATE public\.|DELETE FROM)\b/i);
  assert.doesNotMatch(fixSql, /\b(CREATE POLICY|DROP POLICY|ALTER TABLE)\b/i);

  // Does not expose private creator fields in output or profile query
  for (const privateField of [
    'is_platform_admin',
    'identity_public_key',
    'last_seen_at',
    'p\\.bio',
    'p\\.email',
    'inviter_email',
  ]) {
    assert.doesNotMatch(fixSql, new RegExp(privateField));
  }
});

test('Mutual-approval RPCs accept_invitation_recipient and confirm_invitation_initiator match frontend invocations', () => {
  assert.match(
    supabaseDataTs,
    /rpc\('accept_invitation_recipient',\s*\{\s*p_token_hash:\s*tokenHash,\s*p_decision:\s*decision,?\s*\}/,
  );
  assert.match(
    supabaseDataTs,
    /rpc\('confirm_invitation_initiator',\s*\{\s*p_request_id:\s*requestId,\s*p_approve:\s*approve,?\s*\}/,
  );

  assert.match(
    migrationSql,
    /CREATE OR REPLACE FUNCTION public\.accept_invitation_recipient\(p_token_hash TEXT, p_decision TEXT DEFAULT 'accept'\)\s*RETURNS UUID/,
  );
  assert.match(
    migrationSql,
    /CREATE OR REPLACE FUNCTION public\.confirm_invitation_initiator\(p_request_id UUID, p_approve BOOLEAN\)\s*RETURNS TEXT/,
  );
});

test('Migration 0011 reconciles inviter_id/creator_id, is_archived, receipt RLS, auth.uid() wrappers, column grants, and private message notifications', () => {
  assert.match(m0011Sql, /CREATE OR REPLACE FUNCTION private\.sync_invitation_owner_columns\(/);
  assert.match(m0011Sql, /ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE/);
  assert.match(m0011Sql, /GRANT UPDATE \(is_muted, muted_until, is_archived, last_read_at\) ON public\.conversation_members TO authenticated;/);
  assert.match(m0011Sql, /CREATE OR REPLACE FUNCTION private\.notify_new_message\(/);
  assert.doesNotMatch(
    m0011Sql.match(/CREATE OR REPLACE FUNCTION private\.notify_new_message[\s\S]*?\$\$;/i)?.[0] || '',
    /NEW\.body|NEW\.encrypted_payload/,
    'Message notifications must never leak message body or encrypted payload',
  );
  assert.match(
    m0011Sql,
    /CREATE POLICY "receipts_own_write" ON public\.message_receipts[\s\S]*?private\.am_i_conversation_member\(m\.conversation_id\)/,
  );
  assert.match(m0011Sql, /REVOKE ALL ON FUNCTION public\.mark_conversation_read_tx\(UUID\) FROM PUBLIC, anon, authenticated;/);
  assert.match(m0011Sql, /REVOKE ALL ON FUNCTION public\.mark_notifications_read_tx\(UUID\[\]\) FROM PUBLIC, anon, authenticated;/);

  // Arbitrary-UUID internal helpers revoked from authenticated; auth.uid()-pinned wrappers granted
  for (const fn of [
    'is_user_suspended\\(UUID\\)',
    'is_platform_admin\\(UUID\\)',
    'is_blocked_between\\(UUID, UUID\\)',
    'are_contacts\\(UUID, UUID\\)',
    'is_conversation_member\\(UUID, UUID\\)',
    'shares_conversation\\(UUID, UUID\\)',
    'has_pending_request_with\\(UUID, UUID\\)',
  ]) {
    assert.match(m0011Sql, new RegExp(`REVOKE ALL ON FUNCTION private\\.${fn} FROM PUBLIC, anon, authenticated;`));
    assert.doesNotMatch(m0011Sql, new RegExp(`GRANT EXECUTE ON FUNCTION private\\.${fn} TO authenticated;`));
  }
  for (const wrapper of [
    'am_i_suspended\\(\\)',
    'am_i_platform_admin\\(\\)',
    'am_i_blocked_with\\(UUID\\)',
    'is_my_contact\\(UUID\\)',
    'am_i_conversation_member\\(UUID\\)',
    'shares_conversation_with_me\\(UUID\\)',
    'has_pending_request_with_me\\(UUID\\)',
  ]) {
    assert.match(m0011Sql, new RegExp(`GRANT EXECUTE ON FUNCTION private\\.${wrapper} TO authenticated;`));
  }

  // Trigger deduplication on auth.users (including legacy on_auth_user_created_tobe)
  assert.match(m0011Sql, /DROP TRIGGER IF EXISTS on_auth_user_created_tobe ON auth\.users;/);
  assert.match(m0011Sql, /t\.tgrelid = 'auth\.users'::regclass/);
  assert.match(m0011Sql, /CREATE TRIGGER on_auth_user_created\s+AFTER INSERT ON auth\.users\s+FOR EACH ROW EXECUTE FUNCTION private\.handle_new_user\(\);/);

  // Legacy permissive RLS sweep preserving service roles & hardened admin select on profiles
  assert.match(m0011Sql, /FROM pg_policies\s+WHERE schemaname = 'public'\s+AND tablename = ANY\(v_target_tables\)/);
  assert.match(m0011Sql, /CREATE OR REPLACE FUNCTION private\.is_platform_admin\(p_user_id UUID\)/);
  assert.match(m0011Sql, /CREATE POLICY "profiles_admin_select" ON public\.profiles/);
  assert.match(m0011Sql, /private\.shares_group_with_me\(uuid\)/);

  // Column-level SELECT on profiles omitting email
  const profileGrantSelect = m0011Sql.match(/GRANT SELECT \([\s\S]*?\) ON public\.profiles TO authenticated;/)?.[0] || '';
  assert.ok(profileGrantSelect.length > 0, 'Expected explicit column-level GRANT SELECT on public.profiles');
  assert.doesNotMatch(profileGrantSelect, /\bemail\b/);

  // Existing table compatibility & strict column privileges
  assert.match(m0011Sql, /ALTER TABLE public\.profiles ALTER COLUMN email DROP NOT NULL;/);
  assert.match(m0011Sql, /ALTER TABLE public\.invitations ALTER COLUMN token DROP NOT NULL;/);
  assert.match(m0011Sql, /GRANT UPDATE \(label, revoked_at\) ON public\.invitations TO authenticated;/);
  assert.match(m0011Sql, /GRANT UPDATE \(status, delivered_at, read_at\) ON public\.message_receipts TO authenticated;/);
  assert.match(m0011Sql, /CREATE TRIGGER trg_message_receipts_protect_immutable/);
  assert.match(m0011Sql, /legacy_internal_fns TEXT\[\]/);
});

test('Migration 0012 secures Private Groups and strict 24h Ephemeral Statuses with auth.uid() wrappers', () => {
  for (const tbl of ['groups', 'group_members', 'group_invitations', 'statuses', 'status_views']) {
    assert.match(m0012Sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${tbl}\\b`));
    assert.match(m0012Sql, new RegExp(`ALTER TABLE public\\.${tbl} ENABLE ROW LEVEL SECURITY;`));
  }
  for (const fn of ['is_group_member', 'is_group_admin', 'is_group_owner', 'shares_group', 'can_view_status']) {
    assert.match(m0012Sql, new RegExp(`CREATE OR REPLACE FUNCTION private\\.${fn}\\(`));
    assert.match(m0012Sql, new RegExp(`REVOKE ALL ON FUNCTION private\\.${fn}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`));
    assert.doesNotMatch(m0012Sql, new RegExp(`GRANT EXECUTE ON FUNCTION private\\.${fn}\\([^)]*\\) TO authenticated;`));
  }
  for (const wrapper of ['am_i_group_member', 'am_i_group_admin', 'shares_group_with_me', 'can_i_view_status']) {
    assert.match(m0012Sql, new RegExp(`CREATE OR REPLACE FUNCTION private\\.${wrapper}\\(`));
    assert.match(m0012Sql, new RegExp(`GRANT EXECUTE ON FUNCTION private\\.${wrapper}\\([^)]*\\) TO authenticated;`));
  }
  assert.match(m0012Sql, /CREATE POLICY "profiles_select_authorized"[\s\S]*?private\.shares_group_with_me\(id\)/);
  assert.match(m0012Sql, /CREATE POLICY "statuses_owner_insert"[\s\S]*?expires_at <= NOW\(\) \+ INTERVAL '24 hours'/);
  assert.match(m0012Sql, /ADD CONSTRAINT statuses_expiry_max_24h CHECK \(expires_at <= created_at \+ INTERVAL '24 hours'\)/);
  assert.match(m0012Sql, /CREATE OR REPLACE FUNCTION public\.close_group_tx\(p_group_id UUID\)/);
  assert.match(m0012Sql, /CREATE TABLE IF NOT EXISTS private\.orphaned_storage_objects/);
  assert.match(m0012Sql, /CREATE OR REPLACE FUNCTION public\.record_status_view_tx\(p_status_id UUID, p_reaction TEXT DEFAULT NULL\)/);
  assert.match(m0012Sql, /CREATE OR REPLACE FUNCTION public\.cleanup_expired_statuses_tx\(\)/);
});

test('Migration 0013 enforces 4 private storage buckets, AS RESTRICTIVE barriers, and selective Realtime REPLICA IDENTITY', () => {
  for (const bucket of ['tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media']) {
    assert.match(m0013Sql, new RegExp(`\\('${bucket}', '${bucket}', FALSE,`), `Bucket ${bucket} must be private`);
  }
  assert.match(m0013Sql, /COALESCE\(storage\.buckets\.file_size_limit, EXCLUDED\.file_size_limit\)/);
  assert.match(m0013Sql, /REVOKE ALL ON FUNCTION private\.can_view_avatar\(UUID, UUID\) FROM PUBLIC, anon, authenticated;/);
  assert.doesNotMatch(m0013Sql, /GRANT EXECUTE ON FUNCTION private\.can_view_avatar\(UUID, UUID\) TO authenticated;/);
  assert.match(m0013Sql, /GRANT EXECUTE ON FUNCTION private\.can_i_view_avatar\(UUID\) TO authenticated;/);
  assert.match(m0013Sql, /GRANT EXECUTE ON FUNCTION private\.can_i_upload_chat_media\(UUID\) TO authenticated;/);

  for (const pol of [
    'tobe_buckets_restrictive_anon_select',
    'tobe_buckets_restrictive_anon_insert',
    'tobe_buckets_restrictive_anon_update',
    'tobe_buckets_restrictive_anon_delete',
    'tobe_buckets_restrictive_select',
    'tobe_buckets_restrictive_insert',
    'tobe_buckets_restrictive_update',
    'tobe_buckets_restrictive_delete',
  ]) {
    assert.match(m0013Sql, new RegExp(`CREATE POLICY "${pol}" ON storage\\.objects[\\s\\S]*?AS RESTRICTIVE`));
  }
  assert.match(m0013Sql, /GRANT EXECUTE ON FUNCTION private\.can_i_view_status_media\(TEXT\) TO authenticated;/);
  assert.match(m0013Sql, /CREATE POLICY "tobe_group_media_insert_admin" ON storage\.objects/);
  assert.match(m0013Sql, /s\.expires_at > NOW\(\)[\s\S]*?CREATE POLICY "tobe_status_media_select_authorized" ON storage\.objects[\s\S]*?private\.can_i_view_status_media\(name\)/);

  const fullBlock = m0013Sql.match(/v_full_tables TEXT\[\] := ARRAY\[([\s\S]*?)\];/)?.[1] || '';
  const defaultBlock = m0013Sql.match(/v_default_tables TEXT\[\] := ARRAY\[([\s\S]*?)\];/)?.[1] || '';
  for (const tbl of ['conversation_members', 'contacts', 'messages', 'group_members', 'notifications']) {
    assert.match(fullBlock, new RegExp(`'${tbl}'`), `Expected ${tbl} in REPLICA IDENTITY FULL list`);
  }
  for (const tbl of [
    'profiles',
    'contact_requests',
    'blocked_users',
    'conversations',
    'message_reactions',
    'message_receipts',
    'groups',
    'group_invitations',
    'statuses',
    'status_views',
  ]) {
    assert.match(defaultBlock, new RegExp(`'${tbl}'`), `Expected ${tbl} in REPLICA IDENTITY DEFAULT list`);
  }
});

test('Remote pre-migration diagnostic SQL is strictly read-only', () => {
  const diagPath = path.resolve(process.cwd(), 'supabase/diagnostics/remote_pre_migration_audit.sql');
  const diagSql = fs.readFileSync(diagPath, 'utf8');
  const sanitized = diagSql.replace(/--.*$/gm, '').replace(/'[^']*'/g, "''");
  assert.doesNotMatch(
    sanitized,
    /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|GRANT|REVOKE|EXECUTE|DO)\b/i,
    'Remote diagnostic SQL must contain only read-only SELECT statements',
  );
  assert.match(diagSql, /pg_policies/);
  assert.match(diagSql, /storage\.buckets/);
  assert.match(diagSql, /supabase_realtime/);
});

