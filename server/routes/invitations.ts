import crypto from 'node:crypto';
import { Router } from 'express';
import { areContacts, getDb, isBlockedBetween, runTransaction } from '../db.ts';
import { requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import { sendToUser } from '../realtime.ts';
import { checkRateLimit, generateSecureToken, sha256 } from '../security.ts';

export const invitationsRouter = Router();

invitationsRouter.post('/', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  if (!checkRateLimit(`invite-create:${userId}`, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Limite de criação de convites atingido. Aguarde alguns minutos.' });
    return;
  }

  const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 60) : '';
  const expiresInHoursRaw = Number(req.body?.expiresInHours ?? 48);
  const expiresInHours = Number.isFinite(expiresInHoursRaw) ? Math.min(Math.max(expiresInHoursRaw, 1), 168) : 48;
  const maxUsesRaw = Number(req.body?.maxUses ?? 1);
  const maxUses = Number.isFinite(maxUsesRaw) ? Math.min(Math.max(Math.floor(maxUsesRaw), 1), 5) : 1;

  const rawToken = generateSecureToken(24);
  const tokenHash = sha256(rawToken);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000).toISOString();

  getDb()
    .prepare(
      `INSERT INTO invitations (id, creator_id, token_hash, label, max_uses, uses_count, expires_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    )
    .run(id, userId, tokenHash, label, maxUses, expiresAt);

  res.status(201).json({
    id,
    token: rawToken,
    label,
    maxUses,
    usesCount: 0,
    expiresAt,
  });
});

invitationsRouter.get('/', requireAuth, (req: AuthedRequest, res) => {
  const rows = getDb()
    .prepare(
      `SELECT id, label, max_uses, uses_count, expires_at, revoked_at, created_at
       FROM invitations
       WHERE creator_id = ?
       ORDER BY created_at DESC
       LIMIT 50`,
    )
    .all(req.auth!.userId) as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => ({
      id: r.id,
      label: r.label,
      maxUses: r.max_uses,
      usesCount: r.uses_count,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
      createdAt: r.created_at,
    })),
  );
});

invitationsRouter.delete('/:id', requireAuth, (req: AuthedRequest, res) => {
  const result = getDb()
    .prepare(`UPDATE invitations SET revoked_at = datetime('now') WHERE id = ? AND creator_id = ? AND revoked_at IS NULL`)
    .run(req.params.id, req.auth!.userId);

  if (result.changes === 0) {
    res.status(404).json({ error: 'Convite não encontrado ou já cancelado.' });
    return;
  }
  res.json({ ok: true });
});

invitationsRouter.get('/preview/:token', requireAuth, (req: AuthedRequest, res) => {
  const rawToken = String(req.params.token || '').trim();
  if (!rawToken) {
    res.status(400).json({ error: 'Token inválido.' });
    return;
  }

  const db = getDb();
  const invite = db
    .prepare(
      `SELECT i.id, i.creator_id, i.label, i.max_uses, i.uses_count, i.expires_at, i.revoked_at,
              p.full_name, p.username, p.avatar_url
       FROM invitations i
       JOIN profiles p ON p.id = i.creator_id
       WHERE i.token_hash = ?`,
    )
    .get(sha256(rawToken)) as
    | {
        id: string;
        creator_id: string;
        label: string;
        max_uses: number;
        uses_count: number;
        expires_at: string;
        revoked_at: string | null;
        full_name: string;
        username: string;
        avatar_url: string | null;
      }
    | undefined;

  if (!invite) {
    res.status(404).json({ error: 'Convite não encontrado.' });
    return;
  }
  if (invite.revoked_at) {
    res.status(410).json({ error: 'Este convite foi cancelado.' });
    return;
  }
  if (new Date(invite.expires_at).getTime() <= Date.now()) {
    res.status(410).json({ error: 'Este convite expirou.' });
    return;
  }
  if (invite.uses_count >= invite.max_uses) {
    res.status(410).json({ error: 'Este convite já atingiu o limite de utilizações.' });
    return;
  }
  if (invite.creator_id === req.auth!.userId) {
    res.status(400).json({ error: 'Não pode aceitar o seu próprio convite.' });
    return;
  }
  if (isBlockedBetween(invite.creator_id, req.auth!.userId)) {
    res.status(403).json({ error: 'Ligação bloqueada entre os utilizadores.' });
    return;
  }
  if (areContacts(invite.creator_id, req.auth!.userId)) {
    res.status(409).json({ error: 'Já está ligado a este contacto.' });
    return;
  }

  res.json({
    invitationId: invite.id,
    label: invite.label,
    expiresAt: invite.expires_at,
    inviter: {
      fullName: invite.full_name,
      username: invite.username,
      avatarUrl: invite.avatar_url,
    },
  });
});

invitationsRouter.post('/accept', requireAuth, (req: AuthedRequest, res) => {
  const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const decision = req.body?.decision === 'reject' ? 'reject' : 'accept';
  const recipientId = req.auth!.userId;

  if (!rawToken) {
    res.status(400).json({ error: 'Token de convite obrigatório.' });
    return;
  }

  try {
    const result = runTransaction((tx) => {
      const invite = tx
        .prepare(`SELECT * FROM invitations WHERE token_hash = ?`)
        .get(sha256(rawToken)) as
        | {
            id: string;
            creator_id: string;
            max_uses: number;
            uses_count: number;
            expires_at: string;
            revoked_at: string | null;
          }
        | undefined;

      if (!invite) throw { status: 404, message: 'Convite não encontrado.' };
      if (invite.revoked_at) throw { status: 410, message: 'Convite cancelado.' };
      if (new Date(invite.expires_at).getTime() <= Date.now()) throw { status: 410, message: 'Convite expirado.' };
      if (invite.uses_count >= invite.max_uses) throw { status: 410, message: 'Convite já utilizado.' };
      if (invite.creator_id === recipientId) throw { status: 400, message: 'Não é possível autoaprovar o próprio convite.' };
      if (isBlockedBetween(invite.creator_id, recipientId)) {
        throw { status: 403, message: 'Não é possível restabelecer ligação porque existe um bloqueio ativo.' };
      }
      if (areContacts(invite.creator_id, recipientId)) {
        throw { status: 409, message: 'Já são contactos.' };
      }

      const existingActive = tx
        .prepare(
          `SELECT id, state FROM contact_requests
           WHERE ((initiator_id = ? AND recipient_id = ?) OR (initiator_id = ? AND recipient_id = ?))
             AND state IN ('pending_recipient', 'pending_initiator', 'accepted')
           LIMIT 1`,
        )
        .get(invite.creator_id, recipientId, recipientId, invite.creator_id) as { id: string; state: string } | undefined;

      if (existingActive) {
        throw { status: 409, message: 'Já existe um pedido de ligação ativo entre ambos.' };
      }

      const requestId = crypto.randomUUID();
      const nextState = decision === 'reject' ? 'rejected' : 'pending_initiator';

      tx.prepare(
        `INSERT INTO contact_requests (id, invitation_id, initiator_id, recipient_id, state, recipient_responded_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'))`,
      ).run(requestId, invite.id, invite.creator_id, recipientId, nextState);

      tx.prepare(`UPDATE invitations SET uses_count = uses_count + 1 WHERE id = ?`).run(invite.id);

      if (nextState === 'pending_initiator') {
        const recipientProfile = tx
          .prepare(`SELECT full_name, username FROM profiles WHERE id = ?`)
          .get(recipientId) as { full_name: string; username: string };

        tx.prepare(
          `INSERT INTO notifications (id, user_id, kind, title, body, reference_id)
           VALUES (?, ?, 'contact_request', 'Confirmação de ligação pendente', ?, ?)`,
        ).run(
          crypto.randomUUID(),
          invite.creator_id,
          `${recipientProfile.full_name} (@${recipientProfile.username}) aceitou o seu convite e aguarda a sua aprovação final.`,
          requestId,
        );
      }

      return { requestId, state: nextState, initiatorId: invite.creator_id };
    });

    if (result.state === 'pending_initiator') {
      sendToUser(result.initiatorId, 'invite:updated', { requestId: result.requestId, state: result.state });
      sendToUser(result.initiatorId, 'notification:new', { kind: 'contact_request', referenceId: result.requestId });
    }

    res.json(result);
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    res.status(e.status || 500).json({ error: e.message || 'Erro ao processar convite.' });
  }
});

invitationsRouter.get('/requests', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const rows = getDb()
    .prepare(
      `SELECT cr.id, cr.initiator_id, cr.recipient_id, cr.state, cr.created_at, cr.updated_at,
              pi.full_name as initiator_name, pi.username as initiator_username, pi.avatar_url as initiator_avatar,
              pr.full_name as recipient_name, pr.username as recipient_username, pr.avatar_url as recipient_avatar
       FROM contact_requests cr
       JOIN profiles pi ON pi.id = cr.initiator_id
       JOIN profiles pr ON pr.id = cr.recipient_id
       WHERE cr.initiator_id = ? OR cr.recipient_id = ?
       ORDER BY cr.updated_at DESC`,
    )
    .all(userId, userId) as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => ({
      id: r.id,
      initiatorId: r.initiator_id,
      recipientId: r.recipient_id,
      state: r.state,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      direction: r.initiator_id === userId ? 'outgoing' : 'incoming',
      peer:
        r.initiator_id === userId
          ? {
              id: r.recipient_id,
              fullName: r.recipient_name,
              username: r.recipient_username,
              avatarUrl: r.recipient_avatar,
            }
          : {
              id: r.initiator_id,
              fullName: r.initiator_name,
              username: r.initiator_username,
              avatarUrl: r.initiator_avatar,
            },
    })),
  );
});

invitationsRouter.post('/requests/:id/respond', requireAuth, (req: AuthedRequest, res) => {
  const requestId = String(req.params.id);
  const approve = Boolean(req.body?.approve);
  const userId = req.auth!.userId;

  try {
    const outcome = runTransaction((tx) => {
      const cr = tx.prepare(`SELECT * FROM contact_requests WHERE id = ?`).get(requestId) as
        | { id: string; initiator_id: string; recipient_id: string; state: string }
        | undefined;

      if (!cr) throw { status: 404, message: 'Pedido de ligação não encontrado.' };
      if (cr.initiator_id !== userId) {
        throw { status: 403, message: 'Apenas quem enviou o convite pode dar a aprovação final.' };
      }
      if (cr.state !== 'pending_initiator') {
        throw { status: 400, message: 'Este pedido já não aguarda aprovação.' };
      }
      if (isBlockedBetween(cr.initiator_id, cr.recipient_id)) {
        throw { status: 403, message: 'Utilizador bloqueado.' };
      }

      if (!approve) {
        tx.prepare(
          `UPDATE contact_requests SET state = 'rejected', initiator_responded_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`,
        ).run(cr.id);
        return { state: 'rejected', recipientId: cr.recipient_id, conversationId: null };
      }

      tx.prepare(
        `UPDATE contact_requests SET state = 'accepted', initiator_responded_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`,
      ).run(cr.id);

      tx.prepare(`INSERT OR IGNORE INTO contacts (id, user_id, contact_user_id) VALUES (?, ?, ?)`).run(
        crypto.randomUUID(),
        cr.initiator_id,
        cr.recipient_id,
      );
      tx.prepare(`INSERT OR IGNORE INTO contacts (id, user_id, contact_user_id) VALUES (?, ?, ?)`).run(
        crypto.randomUUID(),
        cr.recipient_id,
        cr.initiator_id,
      );

      const pairKey = [cr.initiator_id, cr.recipient_id].sort().join(':');
      let conv = tx.prepare(`SELECT id FROM conversations WHERE direct_pair_key = ?`).get(pairKey) as
        | { id: string }
        | undefined;
      let conversationId = conv?.id;
      if (!conversationId) {
        conversationId = crypto.randomUUID();
        tx.prepare(`INSERT INTO conversations (id, kind, direct_pair_key) VALUES (?, 'direct', ?)`).run(
          conversationId,
          pairKey,
        );
      }

      tx.prepare(
        `INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, 'member')`,
      ).run(crypto.randomUUID(), conversationId, cr.initiator_id);
      tx.prepare(
        `INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, 'member')`,
      ).run(crypto.randomUUID(), conversationId, cr.recipient_id);

      const initiatorProfile = tx
        .prepare(`SELECT full_name FROM profiles WHERE id = ?`)
        .get(cr.initiator_id) as { full_name: string };

      tx.prepare(
        `INSERT INTO notifications (id, user_id, kind, title, body, reference_id)
         VALUES (?, ?, 'invite_accepted', 'Ligação estabelecida', ?, ?)`,
      ).run(
        crypto.randomUUID(),
        cr.recipient_id,
        `${initiatorProfile.full_name} confirmou a sua ligação. Já podem conversar em privado.`,
        conversationId,
      );

      return { state: 'accepted', recipientId: cr.recipient_id, conversationId };
    });

    sendToUser(outcome.recipientId, 'invite:updated', outcome);
    if (outcome.state === 'accepted') {
      sendToUser(outcome.recipientId, 'notification:new', {
        kind: 'invite_accepted',
        referenceId: outcome.conversationId,
      });
    }

    res.json(outcome);
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    res.status(e.status || 500).json({ error: e.message || 'Erro ao responder ao pedido.' });
  }
});
