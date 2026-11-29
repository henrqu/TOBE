import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { areContacts, getDb, getStorageRoot } from '../db.ts';
import { requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import { ALLOWED_MEDIA_RULES, resolveSafePath } from '../security.ts';

export const profilesRouter = Router();

profilesRouter.get('/me', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.email_verified,
              p.username, p.full_name, p.avatar_url, p.bio, p.status_text,
              p.identity_public_key, p.is_platform_admin, p.last_seen_at, p.created_at,
              s.theme, s.language, s.show_last_seen, s.show_read_receipts,
              s.show_online_status, s.allow_group_invites, s.push_notifications_enabled,
              pl.code as plan_code, pl.name as plan_name, pl.storage_limit_mb, pl.max_groups, pl.max_file_size_mb
       FROM auth_users u
       JOIN profiles p ON p.id = u.id
       LEFT JOIN user_settings s ON s.user_id = u.id
       LEFT JOIN subscriptions sub ON sub.user_id = u.id AND sub.status = 'active'
       LEFT JOIN plans pl ON pl.id = sub.plan_id
       WHERE u.id = ?
       LIMIT 1`,
    )
    .get(req.auth!.userId) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Perfil não encontrado.' });
    return;
  }

  res.json({
    id: row.id,
    email: row.email,
    emailVerified: row.email_verified === 1,
    username: row.username,
    fullName: row.full_name,
    avatarUrl: row.avatar_url,
    bio: row.bio,
    statusText: row.status_text,
    identityPublicKey: row.identity_public_key,
    isPlatformAdmin: row.is_platform_admin === 1,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
    settings: {
      theme: row.theme || 'system',
      language: row.language || 'pt',
      showLastSeen: row.show_last_seen !== 0,
      showReadReceipts: row.show_read_receipts !== 0,
      showOnlineStatus: row.show_online_status !== 0,
      allowGroupInvites: row.allow_group_invites !== 0,
      pushNotificationsEnabled: row.push_notifications_enabled !== 0,
    },
    plan: {
      code: row.plan_code || 'FREE',
      name: row.plan_name || 'TOBE Free',
      storageLimitMb: row.storage_limit_mb || 512,
      maxGroups: row.max_groups || 5,
      maxFileSizeMb: row.max_file_size_mb || 15,
    },
  });
});

profilesRouter.patch('/me', requireAuth, (req: AuthedRequest, res) => {
  const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : undefined;
  const bio = typeof req.body?.bio === 'string' ? req.body.bio.trim().slice(0, 280) : undefined;
  const statusText = typeof req.body?.statusText === 'string' ? req.body.statusText.trim().slice(0, 80) : undefined;
  const identityPublicKey = typeof req.body?.identityPublicKey === 'string' ? req.body.identityPublicKey : undefined;

  if (fullName !== undefined && (fullName.length < 2 || fullName.length > 80)) {
    res.status(400).json({ error: 'O nome deve ter entre 2 e 80 caracteres.' });
    return;
  }

  const db = getDb();
  const current = db.prepare(`SELECT full_name, bio, status_text, identity_public_key FROM profiles WHERE id = ?`).get(
    req.auth!.userId,
  ) as { full_name: string; bio: string; status_text: string; identity_public_key: string | null } | undefined;

  if (!current) {
    res.status(404).json({ error: 'Perfil não encontrado.' });
    return;
  }

  db.prepare(
    `UPDATE profiles
     SET full_name = ?, bio = ?, status_text = ?, identity_public_key = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(
    fullName ?? current.full_name,
    bio ?? current.bio,
    statusText ?? current.status_text,
    identityPublicKey ?? current.identity_public_key,
    req.auth!.userId,
  );

  res.json({ ok: true });
});

profilesRouter.patch('/settings', requireAuth, (req: AuthedRequest, res) => {
  const body = req.body as Record<string, unknown>;
  const db = getDb();

  const current = db.prepare(`SELECT * FROM user_settings WHERE user_id = ?`).get(req.auth!.userId) as
    | Record<string, unknown>
    | undefined;

  const theme = typeof body.theme === 'string' && ['light', 'dark', 'system'].includes(body.theme) ? body.theme : (current?.theme as string) || 'system';
  const language = typeof body.language === 'string' && ['pt', 'en', 'es', 'fr'].includes(body.language) ? body.language : (current?.language as string) || 'pt';
  const showLastSeen = typeof body.showLastSeen === 'boolean' ? (body.showLastSeen ? 1 : 0) : Number(current?.show_last_seen ?? 1);
  const showReadReceipts = typeof body.showReadReceipts === 'boolean' ? (body.showReadReceipts ? 1 : 0) : Number(current?.show_read_receipts ?? 1);
  const showOnlineStatus = typeof body.showOnlineStatus === 'boolean' ? (body.showOnlineStatus ? 1 : 0) : Number(current?.show_online_status ?? 1);
  const allowGroupInvites = typeof body.allowGroupInvites === 'boolean' ? (body.allowGroupInvites ? 1 : 0) : Number(current?.allow_group_invites ?? 1);
  const pushEnabled = typeof body.pushNotificationsEnabled === 'boolean' ? (body.pushNotificationsEnabled ? 1 : 0) : Number(current?.push_notifications_enabled ?? 1);

  db.prepare(
    `INSERT INTO user_settings (user_id, theme, language, show_last_seen, show_read_receipts, show_online_status, allow_group_invites, push_notifications_enabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       theme = excluded.theme,
       language = excluded.language,
       show_last_seen = excluded.show_last_seen,
       show_read_receipts = excluded.show_read_receipts,
       show_online_status = excluded.show_online_status,
       allow_group_invites = excluded.allow_group_invites,
       push_notifications_enabled = excluded.push_notifications_enabled,
       updated_at = datetime('now')`,
  ).run(req.auth!.userId, theme, language, showLastSeen, showReadReceipts, showOnlineStatus, allowGroupInvites, pushEnabled);

  res.json({ ok: true });
});

profilesRouter.post('/avatar', requireAuth, (req: AuthedRequest, res) => {
  const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
  const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    res.status(400).json({ error: 'Formato inválido. Utilize JPEG, PNG ou WebP.' });
    return;
  }
  const mime = match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > ALLOWED_MEDIA_RULES.avatar.maxBytes) {
    res.status(400).json({ error: 'A fotografia deve ter até 5 MB.' });
    return;
  }

  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
  const fileName = `${crypto.randomUUID()}${ext}`;
  const relPath = path.join('tobe-avatars', req.auth!.userId, fileName);
  const fullPath = resolveSafePath(getStorageRoot(), relPath);
  if (!fullPath) {
    res.status(400).json({ error: 'Caminho inválido.' });
    return;
  }

  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);

  const avatarUrl = `/api/media/tobe-avatars/${req.auth!.userId}/${fileName}`;
  getDb().prepare(`UPDATE profiles SET avatar_url = ?, updated_at = datetime('now') WHERE id = ?`).run(
    avatarUrl,
    req.auth!.userId,
  );

  res.json({ avatarUrl });
});

export const mediaRouter = Router();

mediaRouter.get('/:bucket/:scopeId/:fileName', requireAuth, (req: AuthedRequest, res) => {
  const bucket = String(req.params.bucket);
  const scopeId = String(req.params.scopeId);
  const fileName = String(req.params.fileName);
  const requesterId = req.auth!.userId;

  if (!['tobe-avatars', 'tobe-chat-media', 'tobe-status-media'].includes(bucket)) {
    res.status(404).json({ error: 'Recurso não encontrado.' });
    return;
  }

  const db = getDb();
  let authorized = false;

  if (bucket === 'tobe-avatars') {
    if (scopeId === requesterId || areContacts(requesterId, scopeId)) {
      authorized = true;
    } else {
      const shared = db
        .prepare(
          `SELECT 1 FROM conversation_members cm1
           JOIN conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
           WHERE cm1.user_id = ? AND cm2.user_id = ? LIMIT 1`,
        )
        .get(requesterId, scopeId);
      authorized = Boolean(shared);
    }
  } else if (bucket === 'tobe-chat-media') {
    const member = db
      .prepare(`SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1`)
      .get(scopeId, requesterId);
    authorized = Boolean(member);
  } else if (bucket === 'tobe-status-media') {
    if (scopeId === requesterId) {
      authorized = true;
    } else if (areContacts(requesterId, scopeId)) {
      authorized = true;
    }
  }

  if (!authorized) {
    res.status(403).json({ error: 'Acesso negado ao ficheiro privado.' });
    return;
  }

  const safePath = resolveSafePath(getStorageRoot(), path.join(bucket, scopeId, fileName));
  if (!safePath || !fs.existsSync(safePath)) {
    res.status(404).json({ error: 'Ficheiro não encontrado.' });
    return;
  }

  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(safePath);
});
