import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  generateInviteToken,
  hashInviteToken,
  normalizeUsername,
  parseStorageRef,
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
