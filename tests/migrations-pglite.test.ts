import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const readSql = (relPath: string): string =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

const migrationFiles0001To0010 = [
  'supabase/migrations/0001_phase1_profiles_settings.sql',
  'supabase/migrations/0002_phase2_invitations_contacts.sql',
  'supabase/migrations/0003_phase3_conversations_messages.sql',
  'supabase/migrations/0004_phase4_groups_statuses_notifications.sql',
  'supabase/migrations/0005_phase5_calls_spaces.sql',
  'supabase/migrations/0006_phase6_plans_admin_reports.sql',
  'supabase/migrations/0007_rls_security_policies.sql',
  'supabase/migrations/0008_storage_and_invite_rpc.sql',
  'supabase/migrations/0009_realtime_and_auth_trigger.sql',
  'supabase/migrations/0010_fix_get_invitation_preview.sql',
];

const m0011Sql = readSql('supabase/migrations/0011_consolidate_core_invitations_messaging.sql');
const m0012Sql = readSql('supabase/migrations/0012_groups_statuses_and_notifications.sql');
const m0013Sql = readSql('supabase/migrations/0013_storage_buckets_and_realtime.sql');
const scenariosSql = readSql('tests/supabase_security_14_scenarios.sql');

async function createSupabaseHarness(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pgcrypto } });

  await db.exec(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN NOINHERIT;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN NOINHERIT;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
      END IF;
    END;
    $$;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

    CREATE SCHEMA IF NOT EXISTS auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY,
      instance_id UUID,
      aud TEXT,
      role TEXT,
      email TEXT,
      encrypted_password TEXT,
      email_confirmed_at TIMESTAMPTZ,
      raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS UUID
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(
        COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb->>'sub',
        ''
      )::uuid;
    $$;

    CREATE OR REPLACE FUNCTION auth.jwt()
    RETURNS JSONB
    LANGUAGE sql
    STABLE
    AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
    $$;

    CREATE OR REPLACE FUNCTION auth.role()
    RETURNS TEXT
    LANGUAGE sql
    STABLE
    AS $$
      SELECT COALESCE(
        NULLIF(COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb->>'role', ''),
        current_user
      );
    $$;

    GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION auth.jwt() TO PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION auth.role() TO PUBLIC, anon, authenticated;

    CREATE SCHEMA IF NOT EXISTS storage;
    GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;

    CREATE TABLE IF NOT EXISTS storage.buckets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      public BOOLEAN NOT NULL DEFAULT FALSE,
      file_size_limit BIGINT,
      allowed_mime_types TEXT[],
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS storage.objects (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id TEXT NOT NULL REFERENCES storage.buckets(id),
      name TEXT NOT NULL,
      owner UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT storage_objects_bucket_name_unique UNIQUE (bucket_id, name)
    );

    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated, anon;
    GRANT SELECT ON storage.buckets TO authenticated, anon;

    CREATE OR REPLACE FUNCTION storage.foldername(name TEXT)
    RETURNS TEXT[]
    LANGUAGE sql
    IMMUTABLE
    AS $$
      SELECT CASE
        WHEN name IS NULL OR position('/' IN name) = 0 THEN ARRAY[]::text[]
        ELSE (string_to_array(name, '/'))[1 : array_length(string_to_array(name, '/'), 1) - 1]
      END;
    $$;
    GRANT EXECUTE ON FUNCTION storage.foldername(TEXT) TO PUBLIC, anon, authenticated;
  `);

  return db;
}

async function actAs(db: PGlite, role: 'anon' | 'authenticated', uid?: string, email?: string) {
  await db.exec(`SET LOCAL ROLE ${role};`);
  if (!uid) {
    await db.exec(`SELECT set_config('request.jwt.claims', '', true);`);
  } else {
    const claims = JSON.stringify({ sub: uid, role, ...(email ? { email } : {}) });
    await db.query(`SELECT set_config('request.jwt.claims', $1, true);`, [claims]);
  }
}

test('Real PostgreSQL (PGlite): migrations 0001-0013 execute, preserve legacy/external state, pass 2x idempotency, and pass security/storage/integrity checks', async () => {
  const db = await createSupabaseHarness();

  try {
    // 1. Apply historical migrations 0001..0010
    for (const file of migrationFiles0001To0010) {
      await db.exec(readSql(file));
    }

    // 2. Inject realistic remote legacy anomalies & external non-TOBE objects
    const legacyAlice = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const legacyBruno = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const legacyConv = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const legacyInvId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

    await db.exec(`
      -- Seed legacy users first, then simulate legacy profiles.email NOT NULL & invitations.token NOT NULL
      INSERT INTO auth.users (id, instance_id, aud, role, email, raw_user_meta_data)
      VALUES
        ('${legacyAlice}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'legacy.alice@example.com', '{"username":"legacy_alice","full_name":"Legacy Alice"}'),
        ('${legacyBruno}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'legacy.bruno@example.com', '{"username":"legacy_bruno","full_name":"Legacy Bruno"}');

      ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS email TEXT;
      UPDATE public.profiles SET email = 'legacy.alice@example.com' WHERE id = '${legacyAlice}';
      UPDATE public.profiles SET email = 'legacy.bruno@example.com' WHERE id = '${legacyBruno}';
      UPDATE public.profiles SET email = id::text || '@legacy.local' WHERE email IS NULL;
      ALTER TABLE public.profiles ALTER COLUMN email SET NOT NULL;

      ALTER TABLE public.invitations ADD COLUMN IF NOT EXISTS token UUID;
      UPDATE public.invitations SET token = gen_random_uuid() WHERE token IS NULL;
      ALTER TABLE public.invitations ALTER COLUMN token SET NOT NULL;

      -- Legacy trigger name + an external non-TOBE trigger on auth.users
      CREATE OR REPLACE FUNCTION public.external_audit_user()
      RETURNS TRIGGER
      LANGUAGE plpgsql
      AS $$
      BEGIN
        RETURN NEW;
      END;
      $$;

      CREATE TRIGGER on_auth_user_created_tobe
        AFTER INSERT ON auth.users
        FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

      CREATE TRIGGER external_audit_user_trigger
        AFTER INSERT ON auth.users
        FOR EACH ROW EXECUTE FUNCTION public.external_audit_user();

      -- Legacy permissive RLS policy & legacy admin policy
      CREATE POLICY "legacy_open_profiles" ON public.profiles
        FOR SELECT TO authenticated USING (true);
      CREATE POLICY "legacy_admin_profiles" ON public.profiles
        FOR SELECT TO authenticated USING (is_platform_admin = TRUE);

      -- External non-TOBE bucket + policy, and custom limit on existing tobe-avatars
      INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      VALUES ('external-assets', 'external-assets', FALSE, 10485760, ARRAY['image/png'])
      ON CONFLICT (id) DO NOTHING;

      CREATE POLICY "external_assets_select" ON storage.objects
        FOR SELECT TO authenticated USING (bucket_id = 'external-assets');

      UPDATE storage.buckets
      SET file_size_limit = 9999999
      WHERE id = 'tobe-avatars';

      INSERT INTO public.conversations (id, kind, direct_pair_key)
      VALUES ('${legacyConv}', 'direct', NULL);

      INSERT INTO public.conversation_members (conversation_id, user_id, role)
      VALUES ('${legacyConv}', '${legacyAlice}', 'member'), ('${legacyConv}', '${legacyBruno}', 'member');

      INSERT INTO public.invitations (id, creator_id, token, token_hash, label, max_uses, uses_count, expires_at)
      VALUES ('${legacyInvId}', '${legacyAlice}', gen_random_uuid(), repeat('f', 64), 'Legacy Invite', 1, 0, NOW() + INTERVAL '24 hours');
    `);

    // 3. Execute 0011 -> 0012 -> 0013 (Run #1)
    await db.exec(m0011Sql);
    await db.exec(m0012Sql);
    await db.exec(m0013Sql);

    // 4. Execute 0011 -> 0012 -> 0013 a SECOND TIME (Run #2 - strict idempotency)
    await db.exec(m0011Sql);
    await db.exec(m0012Sql);
    await db.exec(m0013Sql);

    // 5. Verify auth.users triggers: exactly 1 TOBE trigger + preserved external trigger
    const triggersRes = await db.query<{ tgname: string }>(`
      SELECT t.tgname
      FROM pg_trigger t
      WHERE t.tgrelid = 'auth.users'::regclass AND NOT t.tgisinternal
      ORDER BY t.tgname
    `);
    assert.deepEqual(
      triggersRes.rows.map((r) => r.tgname),
      ['external_audit_user_trigger', 'on_auth_user_created'],
    );

    // 6. Verify legacy data reconciliation preserved rows and backfilled direct_pair_key + inviter_id
    const convCheck = await db.query<{ direct_pair_key: string }>(`
      SELECT direct_pair_key FROM public.conversations WHERE id = '${legacyConv}'
    `);
    assert.equal(convCheck.rows[0]?.direct_pair_key, `${legacyAlice}:${legacyBruno}`);

    const invCheck = await db.query<{ inviter_id: string }>(`
      SELECT inviter_id FROM public.invitations WHERE id = '${legacyInvId}'
    `);
    assert.equal(invCheck.rows[0]?.inviter_id, legacyAlice);

    // 7. Verify legacy permissive policy dropped & hardened admin policy present
    const profPolicies = await db.query<{ policyname: string }>(`
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'profiles'
      ORDER BY policyname
    `);
    assert.deepEqual(
      profPolicies.rows.map((r) => r.policyname),
      ['profiles_admin_select', 'profiles_insert_own', 'profiles_select_authorized', 'profiles_update_own'],
    );

    // 8. Verify column-level SELECT on profiles blocks email while allowing safe columns
    await db.exec('BEGIN;');
    await actAs(db, 'authenticated', legacyAlice);
    const safeProfRes = await db.query<{ id: string; username: string }>(
      `SELECT id, username FROM public.profiles WHERE id = '${legacyAlice}'`,
    );
    assert.equal(safeProfRes.rows.length, 1);
    await assert.rejects(
      db.query(`SELECT email FROM public.profiles WHERE id = '${legacyAlice}'`),
      /permission denied/i,
    );
    await db.exec('ROLLBACK;');

    // 9. Verify Storage buckets: all 4 TOBE buckets private, custom limit preserved, external bucket & policy preserved
    const bucketsRes = await db.query<{ id: string; public: boolean; file_size_limit: string }>(`
      SELECT id, public, file_size_limit::text FROM storage.buckets ORDER BY id
    `);
    const bucketMap = new Map(bucketsRes.rows.map((b) => [b.id, b]));
    for (const id of ['tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media']) {
      assert.equal(bucketMap.get(id)?.public, false, `Bucket ${id} must be private`);
    }
    assert.equal(bucketMap.get('tobe-avatars')?.file_size_limit, '9999999');
    assert.ok(bucketMap.has('external-assets'), 'Non-TOBE bucket external-assets must be preserved');

    const storagePols = await db.query<{ policyname: string; permissive: string }>(`
      SELECT policyname, permissive FROM pg_policies
      WHERE schemaname = 'storage' AND tablename = 'objects'
      ORDER BY policyname
    `);
    assert.ok(
      storagePols.rows.some((p) => p.policyname === 'external_assets_select'),
      'Non-TOBE storage policy must be preserved',
    );
    for (const reqRestrictive of [
      'tobe_buckets_restrictive_select',
      'tobe_buckets_restrictive_insert',
      'tobe_buckets_restrictive_update',
      'tobe_buckets_restrictive_delete',
    ]) {
      const found = storagePols.rows.find((p) => p.policyname === reqRestrictive);
      assert.equal(found?.permissive, 'RESTRICTIVE', `${reqRestrictive} must be RESTRICTIVE`);
    }

    // Test external bucket still readable AND AS RESTRICTIVE blocks path traversal / unauthorized TOBE bucket access
    await db.exec(`
      INSERT INTO storage.objects (bucket_id, name) VALUES
        ('external-assets', 'shared/logo.png'),
        ('tobe-avatars', '${legacyAlice}/avatar.png'),
        ('tobe-chat-media', '${legacyConv}/${legacyAlice}/doc.pdf');
    `);

    await db.exec('BEGIN;');
    await actAs(db, 'authenticated', legacyBruno);
    // External bucket remains accessible
    const extObj = await db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'external-assets'`);
    assert.equal(extObj.rows.length, 1);
    // Member can read avatar & chat media in shared conversation
    const sharedChatObj = await db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'tobe-chat-media'`);
    assert.equal(sharedChatObj.rows.length, 1);
    // Suspended user blocked even if a rogue permissive policy existed!
    await db.exec('RESET ROLE; UPDATE public.profiles SET is_suspended = TRUE WHERE id = \'' + legacyBruno + '\';');
    await actAs(db, 'authenticated', legacyBruno);
    const suspendedChatObj = await db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'tobe-chat-media'`);
    assert.equal(suspendedChatObj.rows.length, 0);
    // Path traversal blocked on insert
    await db.exec('RESET ROLE; UPDATE public.profiles SET is_suspended = FALSE WHERE id = \'' + legacyBruno + '\';');
    await actAs(db, 'authenticated', legacyBruno);
    await assert.rejects(
      db.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('tobe-avatars', '${legacyBruno}/../evil.png')`),
      /row-level security/i,
    );
    await db.exec('ROLLBACK;');

    // 10. Verify selective REPLICA IDENTITY on all 15 TOBE tables
    const replicaRes = await db.query<{ relname: string; relreplident: string }>(`
      SELECT c.relname, c.relreplident::text
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname IN (
          'profiles', 'contact_requests', 'contacts', 'blocked_users',
          'conversations', 'conversation_members', 'messages', 'message_reactions',
          'message_receipts', 'groups', 'group_members', 'group_invitations',
          'statuses', 'status_views', 'notifications'
        )
      ORDER BY c.relname
    `);
    const repMap = new Map(replicaRes.rows.map((r) => [r.relname, r.relreplident]));
    for (const fullTbl of ['conversation_members', 'contacts', 'messages', 'group_members', 'notifications']) {
      assert.equal(repMap.get(fullTbl), 'f', `${fullTbl} must have REPLICA IDENTITY FULL`);
    }
    for (const defTbl of [
      'profiles', 'contact_requests', 'blocked_users', 'conversations',
      'message_reactions', 'message_receipts', 'groups', 'group_invitations',
      'statuses', 'status_views',
    ]) {
      assert.equal(repMap.get(defTbl), 'd', `${defTbl} must have REPLICA IDENTITY DEFAULT`);
    }

    // 11. Verify all 2-arg private helpers are revoked from authenticated & anon
    const privFns = await db.query<{ proname: string; anon_ok: boolean; auth_ok: boolean }>(`
      SELECT
        p.proname,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_ok,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_ok
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'private'
        AND p.proname IN (
          'is_user_suspended', 'is_platform_admin', 'is_blocked_between',
          'are_contacts', 'is_conversation_member', 'shares_conversation',
          'has_pending_request_with', 'is_group_member', 'is_group_admin',
          'is_group_owner', 'shares_group', 'can_view_status', 'can_view_avatar'
        )
    `);
    assert.equal(privFns.rows.length, 13);
    for (const fn of privFns.rows) {
      assert.equal(fn.anon_ok, false, `anon must NOT execute private.${fn.proname}`);
      assert.equal(fn.auth_ok, false, `authenticated must NOT execute private.${fn.proname}`);
    }

    // 11b. Verify AS RESTRICTIVE storage barriers still block anon & unauthorized users even if a rogue permissive policy exists,
    // while preserving anon access to non-TOBE buckets
    await db.exec(`
      BEGIN;
      CREATE POLICY "rogue_open_storage" ON storage.objects FOR ALL TO public USING (true) WITH CHECK (true);
    `);
    await actAs(db, 'anon');
    const anonTobeObjs = await db.query(
      `SELECT name FROM storage.objects WHERE bucket_id IN ('tobe-avatars', 'tobe-chat-media', 'tobe-status-media', 'tobe-group-media')`,
    );
    assert.equal(anonTobeObjs.rows.length, 0, 'AS RESTRICTIVE must block anon even with rogue permissive policy');
    const anonExtObjs = await db.query(
      `SELECT name FROM storage.objects WHERE bucket_id = 'external-assets'`,
    );
    assert.equal(anonExtObjs.rows.length, 1, 'Non-TOBE buckets must remain accessible when permitted');
    await db.exec('ROLLBACK;');

    // 11c. Verify read-only remote diagnostic SQL executes cleanly against real PostgreSQL schema
    const diagSql = readSql('supabase/diagnostics/remote_pre_migration_audit.sql');
    await db.exec(diagSql);

    // 12. Execute the complete transactional SQL test suite (21+ scenarios inside BEGIN ... ROLLBACK)
    await db.exec(scenariosSql);
  } finally {
    await db.close();
  }
});
