import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { areContacts, getDb, getStorageRoot, isBlockedBetween } from '../db.ts';
import { requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import { ALLOWED_MEDIA_RULES, resolveSafePath } from '../security.ts';

export const statusesRouter = Router();

statusesRouter.get('/', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const db = getDb();
  const nowIso = new Date().toISOString();

  const rows = db
    .prepare(
      `SELECT s.*, p.full_name, p.username, p.avatar_url
       FROM statuses s
       JOIN profiles p ON p.id = s.user_id
       WHERE s.expires_at > ?
       ORDER BY s.created_at DESC`,
    )
    .all(nowIso) as Array<Record<string, unknown>>;

  const visible = rows.filter((s) => {
    const ownerId = s.user_id as string;
    if (ownerId === userId) return true;
    if (!areContacts(userId, ownerId) || isBlockedBetween(userId, ownerId)) return false;

    const mode = s.privacy_mode as string;
    const allowed: string[] = JSON.parse((s.allowed_contact_ids as string) || '[]');
    const excluded: string[] = JSON.parse((s.excluded_contact_ids as string) || '[]');

    if (mode === 'all_contacts') return true;
    if (mode === 'selected_contacts') return allowed.includes(userId);
    if (mode === 'exclude_contacts') return !excluded.includes(userId);
    return false;
  });

  res.json(
    visible.map((s) => {
      const views =
        s.user_id === userId
          ? (db
              .prepare(
                `SELECT sv.viewer_id, sv.reaction, sv.viewed_at, p.full_name, p.username
                 FROM status_views sv
                 JOIN profiles p ON p.id = sv.viewer_id
                 WHERE sv.status_id = ?
                 ORDER BY sv.viewed_at DESC`,
              )
              .all(s.id as string) as Array<Record<string, unknown>>)
          : [];

      return {
        id: s.id,
        userId: s.user_id,
        authorName: s.full_name,
        authorUsername: s.username,
        authorAvatar: s.avatar_url,
        mediaType: s.media_type,
        content: s.content,
        mediaUrl: s.media_path,
        backgroundColor: s.background_color,
        privacyMode: s.privacy_mode,
        expiresAt: s.expires_at,
        createdAt: s.created_at,
        viewsCount: views.length,
        views: views.map((v) => ({
          viewerId: v.viewer_id,
          fullName: v.full_name,
          username: v.username,
          reaction: v.reaction,
          viewedAt: v.viewed_at,
        })),
      };
    }),
  );
});

statusesRouter.post('/', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const mediaType =
    typeof req.body?.mediaType === 'string' && ['text', 'image', 'video'].includes(req.body.mediaType)
      ? req.body.mediaType
      : 'text';
  const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 600) : '';
  const backgroundColor =
    typeof req.body?.backgroundColor === 'string' && /^#[0-9A-Fa-f]{6}$/.test(req.body.backgroundColor)
      ? req.body.backgroundColor
      : '#087E8B';
  const privacyMode =
    typeof req.body?.privacyMode === 'string' &&
    ['all_contacts', 'selected_contacts', 'exclude_contacts'].includes(req.body.privacyMode)
      ? req.body.privacyMode
      : 'all_contacts';
  const allowedContactIds = Array.isArray(req.body?.allowedContactIds) ? req.body.allowedContactIds : [];
  const excludedContactIds = Array.isArray(req.body?.excludedContactIds) ? req.body.excludedContactIds : [];

  let mediaPath: string | null = null;
  if (typeof req.body?.mediaDataUrl === 'string' && req.body.mediaDataUrl) {
    const match = (req.body.mediaDataUrl as string).match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/);
    if (!match || !ALLOWED_MEDIA_RULES.status.mimes.has(match[1].toLowerCase())) {
      res.status(400).json({ error: 'Formato de média não suportado para estado.' });
      return;
    }
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0 || buffer.length > ALLOWED_MEDIA_RULES.status.maxBytes) {
      res.status(400).json({ error: 'Tamanho máximo do estado é 15 MB.' });
      return;
    }
    const mime = match[1].toLowerCase();
    const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : mime === 'video/mp4' ? '.mp4' : mime === 'video/webm' ? '.webm' : '.jpg';
    const fileName = `${crypto.randomUUID()}${ext}`;
    const fullPath = resolveSafePath(getStorageRoot(), path.join('tobe-status-media', userId, fileName));
    if (!fullPath) {
      res.status(400).json({ error: 'Caminho inválido.' });
      return;
    }
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, buffer);
    mediaPath = `/api/media/tobe-status-media/${userId}/${fileName}`;
  }

  if (!content && !mediaPath) {
    res.status(400).json({ error: 'Escreva um texto ou anexe uma fotografia/vídeo.' });
    return;
  }

  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  getDb()
    .prepare(
      `INSERT INTO statuses (id, user_id, media_type, content, media_path, background_color, privacy_mode, allowed_contact_ids, excluded_contact_ids, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      userId,
      mediaType,
      content,
      mediaPath,
      backgroundColor,
      privacyMode,
      JSON.stringify(allowedContactIds),
      JSON.stringify(excludedContactIds),
      expiresAt,
    );

  res.status(201).json({ id, expiresAt });
});

statusesRouter.post('/:id/view', requireAuth, (req: AuthedRequest, res) => {
  const statusId = String(req.params.id);
  const viewerId = req.auth!.userId;
  const reaction = typeof req.body?.reaction === 'string' ? req.body.reaction.slice(0, 8) : null;
  const db = getDb();

  const status = db.prepare(`SELECT user_id FROM statuses WHERE id = ?`).get(statusId) as { user_id: string } | undefined;
  if (!status) {
    res.status(404).json({ error: 'Estado não encontrado.' });
    return;
  }
  if (status.user_id !== viewerId && (!areContacts(viewerId, status.user_id) || isBlockedBetween(viewerId, status.user_id))) {
    res.status(403).json({ error: 'Sem autorização para visualizar este estado.' });
    return;
  }

  db.prepare(
    `INSERT INTO status_views (id, status_id, viewer_id, reaction)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(status_id, viewer_id) DO UPDATE SET reaction = COALESCE(excluded.reaction, status_views.reaction), viewed_at = datetime('now')`,
  ).run(crypto.randomUUID(), statusId, viewerId, reaction);

  res.json({ ok: true });
});

statusesRouter.delete('/:id', requireAuth, (req: AuthedRequest, res) => {
  const result = getDb()
    .prepare(`DELETE FROM statuses WHERE id = ? AND user_id = ?`)
    .run(req.params.id, req.auth!.userId);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Estado não encontrado.' });
    return;
  }
  res.json({ ok: true });
});
