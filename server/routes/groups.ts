import crypto from 'node:crypto';
import { Router } from 'express';
import { areContacts, getDb, runTransaction } from '../db.ts';
import { requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import { sendToUser } from '../realtime.ts';
import { generateSecureToken, sha256 } from '../security.ts';

export const groupsRouter = Router();

groupsRouter.get('/', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const rows = getDb()
    .prepare(
      `SELECT g.id, g.conversation_id, g.name, g.description, g.avatar_url, g.category, g.require_admin_approval, g.created_at,
              gm.role as my_role, gm.status as my_status, gm.is_muted,
              (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = g.id AND gm2.status = 'active') as member_count
       FROM groups g
       JOIN group_members gm ON gm.group_id = g.id
       WHERE gm.user_id = ? AND gm.status IN ('active', 'pending_approval')
       ORDER BY g.updated_at DESC`,
    )
    .all(userId) as Array<Record<string, unknown>>;

  res.json(
    rows.map((g) => ({
      id: g.id,
      conversationId: g.conversation_id,
      name: g.name,
      description: g.description,
      avatarUrl: g.avatar_url,
      category: g.category,
      requireAdminApproval: g.require_admin_approval === 1,
      myRole: g.my_role,
      myStatus: g.my_status,
      isMuted: g.is_muted === 1,
      memberCount: g.member_count,
      createdAt: g.created_at,
    })),
  );
});

groupsRouter.post('/', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 300) : '';
  const category =
    typeof req.body?.category === 'string' &&
    ['family', 'friends', 'school_class', 'teachers', 'guardians', 'general'].includes(req.body.category)
      ? req.body.category
      : 'friends';
  const requireAdminApproval = req.body?.requireAdminApproval !== false;
  const memberIds = Array.isArray(req.body?.memberIds) ? (req.body.memberIds as string[]) : [];

  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'O nome do grupo deve ter entre 2 e 80 caracteres.' });
    return;
  }

  // Only allow adding authorized contacts directly on creation
  const validMembers = memberIds.filter((id) => typeof id === 'string' && id !== userId && areContacts(userId, id));

  const convId = crypto.randomUUID();
  const groupId = crypto.randomUUID();

  runTransaction((tx) => {
    tx.prepare(`INSERT INTO conversations (id, kind, last_message_at) VALUES (?, 'group', datetime('now'))`).run(convId);
    tx.prepare(
      `INSERT INTO groups (id, conversation_id, creator_id, name, description, category, require_admin_approval)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(groupId, convId, userId, name, description, category, requireAdminApproval ? 1 : 0);

    tx.prepare(`INSERT INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, 'owner')`).run(
      crypto.randomUUID(),
      convId,
      userId,
    );
    tx.prepare(
      `INSERT INTO group_members (id, group_id, user_id, role, status) VALUES (?, ?, ?, 'owner', 'active')`,
    ).run(crypto.randomUUID(), groupId, userId);

    for (const memberId of validMembers) {
      tx.prepare(`INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, 'member')`).run(
        crypto.randomUUID(),
        convId,
        memberId,
      );
      tx.prepare(
        `INSERT OR IGNORE INTO group_members (id, group_id, user_id, role, status) VALUES (?, ?, ?, 'member', 'active')`,
      ).run(crypto.randomUUID(), groupId, memberId);

      tx.prepare(
        `INSERT INTO notifications (id, user_id, kind, title, body, reference_id)
         VALUES (?, ?, 'group_join', ?, ?, ?)`,
      ).run(crypto.randomUUID(), memberId, `Adicionado ao grupo ${name}`, `Foi adicionado ao grupo privado ${name}.`, convId);
    }

    tx.prepare(
      `INSERT INTO messages (id, conversation_id, sender_id, message_type, body)
       VALUES (?, ?, ?, 'system', ?)`,
    ).run(crypto.randomUUID(), convId, userId, `Grupo "${name}" criado.`);
  });

  for (const memberId of validMembers) {
    sendToUser(memberId, 'group:updated', { groupId, conversationId: convId });
  }

  res.status(201).json({ id: groupId, conversationId: convId, name, category });
});

groupsRouter.get('/:id/members', requireAuth, (req: AuthedRequest, res) => {
  const groupId = String(req.params.id);
  const userId = req.auth!.userId;
  const db = getDb();

  const myRow = db
    .prepare(`SELECT role, status FROM group_members WHERE group_id = ? AND user_id = ?`)
    .get(groupId, userId) as { role: string; status: string } | undefined;

  if (!myRow || myRow.status !== 'active') {
    res.status(403).json({ error: 'Apenas membros ativos podem ver a lista do grupo.' });
    return;
  }

  const members = db
    .prepare(
      `SELECT gm.user_id, gm.role, gm.status, gm.joined_at, p.full_name, p.username, p.avatar_url
       FROM group_members gm
       JOIN profiles p ON p.id = gm.user_id
       WHERE gm.group_id = ? AND gm.status IN ('active', 'pending_approval')
       ORDER BY gm.joined_at ASC`,
    )
    .all(groupId) as Array<Record<string, unknown>>;

  res.json(
    members.map((m) => ({
      userId: m.user_id,
      role: m.role,
      status: m.status,
      joinedAt: m.joined_at,
      fullName: m.full_name,
      username: m.username,
      avatarUrl: m.avatar_url,
    })),
  );
});

groupsRouter.post('/:id/invites', requireAuth, (req: AuthedRequest, res) => {
  const groupId = String(req.params.id);
  const userId = req.auth!.userId;
  const db = getDb();

  const member = db
    .prepare(`SELECT role, status FROM group_members WHERE group_id = ? AND user_id = ?`)
    .get(groupId, userId) as { role: string; status: string } | undefined;

  if (!member || member.status !== 'active' || !['owner', 'admin'].includes(member.role)) {
    res.status(403).json({ error: 'Apenas administradores podem gerar convites de grupo.' });
    return;
  }

  const group = db.prepare(`SELECT require_admin_approval FROM groups WHERE id = ?`).get(groupId) as
    | { require_admin_approval: number }
    | undefined;

  const rawToken = generateSecureToken(24);
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();

  db.prepare(
    `INSERT INTO group_invitations (id, group_id, creator_id, token_hash, requires_approval, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(crypto.randomUUID(), groupId, userId, sha256(rawToken), group?.require_admin_approval ?? 1, expiresAt);

  res.status(201).json({ token: rawToken, expiresAt });
});

groupsRouter.post('/join', requireAuth, (req: AuthedRequest, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const userId = req.auth!.userId;
  if (!token) {
    res.status(400).json({ error: 'Token de convite de grupo em falta.' });
    return;
  }

  const db = getDb();
  const inv = db
    .prepare(
      `SELECT gi.*, g.conversation_id, g.name, g.require_admin_approval
       FROM group_invitations gi
       JOIN groups g ON g.id = gi.group_id
       WHERE gi.token_hash = ?`,
    )
    .get(sha256(token)) as
    | {
        group_id: string;
        conversation_id: string;
        name: string;
        requires_approval: number;
        expires_at: string;
        revoked_at: string | null;
      }
    | undefined;

  if (!inv || inv.revoked_at || new Date(inv.expires_at).getTime() <= Date.now()) {
    res.status(410).json({ error: 'Convite de grupo inválido ou expirado.' });
    return;
  }

  const status = inv.requires_approval === 1 ? 'pending_approval' : 'active';
  runTransaction((tx) => {
    tx.prepare(
      `INSERT INTO group_members (id, group_id, user_id, role, status)
       VALUES (?, ?, ?, 'member', ?)
       ON CONFLICT(group_id, user_id) DO UPDATE SET status = excluded.status`,
    ).run(crypto.randomUUID(), inv.group_id, userId, status);

    if (status === 'active') {
      tx.prepare(
        `INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, 'member')`,
      ).run(crypto.randomUUID(), inv.conversation_id, userId);
    }
  });

  res.json({ groupId: inv.group_id, name: inv.name, status });
});

groupsRouter.post('/:id/members/:targetUserId/approve', requireAuth, (req: AuthedRequest, res) => {
  const groupId = String(req.params.id);
  const targetUserId = String(req.params.targetUserId);
  const approve = req.body?.approve !== false;
  const db = getDb();

  const admin = db
    .prepare(`SELECT role, status FROM group_members WHERE group_id = ? AND user_id = ?`)
    .get(groupId, req.auth!.userId) as { role: string; status: string } | undefined;

  if (!admin || admin.status !== 'active' || !['owner', 'admin'].includes(admin.role)) {
    res.status(403).json({ error: 'Apenas administradores do grupo podem aprovar membros.' });
    return;
  }

  const group = db.prepare(`SELECT conversation_id FROM groups WHERE id = ?`).get(groupId) as
    | { conversation_id: string }
    | undefined;
  if (!group) {
    res.status(404).json({ error: 'Grupo não encontrado.' });
    return;
  }

  runTransaction((tx) => {
    if (approve) {
      tx.prepare(`UPDATE group_members SET status = 'active' WHERE group_id = ? AND user_id = ?`).run(
        groupId,
        targetUserId,
      );
      tx.prepare(
        `INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, 'member')`,
      ).run(crypto.randomUUID(), group.conversation_id, targetUserId);
    } else {
      tx.prepare(`UPDATE group_members SET status = 'removed' WHERE group_id = ? AND user_id = ?`).run(
        groupId,
        targetUserId,
      );
    }
  });

  res.json({ ok: true });
});

groupsRouter.post('/:id/leave', requireAuth, (req: AuthedRequest, res) => {
  const groupId = String(req.params.id);
  const userId = req.auth!.userId;
  const db = getDb();
  const group = db.prepare(`SELECT conversation_id FROM groups WHERE id = ?`).get(groupId) as
    | { conversation_id: string }
    | undefined;
  if (!group) {
    res.status(404).json({ error: 'Grupo não encontrado.' });
    return;
  }

  runTransaction((tx) => {
    tx.prepare(`DELETE FROM group_members WHERE group_id = ? AND user_id = ?`).run(groupId, userId);
    tx.prepare(`DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?`).run(
      group.conversation_id,
      userId,
    );
  });
  res.json({ ok: true });
});

groupsRouter.delete('/:id/members/:targetUserId', requireAuth, (req: AuthedRequest, res) => {
  const groupId = String(req.params.id);
  const targetUserId = String(req.params.targetUserId);
  const db = getDb();
  const admin = db
    .prepare(`SELECT role, status FROM group_members WHERE group_id = ? AND user_id = ?`)
    .get(groupId, req.auth!.userId) as { role: string; status: string } | undefined;

  if (!admin || admin.status !== 'active' || !['owner', 'admin'].includes(admin.role)) {
    res.status(403).json({ error: 'Apenas administradores podem remover participantes.' });
    return;
  }

  const group = db.prepare(`SELECT conversation_id FROM groups WHERE id = ?`).get(groupId) as
    | { conversation_id: string }
    | undefined;
  if (!group) {
    res.status(404).json({ error: 'Grupo não encontrado.' });
    return;
  }

  runTransaction((tx) => {
    tx.prepare(`DELETE FROM group_members WHERE group_id = ? AND user_id = ? AND role <> 'owner'`).run(
      groupId,
      targetUserId,
    );
    tx.prepare(`DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND role <> 'owner'`).run(
      group.conversation_id,
      targetUserId,
    );
  });
  res.json({ ok: true });
});
