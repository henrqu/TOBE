import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tobe-test-'));
process.env.TOBE_NO_LISTEN = '1';
process.env.TOBE_DB_PATH = path.join(tmpDir, 'test.db');
process.env.TOBE_STORAGE_DIR = path.join(tmpDir, 'storage');

const { createTobeApp } = await import('../server.ts');
const { getDb } = await import('../server/db.ts');

const app = createTobeApp();
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address() as { port: number };
const baseUrl = `http://127.0.0.1:${address.port}`;

async function api(route: string, options: RequestInit = {}, token?: string) {
  const headers = new Headers(options.headers || {});
  headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers });
  const data = await res.json();
  return { status: res.status, data };
}

test('TOBE security, mutual-approval, block enforcement, and user isolation', async () => {
  try {
    // 1. Unauthenticated private route rejection
    const unauth = await api('/api/conversations');
    assert.equal(unauth.status, 401);

    // 2. Register three independent users
    const regA = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Alice Silva',
        username: 'alice_s',
        email: 'alice@example.com',
        password: 'Password123!',
      }),
    });
    assert.equal(regA.status, 201);
    const tokenA = regA.data.accessToken as string;

    const regB = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Bruno Costa',
        username: 'bruno_c',
        email: 'bruno@example.com',
        password: 'Password123!',
      }),
    });
    assert.equal(regB.status, 201);
    const tokenB = regB.data.accessToken as string;

    const regC = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Carla Dias',
        username: 'carla_d',
        email: 'carla@example.com',
        password: 'Password123!',
      }),
    });
    assert.equal(regC.status, 201);
    const tokenC = regC.data.accessToken as string;

    // 2b. Verify email confirmation token works for Alice
    const verifyRes = await api(
      '/api/auth/verify-email',
      { method: 'POST', body: JSON.stringify({ token: regA.data.devVerificationToken }) },
      tokenA,
    );
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.verified, true);

    // 2c. Upload private avatar for Alice -> authorized for Alice, denied (403) for non-contact Carla
    const tinyPngBase64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW1sAAAAASUVORK5CYII=';
    const avatarRes = await api('/api/profiles/avatar', { method: 'POST', body: JSON.stringify({ dataUrl: tinyPngBase64 }) }, tokenA);
    assert.equal(avatarRes.status, 200);
    assert.ok(String(avatarRes.data.avatarUrl).startsWith('/api/media/tobe-avatars/'));

    const unauthAvatar = await fetch(`${baseUrl}${avatarRes.data.avatarUrl}`);
    assert.equal(unauthAvatar.status, 401);

    const carlaAvatar = await fetch(`${baseUrl}${avatarRes.data.avatarUrl}`, {
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    assert.equal(carlaAvatar.status, 403);

    // 3. Alice generates invite; verify plaintext token is NOT stored in DB
    const invRes = await api('/api/invitations', { method: 'POST', body: JSON.stringify({ label: 'Para Bruno' }) }, tokenA);
    assert.equal(invRes.status, 201);
    const rawToken = invRes.data.token as string;
    const dbInvite = getDb().prepare(`SELECT token_hash FROM invitations WHERE id = ?`).get(invRes.data.id) as {
      token_hash: string;
    };
    assert.notEqual(dbInvite.token_hash, rawToken);

    // 4. Self-approval blocked
    const selfAccept = await api(
      '/api/invitations/accept',
      { method: 'POST', body: JSON.stringify({ token: rawToken, decision: 'accept' }) },
      tokenA,
    );
    assert.equal(selfAccept.status, 400);

    // 5. Bruno accepts -> state becomes pending_initiator (NOT yet contacts!)
    const brunoAccept = await api(
      '/api/invitations/accept',
      { method: 'POST', body: JSON.stringify({ token: rawToken, decision: 'accept' }) },
      tokenB,
    );
    assert.equal(brunoAccept.status, 200);
    assert.equal(brunoAccept.data.state, 'pending_initiator');

    const brunoContactsBefore = await api('/api/contacts', {}, tokenB);
    assert.equal(brunoContactsBefore.data.length, 0);

    // 6. Alice gives final mutual confirmation -> accepted + direct conversation created
    const aliceConfirm = await api(
      `/api/invitations/requests/${brunoAccept.data.requestId}/respond`,
      { method: 'POST', body: JSON.stringify({ approve: true }) },
      tokenA,
    );
    assert.equal(aliceConfirm.status, 200);
    assert.equal(aliceConfirm.data.state, 'accepted');
    const convId = aliceConfirm.data.conversationId as string;

    // 7. Alice sends private message & private attachment in tobe-chat-media to Bruno
    const msgRes = await api(
      `/api/conversations/${convId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          body: 'Olá Bruno em privado',
          attachment: {
            dataUrl: 'data:text/plain;base64,SGVsbG8gVE9CRQ==',
            fileName: 'nota.txt',
          },
        }),
      },
      tokenA,
    );
    assert.equal(msgRes.status, 201);
    const mediaUrl = msgRes.data.attachments[0].url as string;
    assert.ok(mediaUrl.startsWith('/api/media/tobe-chat-media/'));

    const brunoMedia = await fetch(`${baseUrl}${mediaUrl}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(brunoMedia.status, 200);

    // 8. Carla (User C) CANNOT read Alice <-> Bruno messages or private chat media
    const carlaRead = await api(`/api/conversations/${convId}/messages`, {}, tokenC);
    assert.equal(carlaRead.status, 403);
    const carlaMedia = await fetch(`${baseUrl}${mediaUrl}`, {
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    assert.equal(carlaMedia.status, 403);

    // 8b. Private status media in tobe-status-media: Bruno (contact) allowed, Carla (non-contact) denied
    const statusRes = await api(
      '/api/statuses',
      {
        method: 'POST',
        body: JSON.stringify({
          content: 'Estado privado',
          mediaType: 'image',
          mediaDataUrl: tinyPngBase64,
          privacyMode: 'all_contacts',
        }),
      },
      tokenA,
    );
    assert.equal(statusRes.status, 201);
    const statusesList = await api('/api/statuses', {}, tokenB);
    assert.equal(statusesList.status, 200);
    const statusMediaUrl = statusesList.data[0].mediaUrl as string;
    assert.ok(statusMediaUrl.startsWith('/api/media/tobe-status-media/'));
    const brunoStatusMedia = await fetch(`${baseUrl}${statusMediaUrl}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(brunoStatusMedia.status, 200);
    const carlaStatusMedia = await fetch(`${baseUrl}${statusMediaUrl}`, {
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    assert.equal(carlaStatusMedia.status, 403);

    // 9. Alice blocks Bruno -> Bruno cannot send messages and cannot bypass block with new invite
    const blockRes = await api(
      '/api/contacts/block',
      { method: 'POST', body: JSON.stringify({ userId: regB.data.user.id }) },
      tokenA,
    );
    assert.equal(blockRes.status, 200);

    const brunoBlockedSend = await api(
      `/api/conversations/${convId}/messages`,
      { method: 'POST', body: JSON.stringify({ body: 'Tentativa bloqueada' }) },
      tokenB,
    );
    assert.equal(brunoBlockedSend.status, 403);

    const inv2 = await api('/api/invitations', { method: 'POST', body: JSON.stringify({}) }, tokenA);
    const brunoBypass = await api(
      '/api/invitations/accept',
      { method: 'POST', body: JSON.stringify({ token: inv2.data.token, decision: 'accept' }) },
      tokenB,
    );
    assert.equal(brunoBypass.status, 403);

    // 10. Claim admin on Alice and verify admin overview does NOT expose private messages
    const claim = await api('/api/admin/claim', { method: 'POST', body: JSON.stringify({ passcode: 'AdminPass123!' }) }, tokenA);
    assert.equal(claim.status, 200);
    const adminOverview = await api('/api/admin/overview', {}, tokenA);
    assert.equal(adminOverview.status, 200);
    assert.equal(JSON.stringify(adminOverview.data).includes('Olá Bruno em privado'), false);
  } finally {
    server.close();
    server.closeAllConnections?.();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
