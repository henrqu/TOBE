/**
 * TOBE Supabase Backend Verification & Controlled Smoke-Test Script
 * Usage: npx tsx scripts/supabase-backend-verify.ts
 * Requires: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 */
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
  console.error('Missing required Supabase credentials: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}

const REQUIRED_TABLES = [
  'profiles',
  'invitations',
  'contact_requests',
  'contacts',
  'blocked_users',
  'conversations',
  'conversation_members',
  'messages',
  'message_attachments',
] as const;

const REQUIRED_BUCKETS = ['tobe-avatars', 'tobe-chat-media', 'tobe-status-media'] as const;

async function main() {
  const admin = createClient(supabaseUrl!, serviceRoleKey!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1. Verify Auth & email settings
  const authSettingsRes = await fetch(`${supabaseUrl}/auth/v1/settings`, {
    headers: { apikey: anonKey! },
  });
  if (!authSettingsRes.ok) {
    throw new Error(`Auth endpoint check failed: HTTP ${authSettingsRes.status}`);
  }
  const authSettings = (await authSettingsRes.json()) as {
    external?: Record<string, boolean>;
    mailer_autoconfirm?: boolean;
    disable_signup?: boolean;
  };
  console.log('Auth settings:', {
    emailEnabled: authSettings.external?.email ?? true,
    mailerAutoconfirm: authSettings.mailer_autoconfirm ?? false,
    disableSignup: authSettings.disable_signup ?? false,
  });

  // 2. Verify required tables exist
  for (const table of REQUIRED_TABLES) {
    const { error } = await admin.from(table).select('*', { count: 'exact', head: true });
    if (error) {
      throw new Error(`Table check failed for ${table}: ${error.message}`);
    }
    console.log(`Table OK: ${table}`);
  }

  // 3. Verify or provision the 3 private buckets (non-destructive)
  const { data: buckets, error: listBucketErr } = await admin.storage.listBuckets();
  if (listBucketErr) throw new Error(`Bucket list failed: ${listBucketErr.message}`);

  for (const bucketId of REQUIRED_BUCKETS) {
    const existing = buckets?.find((b) => b.id === bucketId);
    if (!existing) {
      const { error: createErr } = await admin.storage.createBucket(bucketId, { public: false });
      if (createErr) throw new Error(`Failed creating bucket ${bucketId}: ${createErr.message}`);
      console.log(`Bucket created (private): ${bucketId}`);
    } else if (existing.public) {
      throw new Error(`Security error: bucket ${bucketId} is public instead of private!`);
    } else {
      console.log(`Bucket OK (private): ${bucketId}`);
    }
  }

  // 4. Controlled end-to-end test: Auth -> Mutual Invite -> Messaging -> RLS Isolation -> Cleanup
  const suffix = crypto.randomBytes(4).toString('hex');
  const testUsers = [
    { email: `tobe.test.a.${suffix}@example.com`, username: `tobe_a_${suffix}`, fullName: 'TOBE Test A' },
    { email: `tobe.test.b.${suffix}@example.com`, username: `tobe_b_${suffix}`, fullName: 'TOBE Test B' },
    { email: `tobe.test.c.${suffix}@example.com`, username: `tobe_c_${suffix}`, fullName: 'TOBE Test C' },
  ];
  const password = `TobeTest!${suffix}99`;
  const createdIds: string[] = [];

  try {
    for (const u of testUsers) {
      const { data, error } = await admin.auth.admin.createUser({
        email: u.email,
        password,
        email_confirm: true,
        user_metadata: { username: u.username, full_name: u.fullName },
      });
      if (error || !data.user) throw new Error(`Create test user failed: ${error?.message}`);
      createdIds.push(data.user.id);
    }

    const clientA = createClient(supabaseUrl!, anonKey!);
    const clientB = createClient(supabaseUrl!, anonKey!);
    const clientC = createClient(supabaseUrl!, anonKey!);

    await clientA.auth.signInWithPassword({ email: testUsers[0].email, password });
    await clientB.auth.signInWithPassword({ email: testUsers[1].email, password });
    await clientC.auth.signInWithPassword({ email: testUsers[2].email, password });

    // Create hashed invite by A
    const rawToken = crypto.randomBytes(24).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    const { error: invErr } = await clientA.from('invitations').insert({
      creator_id: createdIds[0],
      token_hash: tokenHash,
      label: 'Controlled test invite',
      expires_at: expiresAt,
    });
    if (invErr) throw new Error(`Invite insert failed: ${invErr.message}`);

    // Preview invite safely via RPC
    const { data: previewRows, error: prevErr } = await clientB.rpc('get_invitation_preview', {
      p_token_hash: tokenHash,
    });
    if (prevErr || !previewRows?.length) {
      throw new Error(`Invitation preview RPC failed: ${prevErr?.message}`);
    }

    // Recipient B accepts -> pending_initiator
    const { data: reqId, error: accErr } = await clientB.rpc('accept_invitation_recipient', {
      p_token_hash: tokenHash,
      p_decision: 'accept',
    });
    if (accErr || !reqId) throw new Error(`Recipient accept RPC failed: ${accErr?.message}`);

    // Initiator A confirms -> accepted
    const { data: confirmStatus, error: confErr } = await clientA.rpc('confirm_invitation_initiator', {
      p_request_id: reqId,
      p_approve: true,
    });
    if (confErr || confirmStatus !== 'accepted') {
      throw new Error(`Initiator confirm RPC failed: ${confErr?.message || confirmStatus}`);
    }

    // Fetch conversation between A and B
    const { data: convs, error: convErr } = await clientA.from('conversations').select('id').limit(1);
    if (convErr || !convs?.length) throw new Error(`Conversation lookup failed: ${convErr?.message}`);
    const convId = convs[0].id as string;

    // A sends message
    const { error: msgErr } = await clientA.from('messages').insert({
      conversation_id: convId,
      sender_id: createdIds[0],
      message_type: 'text',
      body: 'Controlled verification message',
    });
    if (msgErr) throw new Error(`Send message failed: ${msgErr.message}`);

    // Verify User C cannot read A <-> B messages via RLS
    const { data: cMsgs } = await clientC.from('messages').select('id').eq('conversation_id', convId);
    if (cMsgs && cMsgs.length > 0) {
      throw new Error('RLS isolation failure: User C read messages from A<->B!');
    }

    // Verify private storage upload (A) and RLS isolation (C denied) in tobe-chat-media
    const objectPath = `${convId}/${createdIds[0]}/verify.txt`;
    const uploadRes = await clientA.storage
      .from('tobe-chat-media')
      .upload(objectPath, Buffer.from('private-media-test'), { contentType: 'text/plain', upsert: true });
    if (uploadRes.error) throw new Error(`Storage upload failed: ${uploadRes.error.message}`);

    const cDownload = await clientC.storage.from('tobe-chat-media').download(objectPath);
    if (!cDownload.error) {
      throw new Error('Storage RLS isolation failure: User C downloaded private chat media!');
    }
    await admin.storage.from('tobe-chat-media').remove([objectPath]).catch(() => null);

    // Verify block_user_tx RPC revokes contact and blocks further direct messages
    const { error: blockErr } = await clientA.rpc('block_user_tx', {
      p_blocked_id: createdIds[1],
      p_reason: 'Controlled block check',
    });
    if (blockErr) throw new Error(`block_user_tx RPC failed: ${blockErr.message}`);

    const { error: blockedMsgErr } = await clientB.from('messages').insert({
      conversation_id: convId,
      sender_id: createdIds[1],
      message_type: 'text',
      body: 'Should be blocked by RLS',
    });
    if (!blockedMsgErr) {
      throw new Error('RLS block enforcement failure: blocked user sent a message!');
    }

    console.log(
      'Controlled Supabase smoke test PASSED (Auth, Mutual Invite RPC, Messaging, Private Storage, Block & RLS Isolation).',
    );
  } finally {
    for (const id of createdIds) {
      await admin.auth.admin.deleteUser(id).catch(() => null);
    }
  }
}

main().catch((err) => {
  console.error('Supabase verification failed:', err.message);
  process.exit(1);
});
