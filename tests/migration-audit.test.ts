import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const migrationPath = path.resolve(process.cwd(), 'supabase/initial_migration_revised.sql');
const sqlTestPath = path.resolve(process.cwd(), 'tests/supabase_security_14_scenarios.sql');
const supabaseDataPath = path.resolve(process.cwd(), 'src/services/supabaseData.ts');

const migrationSql = fs.readFileSync(migrationPath, 'utf8');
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

test('Frontend supabaseData.ts RPC names match hardened public RPCs in initial_migration_revised.sql', () => {
  const rpcMatches = Array.from(supabaseDataTs.matchAll(/supabase\.rpc\(\s*'([a-z0-9_]+)'/g)).map((m) => m[1]);
  assert.ok(rpcMatches.length >= 8, 'Expected at least 8 RPC invocations in supabaseData.ts');

  for (const rpcName of rpcMatches) {
    assert.match(
      migrationSql,
      new RegExp(`CREATE OR REPLACE FUNCTION public\\.${rpcName}\\(`),
      `Frontend RPC ${rpcName} missing from initial_migration_revised.sql`,
    );
    assert.match(
      migrationSql,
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

  // Validates auth, SHA-256 hash, expiry, revocation, uses_count, blocks, and contacts
  assert.match(fixSql, /auth\.uid\(\)/);
  assert.match(fixSql, /\^\[a-f0-9\]\{64\}\$/);
  assert.match(fixSql, /revoked_at/);
  assert.match(fixSql, /expires_at/);
  assert.match(fixSql, /uses_count/);
  assert.match(fixSql, /max_uses/);
  assert.match(fixSql, /COALESCE\([\s\S]*?creator_id[\s\S]*?inviter_id/);

  // Read-only preview: never auto-accepts, never modifies data, never alters unrelated RLS/tables
  assert.doesNotMatch(fixSql, /\b(INSERT INTO|UPDATE public\.|DELETE FROM)\b/i);
  assert.doesNotMatch(fixSql, /\b(CREATE POLICY|DROP POLICY|ALTER TABLE)\b/i);

  // Does not expose private creator fields
  for (const privateField of [
    'is_platform_admin',
    'identity_public_key',
    'last_seen_at',
    'p\\.bio',
    'email',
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
