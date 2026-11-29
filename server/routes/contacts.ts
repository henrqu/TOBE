import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb, runTransaction } from '../db.ts';
import { requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import { isUserOnline, sendToUser } from '../realtime.ts';

export const contactsRouter = Router();

// Strictly authorized contacts only — NO public user search or public directory!
contactsRouter.get('/', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const rows = getDb()
    .prepare(
      `SELECT c.contact_user_id, c.nickname, c.is_favorite, c.created_at,
              p.username, p.full_name, p.avatar_url, p.bio, p.status_text, p.identity_public_key, p.last_seen_at,
              s.show_last_seen, s.show_online_status
       FROM contacts c
       JOIN profiles p ON p.id = c.contact_user_id
       LEFT JOIN user_settings s ON s.user_id = p.id
       WHERE c.user_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM blocked_users b
           WHERE (b.blocker_id = ? AND b.blocked_id = c.contact_user_id)
              OR (b.blocker_id = c.contact_user_id AND b.blocked_id = ?)
         )
       ORDER BY p.full_name ASC`,
    )
    .all(userId, userId, userId) as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => {
      const canShowOnline = r.show_online_status !== 0;
      const canShowLastSeen = r.show_last_seen !== 0;
      return {
        id: r.contact_user_id as string,
        username: r.username as string,
        fullName: r.full_name as string,
        nickname: r.nickname as string | null,
        avatarUrl: r.avatar_url as string | null,
        bio: r.bio as string,
        statusText: r.status_text as string,
        identityPublicKey: r.identity_public_key as string | null,
        isFavorite: r.is_favorite === 1,
        online: canShowOnline ? isUserOnline(r.contact_user_id as string) : false,
        lastSeenAt: canShowLastSeen ? (r.last_seen_at as string) : null,
        connectedAt: r.created_at as string,
      };
    }),
  );
});

contactsRouter.get('/blocked', requireAuth, (req: AuthedRequest, res) => {
  const rows = getDb()
    .prepare(
      `SELECT b.blocked_id, b.reason, b.created_at, p.full_name, p.username, p.avatar_url
       FROM blocked_users b
       JOIN profiles p ON p.id = b.blocked_id
       WHERE b.blocker_id = ?
       ORDER BY b.created_at DESC`,
    )
    .all(req.auth!.userId) as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => ({
      userId: r.blocked_id,
      fullName: r.full_name,
      username: r.username,
      avatarUrl: r.avatar_url,
      reason: r.reason,
      blockedAt: r.created_at,
    })),
  );
});

contactsRouter.post('/block', requireAuth, (req: AuthedRequest, res) => {
  const blockerId = req.auth!.userId;
  const targetUserId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';

  if (!targetUserId || targetUserId === blockerId) {
    res.status(400).json({ error: 'Utilizador alvo inválido.' });
    return;
  }

  runTransaction((tx) => {
    tx.prepare(`INSERT OR IGNORE INTO blocked_users (id, blocker_id, blocked_id, reason) VALUES (?, ?, ?, ?)`).run(
      crypto.randomUUID(),
      blockerId,
      targetUserId,
      reason,
    );

    tx.prepare(
      `DELETE FROM contacts WHERE (user_id = ? AND contact_user_id = ?) OR (user_id = ? AND contact_user_id = ?)`,
    ).run(blockerId, targetUserId, targetUserId, blockerId);

    tx.prepare(
      `UPDATE contact_requests
       SET state = 'blocked', updated_at = datetime('now')
       WHERE ((initiator_id = ? AND recipient_id = ?) OR (initiator_id = ? AND recipient_id = ?))
         AND state IN ('pending_recipient', 'pending_initiator', 'accepted')`,
    ).run(blockerId, targetUserId, targetUserId, blockerId);
  });

  sendToUser(targetUserId, 'contact:blocked', { byUserId: blockerId });
  res.json({ ok: true });
});

contactsRouter.delete('/block/:userId', requireAuth, (req: AuthedRequest, res) => {
  const result = getDb()
    .prepare(`DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?`)
    .run(req.auth!.userId, req.params.userId);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Bloqueio não encontrado.' });
    return;
  }
  res.json({ ok: true });
});

contactsRouter.delete('/:contactUserId', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const contactUserId = String(req.params.contactUserId);

  runTransaction((tx) => {
    tx.prepare(
      `DELETE FROM contacts WHERE (user_id = ? AND contact_user_id = ?) OR (user_id = ? AND contact_user_id = ?)`,
    ).run(userId, contactUserId, contactUserId, userId);

    tx.prepare(
      `UPDATE contact_requests
       SET state = 'revoked', updated_at = datetime('now')
       WHERE ((initiator_id = ? AND recipient_id = ?) OR (initiator_id = ? AND recipient_id = ?))
         AND state = 'accepted'`,
    ).run(userId, contactUserId, contactUserId, userId);
  });

  res.json({ ok: true });
});
