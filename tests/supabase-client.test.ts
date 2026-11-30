import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { mapAuthError } from '../src/hooks/useAuth.tsx';
import { isValidSupabaseUrl } from '../src/services/supabaseClient.ts';
import {
  cleanupExpiredStatuses,
  createGroup,
  createStatus,
  deleteStatus,
  fetchMyGroupInvitations,
  fetchMyGroups,
  fetchStatusesFeed,
  generateInviteToken,
  hashInviteToken,
  inviteToGroup,
  leaveGroup,
  normalizeInvitePreviewRow,
  normalizeUsername,
  parseStorageRef,
  recordStatusView,
  removeGroupMember,
  removeMyAvatar,
  respondGroupInvitation,
  setConversationArchived,
  setConversationMuted,
  setGroupMuted,
  toggleMessageReaction,
  updateGroup,
  updateGroupMemberRole,
} from '../src/services/supabaseData.ts';

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('WebCrypto invite token generation and SHA-256 hashing', async () => {
  const tokenA = generateInviteToken();
  const tokenB = generateInviteToken();
  assert.ok(tokenA.length >= 24);
  assert.notEqual(tokenA, tokenB);

  const hashA1 = await hashInviteToken(tokenA);
  const hashA2 = await hashInviteToken(tokenA);
  assert.equal(hashA1, hashA2);
  assert.match(hashA1, /^[a-f0-9]{64}$/);
  assert.notEqual(hashA1, tokenA);
});

test('Storage path parsing and username normalization', () => {
  assert.deepEqual(parseStorageRef('tobe-avatars/user-1/avatar.png'), {
    bucket: 'tobe-avatars',
    path: 'user-1/avatar.png',
  });
  assert.deepEqual(parseStorageRef('/tobe-chat-media/conv-1/u1/doc.pdf'), {
    bucket: 'tobe-chat-media',
    path: 'conv-1/u1/doc.pdf',
  });
  assert.deepEqual(parseStorageRef('tobe-status-media/user-1/story.mp4'), {
    bucket: 'tobe-status-media',
    path: 'user-1/story.mp4',
  });
  assert.deepEqual(parseStorageRef('tobe-group-media/grp-1/u1/photo.webp'), {
    bucket: 'tobe-group-media',
    path: 'grp-1/u1/photo.webp',
  });
  assert.equal(parseStorageRef('https://example.com/a.png'), null);

  assert.equal(normalizeUsername('Mariana.Silva!', '12345678-aaaa'), 'mariana_silva_');
  assert.equal(normalizeUsername('ab', '12345678-aaaa'), 'user_12345678');
});

test('Frontend src has zero /api/* endpoints, zero /ws sockets, and zero service_role references', () => {
  const srcFiles = walkFiles(path.resolve(process.cwd(), 'src'));
  assert.ok(srcFiles.length > 0);
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(content.includes('/api/'), false, `Unexpected /api/ reference in ${file}`);
    assert.equal(/\/ws\b/.test(content), false, `Unexpected /ws reference in ${file}`);
    assert.equal(content.includes('service_role'), false, `Forbidden service_role reference in ${file}`);
  }
});

test('Vercel SPA fallback configuration exists for deep links', () => {
  const vercelRaw = fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8');
  const vercelCfg = JSON.parse(vercelRaw) as { rewrites?: Array<{ source: string; destination: string }> };
  assert.ok(
    vercelCfg.rewrites?.some((r) => r.source === '/(.*)' && r.destination === '/index.html'),
    'vercel.json must rewrite SPA routes to /index.html',
  );
});

test('Supabase URL validation and Auth persistence configuration', () => {
  assert.equal(isValidSupabaseUrl('https://xyzcompany.supabase.co'), true);
  assert.equal(isValidSupabaseUrl('http://127.0.0.1:54321'), true);
  assert.equal(isValidSupabaseUrl('ftp://invalid.example.com'), false);
  assert.equal(isValidSupabaseUrl('not-a-url'), false);
  assert.equal(isValidSupabaseUrl(undefined), false);

  const clientSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/supabaseClient.ts'),
    'utf8',
  );
  assert.match(clientSrc, /persistSession:\s*true/);
  assert.match(clientSrc, /autoRefreshToken:\s*true/);
  assert.match(clientSrc, /detectSessionInUrl:\s*true/);
});

test('Auth hook uses Supabase Auth SDK directly and maps errors clearly in Portuguese', () => {
  const authHookSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/hooks/useAuth.tsx'),
    'utf8',
  );
  for (const method of [
    'signUp',
    'signInWithPassword',
    'signOut',
    'resetPasswordForEmail',
    'updateUser',
    'getSession',
    'onAuthStateChange',
  ]) {
    const pattern = new RegExp(`supabase\\.auth\\s*\\.\\s*${method}\\b`);
    assert.match(authHookSrc, pattern, `Expected supabase.auth.${method} in src/hooks/useAuth.tsx`);
  }

  assert.match(mapAuthError(new Error('Invalid login credentials')).message, /Email ou palavra-passe inválidos/);
  assert.match(mapAuthError(new Error('Email not confirmed')).message, /Email ainda não confirmado/);
  assert.match(mapAuthError(new Error('User already registered')).message, /já está registado/);
  assert.match(
    mapAuthError(new Error('Database error saving new user')).message,
    /public\.profiles.*auth\.users/,
  );
  assert.match(
    mapAuthError(
      new Error('insert or update on table "profiles" violates foreign key constraint "profiles_id_fkey"'),
    ).message,
    /auth\.users/,
  );
  assert.match(
    mapAuthError(new Error("Could not find the table 'public.profiles' in the schema cache")).message,
    /tabela public\.profiles ainda não existe/,
  );
  assert.match(mapAuthError({ message: 'Not Found', status: 404 }).message, /404/);
});

test('Frontend src never performs INSERT or UPSERT on profiles (handled by DB trigger)', () => {
  const srcFiles = walkFiles(path.resolve(process.cwd(), 'src'));
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      /\.from\(\s*['"]profiles['"]\s*\)\s*\.\s*(insert|upsert)\s*\(/.test(content),
      false,
      `Forbidden profiles insert/upsert found in ${file}`,
    );
  }
});

test('createInvitation verifies session and auth.getUser() and sets inviter_id/creator_id from user.id without logging tokens', () => {
  const dataSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/supabaseData.ts'),
    'utf8',
  );
  const fnStart = dataSrc.indexOf('export async function createInvitation');
  assert.ok(fnStart >= 0, 'createInvitation must exist in supabaseData.ts');
  const fnEnd = dataSrc.indexOf('export async function revokeInvitation', fnStart);
  const fnBody = dataSrc.slice(fnStart, fnEnd > fnStart ? fnEnd : undefined);

  assert.match(fnBody, /supabase\.auth\.getSession\(\)/);
  assert.match(fnBody, /supabase\.auth\.getUser\(\)/);
  assert.match(fnBody, /inviter_id:\s*authenticatedUserId/);
  assert.match(fnBody, /creator_id:\s*authenticatedUserId/);
  assert.match(fnBody, /import\.meta\.env\?\.DEV/);
  assert.equal(/console\.\w+\([^)]*\btoken\b/.test(fnBody), false, 'Must not log raw token');
  assert.equal(
    /console\.\w+\([^)]*token_hash:\s*insertPayload\.token_hash/.test(fnBody),
    false,
    'Must not log token_hash value',
  );
});

test('Groups, Statuses, Avatar cleanup, Chat controls, and Realtime listeners are wired in frontend', () => {
  for (const fn of [
    removeMyAvatar,
    setConversationMuted,
    setConversationArchived,
    toggleMessageReaction,
    fetchMyGroups,
    fetchMyGroupInvitations,
    createGroup,
    updateGroup,
    inviteToGroup,
    respondGroupInvitation,
    updateGroupMemberRole,
    removeGroupMember,
    leaveGroup,
    setGroupMuted,
    fetchStatusesFeed,
    createStatus,
    recordStatusView,
    deleteStatus,
    cleanupExpiredStatuses,
  ]) {
    assert.equal(typeof fn, 'function');
  }

  const groupsPage = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/GroupsPage.tsx'), 'utf8');
  const statusesPage = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/StatusesPage.tsx'), 'utf8');
  assert.equal(groupsPage.includes('Funcionalidade pendente de migração'), false);
  assert.equal(statusesPage.includes('Funcionalidade pendente de migração'), false);

  const realtimeSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/hooks/useRealtime.ts'), 'utf8');
  for (const tbl of [
    'messages',
    'message_reactions',
    'message_receipts',
    'conversations',
    'conversation_members',
    'contact_requests',
    'contacts',
    'blocked_users',
    'groups',
    'group_members',
    'group_invitations',
    'statuses',
    'status_views',
    'notifications',
    'profiles',
  ]) {
    assert.match(realtimeSrc, new RegExp(`table:\\s*'${tbl}'`), `Missing realtime listener for ${tbl}`);
  }
});

test('Invite validation previews via get_invitation_preview without accepting or clearing the link', () => {
  const invitesPage = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/InvitesPage.tsx'), 'utf8');
  const inviteAcceptPage = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/InviteAcceptPage.tsx'),
    'utf8',
  );

  // InvitesPage validation step must call getInvitationPreview and never acceptInvitationRecipient
  const validateStart = invitesPage.indexOf('const validateManualInvite');
  const respondStart = invitesPage.indexOf('const respondManualInvite');
  assert.ok(validateStart >= 0 && respondStart > validateStart);
  const validateBody = invitesPage.slice(validateStart, respondStart);

  assert.match(validateBody, /getInvitationPreview\s*\(/);
  assert.equal(validateBody.includes('acceptInvitationRecipient'), false);
  assert.equal(validateBody.includes("setManualToken('')"), false);

  // Explicit Aceitar / Rejeitar actions must pass 'accept' / 'reject'
  assert.match(invitesPage, /Validar convite/);
  assert.match(invitesPage, /onClick=\{\(\)\s*=>\s*respondManualInvite\('accept'\)\}/);
  assert.match(invitesPage, /onClick=\{\(\)\s*=>\s*respondManualInvite\('reject'\)\}/);

  // InviteAcceptPage must preview first and only accept/reject on button clicks
  assert.match(inviteAcceptPage, /getInvitationPreview\s*\(/);
  assert.match(inviteAcceptPage, /refetchOnWindowFocus:\s*false/);
  assert.match(inviteAcceptPage, /onClick=\{\(\)\s*=>\s*respond\('accept'\)\}/);
  assert.match(inviteAcceptPage, /onClick=\{\(\)\s*=>\s*respond\('reject'\)\}/);
});

test('normalizeInvitePreviewRow resolves inviter display name safely without ever returning undefined', () => {
  const standard = normalizeInvitePreviewRow([
    {
      invitation_id: 'inv-1',
      label: 'Familia',
      expires_at: '2027-01-01T00:00:00Z',
      inviter_full_name: 'Maria Silva',
      inviter_username: 'mariasilva',
      inviter_avatar_url: null,
    },
  ]);
  assert.equal(standard.inviter.fullName, 'Maria Silva');
  assert.equal(standard.inviter.username, 'mariasilva');

  // Legacy/alternate RPC payload missing inviter_full_name -> falls back cleanly
  const usernameFallback = normalizeInvitePreviewRow({
    invitation_id: 'inv-2',
    expires_at: '2027-01-01T00:00:00Z',
    inviter_username: 'joao_tobe',
  });
  assert.equal(usernameFallback.inviter.fullName, 'joao_tobe');
  assert.equal(usernameFallback.inviter.username, 'joao_tobe');

  const emailFallback = normalizeInvitePreviewRow({
    id: 'inv-3',
    expires_at: '2027-01-01T00:00:00Z',
    inviter_email: 'ana@example.com',
  });
  assert.equal(emailFallback.inviter.fullName, 'ana@example.com');
  assert.equal(emailFallback.inviter.username, 'ana');

  const genericFallback = normalizeInvitePreviewRow({
    invitation_id: 'inv-4',
    expires_at: '2027-01-01T00:00:00Z',
  });
  assert.equal(genericFallback.inviter.fullName, 'O remetente');
  assert.equal(genericFallback.inviter.username, 'utilizador');
});

test('Stage 2 mutual approval flow wires getInviterDisplayName, initiator confirmations, and realtime invalidation', () => {
  const invitesPage = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/InvitesPage.tsx'), 'utf8');
  const homePage = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/HomePage.tsx'), 'utf8');
  const contactsPage = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/ContactsPage.tsx'), 'utf8');
  const realtimeSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/hooks/useRealtime.ts'), 'utf8');

  assert.match(invitesPage, /getInviterDisplayName/);
  assert.equal(invitesPage.includes('validatedInvite.preview.inviter.fullName} recebeu'), false);
  assert.match(invitesPage, /confirmInvitationInitiator/);
  assert.match(homePage, /confirmInvitationInitiator/);
  assert.match(contactsPage, /confirmInvitationInitiator/);
  assert.match(contactsPage, /fetchMyContactRequests/);

  // Realtime notifications listener must also refresh contact-requests and contacts
  const notifStart = realtimeSrc.indexOf("table: 'notifications'");
  assert.ok(notifStart >= 0);
  const notifSlice = realtimeSrc.slice(notifStart, notifStart + 450);
  assert.match(notifSlice, /queryKey:\s*\['contact-requests'\]/);
  assert.match(notifSlice, /queryKey:\s*\['contacts'\]/);
});


