import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { getDb, getStorageRoot, runTransaction } from '../db.ts';
import { requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import {
  ALLOWED_MEDIA_RULES,
  checkRateLimit,
  generateSecureToken,
  hashPassword,
  resolveSafePath,
  sha256,
  signAccessToken,
  verifyPassword,
} from '../security.ts';

export const authRouter = Router();

const USERNAME_REGEX = /^[a-z0-9_]{3,30}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function saveBase64Avatar(userId: string, dataUrl: string): string | null {
  const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const mime = match[1];
  const base64 = match[2];
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0 || buffer.length > ALLOWED_MEDIA_RULES.avatar.maxBytes) return null;

  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
  const fileName = `${crypto.randomUUID()}${ext}`;
  const relPath = path.join('tobe-avatars', userId, fileName);
  const fullPath = resolveSafePath(getStorageRoot(), relPath);
  if (!fullPath) return null;

  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);
  return `/api/media/tobe-avatars/${userId}/${fileName}`;
}

authRouter.get('/config', (_req, res) => {
  res.json({
    supabaseConfigured: Boolean(process.env.VITE_SUPABASE_URL && process.env.VITE_SUPABASE_ANON_KEY),
    smtpConfigured: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER),
    oauthConfigured: false,
    webrtcTurnConfigured: Boolean(process.env.TURN_SERVER_URL),
    stripeConfigured: Boolean(process.env.STRIPE_SECRET_KEY),
    webPushConfigured: Boolean(process.env.VAPID_PUBLIC_KEY),
  });
});

authRouter.post('/register', (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkRateLimit(`register:${clientIp}`, 15, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Demasiadas tentativas de registo. Tente novamente mais tarde.' });
    return;
  }

  const body = req.body as {
    fullName?: string;
    username?: string;
    email?: string;
    password?: string;
    avatarDataUrl?: string;
    identityPublicKey?: string;
  };

  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const identityPublicKey = typeof body.identityPublicKey === 'string' ? body.identityPublicKey : null;

  if (fullName.length < 2 || fullName.length > 80) {
    res.status(400).json({ error: 'O nome completo deve ter entre 2 e 80 caracteres.' });
    return;
  }
  if (!USERNAME_REGEX.test(username)) {
    res.status(400).json({ error: 'Nome de utilizador inválido (3-30 caracteres: a-z, 0-9 ou _).' });
    return;
  }
  if (!EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: 'Endereço de email inválido.' });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    res.status(400).json({ error: 'A palavra-passe deve ter pelo menos 8 caracteres.' });
    return;
  }

  const db = getDb();
  const existingEmail = db.prepare(`SELECT id FROM auth_users WHERE email = ?`).get(email);
  if (existingEmail) {
    res.status(409).json({ error: 'Este endereço de email já está registado.' });
    return;
  }
  const existingUser = db.prepare(`SELECT id FROM profiles WHERE username = ?`).get(username);
  if (existingUser) {
    res.status(409).json({ error: 'Este nome de utilizador já está em utilização.' });
    return;
  }

  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const passwordHash = hashPassword(password);
  const avatarUrl = typeof body.avatarDataUrl === 'string' && body.avatarDataUrl ? saveBase64Avatar(userId, body.avatarDataUrl) : null;
  const verifyToken = generateSecureToken(24);
  const verifyExpires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const sessionExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  runTransaction((tx) => {
    tx.prepare(`INSERT INTO auth_users (id, email, password_hash, email_verified) VALUES (?, ?, ?, 0)`).run(
      userId,
      email,
      passwordHash,
    );

    tx.prepare(
      `INSERT INTO profiles (id, username, full_name, avatar_url, identity_public_key)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(userId, username, fullName, avatarUrl, identityPublicKey);

    tx.prepare(`INSERT INTO user_settings (user_id) VALUES (?)`).run(userId);

    const freePlan = tx.prepare(`SELECT id FROM plans WHERE code = 'FREE' LIMIT 1`).get() as { id: string } | undefined;
    if (freePlan) {
      tx.prepare(`INSERT INTO subscriptions (id, user_id, plan_id, provider, status) VALUES (?, ?, ?, 'none', 'active')`).run(
        crypto.randomUUID(),
        userId,
        freePlan.id,
      );
    }

    tx.prepare(
      `INSERT INTO email_tokens (id, user_id, token_hash, purpose, expires_at)
       VALUES (?, ?, ?, 'verify_email', ?)`,
    ).run(crypto.randomUUID(), userId, sha256(verifyToken), verifyExpires);

    tx.prepare(
      `INSERT INTO sessions (id, user_id, user_agent, ip_address, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(sessionId, userId, req.get('user-agent') || 'Browser', clientIp, sessionExpires);
  });

  const accessToken = signAccessToken(userId, sessionId);
  const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER);

  res.status(201).json({
    accessToken,
    user: {
      id: userId,
      email,
      emailVerified: false,
      username,
      fullName,
      avatarUrl,
    },
    verificationNotice: smtpConfigured
      ? 'Enviámos um link de confirmação para o seu email.'
      : 'Modo de desenvolvimento (SMTP não configurado): utilize o link de confirmação gerado abaixo para validar o seu email.',
    devVerificationToken: smtpConfigured ? undefined : verifyToken,
  });
});

authRouter.post('/verify-email', (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) {
    res.status(400).json({ error: 'Token de confirmação em falta.' });
    return;
  }

  const db = getDb();
  const tokenRow = db
    .prepare(
      `SELECT id, user_id, expires_at, used_at FROM email_tokens
       WHERE token_hash = ? AND purpose = 'verify_email'`,
    )
    .get(sha256(token)) as { id: string; user_id: string; expires_at: string; used_at: string | null } | undefined;

  if (!tokenRow || tokenRow.used_at || new Date(tokenRow.expires_at).getTime() < Date.now()) {
    res.status(400).json({ error: 'Token de confirmação inválido ou expirado.' });
    return;
  }

  runTransaction((tx) => {
    tx.prepare(`UPDATE email_tokens SET used_at = datetime('now') WHERE id = ?`).run(tokenRow.id);
    tx.prepare(`UPDATE auth_users SET email_verified = 1 WHERE id = ?`).run(tokenRow.user_id);
  });

  res.json({ verified: true });
});

authRouter.post('/resend-verification', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const db = getDb();
  const user = db.prepare(`SELECT email_verified FROM auth_users WHERE id = ?`).get(userId) as
    | { email_verified: number }
    | undefined;

  if (!user) {
    res.status(404).json({ error: 'Utilizador não encontrado.' });
    return;
  }
  if (user.email_verified === 1) {
    res.json({ alreadyVerified: true });
    return;
  }

  const verifyToken = generateSecureToken(24);
  const verifyExpires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO email_tokens (id, user_id, token_hash, purpose, expires_at)
     VALUES (?, ?, ?, 'verify_email', ?)`,
  ).run(crypto.randomUUID(), userId, sha256(verifyToken), verifyExpires);

  const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER);
  res.json({
    sent: true,
    smtpConfigured,
    devVerificationToken: smtpConfigured ? undefined : verifyToken,
  });
});

authRouter.post('/login', (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkRateLimit(`login:${clientIp}`, 25, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Demasiadas tentativas de login. Aguarde alguns minutos.' });
    return;
  }

  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password) {
    res.status(400).json({ error: 'Indique o email e a palavra-passe.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.password_hash, u.email_verified,
              p.username, p.full_name, p.avatar_url, p.is_platform_admin, p.is_suspended
       FROM auth_users u
       JOIN profiles p ON p.id = u.id
       WHERE u.email = ?`,
    )
    .get(email) as
    | {
        id: string;
        email: string;
        password_hash: string;
        email_verified: number;
        username: string;
        full_name: string;
        avatar_url: string | null;
        is_platform_admin: number;
        is_suspended: number;
      }
    | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Credenciais inválidas.' });
    return;
  }

  if (row.is_suspended === 1) {
    res.status(403).json({ error: 'Esta conta encontra-se suspensa.' });
    return;
  }

  const sessionId = crypto.randomUUID();
  const sessionExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO sessions (id, user_id, user_agent, ip_address, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(sessionId, row.id, req.get('user-agent') || 'Browser', clientIp, sessionExpires);

  db.prepare(`UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?`).run(row.id);

  const accessToken = signAccessToken(row.id, sessionId);
  res.json({
    accessToken,
    user: {
      id: row.id,
      email: row.email,
      emailVerified: row.email_verified === 1,
      username: row.username,
      fullName: row.full_name,
      avatarUrl: row.avatar_url,
      isPlatformAdmin: row.is_platform_admin === 1,
    },
  });
});

authRouter.post('/logout', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  db.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE id = ?`).run(req.auth!.sessionId);
  res.json({ ok: true });
});

authRouter.post('/forgot-password', (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkRateLimit(`forgot:${clientIp}`, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Demasiados pedidos. Tente mais tarde.' });
    return;
  }
  const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER);
  if (!smtpConfigured) {
    res.status(503).json({
      error: 'Recuperação por email indisponível: configure SMTP_HOST e SMTP_USER nas variáveis de ambiente.',
    });
    return;
  }
  res.json({
    message: 'Se o email existir na plataforma, enviaremos instruções de recuperação.',
  });
});

authRouter.post('/reset-password', (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (!token || newPassword.length < 8) {
    res.status(400).json({ error: 'Token válido e nova palavra-passe (mínimo 8 caracteres) obrigatórios.' });
    return;
  }
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, user_id, expires_at, used_at FROM email_tokens
       WHERE token_hash = ? AND purpose = 'reset_password'`,
    )
    .get(sha256(token)) as { id: string; user_id: string; expires_at: string; used_at: string | null } | undefined;

  if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
    res.status(400).json({ error: 'Token inválido ou expirado.' });
    return;
  }

  runTransaction((tx) => {
    tx.prepare(`UPDATE email_tokens SET used_at = datetime('now') WHERE id = ?`).run(row.id);
    tx.prepare(`UPDATE auth_users SET password_hash = ? WHERE id = ?`).run(hashPassword(newPassword), row.user_id);
    tx.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ?`).run(row.user_id);
  });

  res.json({ ok: true });
});

authRouter.post('/change-password', requireAuth, (req: AuthedRequest, res) => {
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (newPassword.length < 8 || newPassword.length > 128) {
    res.status(400).json({ error: 'A nova palavra-passe deve ter entre 8 e 128 caracteres.' });
    return;
  }

  const db = getDb();
  const user = db.prepare(`SELECT password_hash FROM auth_users WHERE id = ?`).get(req.auth!.userId) as
    | { password_hash: string }
    | undefined;
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    res.status(401).json({ error: 'Palavra-passe atual incorreta.' });
    return;
  }

  runTransaction((tx) => {
    tx.prepare(`UPDATE auth_users SET password_hash = ? WHERE id = ?`).run(hashPassword(newPassword), req.auth!.userId);
    tx.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND id <> ?`).run(
      req.auth!.userId,
      req.auth!.sessionId,
    );
  });

  res.json({ ok: true });
});

authRouter.get('/sessions', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, user_agent, ip_address, last_active_at, created_at, expires_at
       FROM sessions
       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > datetime('now')
       ORDER BY last_active_at DESC`,
    )
    .all(req.auth!.userId) as Array<{
    id: string;
    user_agent: string;
    ip_address: string;
    last_active_at: string;
    created_at: string;
    expires_at: string;
  }>;

  res.json(
    rows.map((s) => ({
      id: s.id,
      userAgent: s.user_agent,
      ipAddress: s.ip_address,
      lastActiveAt: s.last_active_at,
      createdAt: s.created_at,
      isCurrent: s.id === req.auth!.sessionId,
    })),
  );
});

authRouter.delete('/sessions/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const result = db
    .prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE id = ? AND user_id = ?`)
    .run(req.params.id, req.auth!.userId);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Sessão não encontrada.' });
    return;
  }
  res.json({ ok: true });
});
