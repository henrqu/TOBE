import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { getDb, getStorageRoot, isBlockedBetween, isConversationMember, runTransaction } from '../db.ts';
import { requireAuth, type AuthedRequest } from '../middleware/auth.ts';
import { broadcastToConversation, isUserOnline, sendToUser } from '../realtime.ts';
import { ALLOWED_MEDIA_RULES, resolveSafePath } from '../security.ts';

export const conversationsRouter = Router();

function formatMessageRows(rows: Array<Record<string, unknown>>) {
  const db = getDb();
  return rows.map((m) => {
    const attachments = db
      .prepare(`SELECT id, storage_path, file_name, mime_type, file_size_bytes, duration_ms FROM message_attachments WHERE message_id = ?`)
      .all(m.id as string) as Array<Record<string, unknown>>;

    const reactions = db
      .prepare(`SELECT emoji, user_id FROM message_reactions WHERE message_id = ?`)
      .all(m.id as string) as Array<{ emoji: string; user_id: string }>;

    const receipts = db
      .prepare(`SELECT user_id, status, read_at FROM message_receipts WHERE message_id = ?`)
      .all(m.id as string) as Array<{ user_id: string; status: string; read_at: string | null }>;

    return {
      id: m.id as string,
      conversationId: m.conversation_id as string,
      senderId: m.sender_id as string,
      senderName: m.sender_name as string,
      senderUsername: m.sender_username as string,
      senderAvatar: m.sender_avatar as string | null,
      messageType: m.message_type as string,
      body: m.deleted_at ? '' : (m.body as string),
      encryptedPayload: m.deleted_at ? null : (m.encrypted_payload as string | null),
      replyToMessageId: m.reply_to_message_id as string | null,
      forwardedFromMessageId: m.forwarded_from_message_id as string | null,
      isPinned: m.is_pinned === 1,
      editedAt: m.edited_at as string | null,
      deletedAt: m.deleted_at as string | null,
      createdAt: m.created_at as string,
      attachments: m.deleted_at
        ? []
        : attachments.map((a) => ({
            id: a.id as string,
            url: a.storage_path as string,
            fileName: a.file_name as string,
            mimeType: a.mime_type as string,
            fileSizeBytes: a.file_size_bytes as number,
            durationMs: a.duration_ms as number | null,
          })),
      reactions,
      receipts,
    };
  });
}

conversationsRouter.get('/', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const db = getDb();

  const convs = db
    .prepare(
      `SELECT c.id, c.kind, c.last_message_at, c.created_at, cm.is_muted, cm.last_read_at,
              g.id as group_id, g.name as group_name, g.description as group_description, g.avatar_url as group_avatar, g.category as group_category
       FROM conversations c
       JOIN conversation_members cm ON cm.conversation_id = c.id
       LEFT JOIN groups g ON g.conversation_id = c.id
       WHERE cm.user_id = ?
       ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`,
    )
    .all(userId) as Array<Record<string, unknown>>;

  const enriched = convs.map((c) => {
    const convId = c.id as string;
    let peer: Record<string, unknown> | null = null;
    let isBlocked = false;

    if (c.kind === 'direct') {
      const other = db
        .prepare(
          `SELECT p.id, p.username, p.full_name, p.avatar_url, p.status_text, p.identity_public_key, p.last_seen_at,
                  s.show_last_seen, s.show_online_status
           FROM conversation_members cm
           JOIN profiles p ON p.id = cm.user_id
           LEFT JOIN user_settings s ON s.user_id = p.id
           WHERE cm.conversation_id = ? AND cm.user_id <> ?
           LIMIT 1`,
        )
        .get(convId, userId) as Record<string, unknown> | undefined;

      if (other) {
        const peerId = other.id as string;
        isBlocked = isBlockedBetween(userId, peerId);
        peer = {
          id: peerId,
          username: other.username,
          fullName: other.full_name,
          avatarUrl: other.avatar_url,
          statusText: other.status_text,
          identityPublicKey: other.identity_public_key,
          online: other.show_online_status !== 0 && !isBlocked ? isUserOnline(peerId) : false,
          lastSeenAt: other.show_last_seen !== 0 && !isBlocked ? other.last_seen_at : null,
        };
      }
    }

    const lastMsg = db
      .prepare(
        `SELECT id, sender_id, message_type, body, encrypted_payload, deleted_at, created_at
         FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(convId) as Record<string, unknown> | undefined;

    const lastReadAt = (c.last_read_at as string | null) ?? null;
    const unreadRow = db
      .prepare(
        `SELECT COUNT(*) as cnt FROM messages
         WHERE conversation_id = ?
           AND sender_id <> ?
           AND deleted_at IS NULL
           AND (? IS NULL OR created_at > ?)`,
      )
      .get(convId, userId, lastReadAt, lastReadAt) as { cnt: number };

    const memberCountRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM conversation_members WHERE conversation_id = ?`)
      .get(convId) as { cnt: number };

    return {
      id: convId,
      kind: c.kind as 'direct' | 'group',
      isMuted: c.is_muted === 1,
      isBlocked,
      lastMessageAt: c.last_message_at as string | null,
      unreadCount: unreadRow?.cnt || 0,
      memberCount: memberCountRow?.cnt || 0,
      peer,
      group: c.group_id
        ? {
            id: c.group_id,
            name: c.group_name,
            description: c.group_description,
            avatarUrl: c.group_avatar,
            category: c.group_category,
          }
        : null,
      lastMessage: lastMsg
        ? {
            id: lastMsg.id,
            senderId: lastMsg.sender_id,
            messageType: lastMsg.message_type,
            body: lastMsg.deleted_at ? 'Mensagem eliminada' : lastMsg.encrypted_payload ? 'Mensagem cifrada' : lastMsg.body,
            createdAt: lastMsg.created_at,
          }
        : null,
    };
  });

  res.json(enriched);
});

conversationsRouter.get('/:id/messages', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const userId = req.auth!.userId;
  if (!isConversationMember(convId, userId)) {
    res.status(403).json({ error: 'Sem permissão para consultar esta conversa.' });
    return;
  }

  const limitRaw = Number(req.query.limit ?? 40);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 80) : 40;
  const before = typeof req.query.before === 'string' ? req.query.before : null;

  const db = getDb();
  const rows = before
    ? (db
        .prepare(
          `SELECT m.*, p.full_name as sender_name, p.username as sender_username, p.avatar_url as sender_avatar
           FROM messages m
           JOIN profiles p ON p.id = m.sender_id
           WHERE m.conversation_id = ? AND m.created_at < ?
           ORDER BY m.created_at DESC
           LIMIT ?`,
        )
        .all(convId, before, limit) as Array<Record<string, unknown>>)
    : (db
        .prepare(
          `SELECT m.*, p.full_name as sender_name, p.username as sender_username, p.avatar_url as sender_avatar
           FROM messages m
           JOIN profiles p ON p.id = m.sender_id
           WHERE m.conversation_id = ?
           ORDER BY m.created_at DESC
           LIMIT ?`,
        )
        .all(convId, limit) as Array<Record<string, unknown>>);

  res.json({
    messages: formatMessageRows(rows.reverse()),
    hasMore: rows.length === limit,
  });
});

conversationsRouter.get('/:id/messages/search', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const userId = req.auth!.userId;
  if (!isConversationMember(convId, userId)) {
    res.status(403).json({ error: 'Sem permissão.' });
    return;
  }
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!q) {
    res.json([]);
    return;
  }

  const rows = getDb()
    .prepare(
      `SELECT m.*, p.full_name as sender_name, p.username as sender_username, p.avatar_url as sender_avatar
       FROM messages m
       JOIN profiles p ON p.id = m.sender_id
       WHERE m.conversation_id = ? AND m.deleted_at IS NULL AND m.body LIKE ?
       ORDER BY m.created_at DESC
       LIMIT 30`,
    )
    .all(convId, `%${q}%`) as Array<Record<string, unknown>>;

  res.json(formatMessageRows(rows));
});

conversationsRouter.post('/:id/messages', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const userId = req.auth!.userId;
  if (!isConversationMember(convId, userId)) {
    res.status(403).json({ error: 'Sem permissão para enviar mensagens nesta conversa.' });
    return;
  }

  const db = getDb();
  const conv = db.prepare(`SELECT kind FROM conversations WHERE id = ?`).get(convId) as { kind: string } | undefined;
  if (!conv) {
    res.status(404).json({ error: 'Conversa não encontrada.' });
    return;
  }

  if (conv.kind === 'direct') {
    const peer = db
      .prepare(`SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ? LIMIT 1`)
      .get(convId, userId) as { user_id: string } | undefined;
    if (peer && isBlockedBetween(userId, peer.user_id)) {
      res.status(403).json({ error: 'Não é possível enviar mensagens devido a um bloqueio ativo.' });
      return;
    }
  }

  const body = typeof req.body?.body === 'string' ? req.body.body.trim().slice(0, 8000) : '';
  const encryptedPayload = typeof req.body?.encryptedPayload === 'string' ? req.body.encryptedPayload : null;
  const messageType = typeof req.body?.messageType === 'string' &&
    ['text', 'image', 'video', 'audio', 'voice', 'document'].includes(req.body.messageType)
    ? req.body.messageType
    : 'text';
  const replyToMessageId = typeof req.body?.replyToMessageId === 'string' ? req.body.replyToMessageId : null;
  const forwardedFromMessageId = typeof req.body?.forwardedFromMessageId === 'string' ? req.body.forwardedFromMessageId : null;

  const attachment = req.body?.attachment as
    | { dataUrl?: string; fileName?: string; mimeType?: string; durationMs?: number }
    | undefined;

  if (!body && !encryptedPayload && !attachment?.dataUrl) {
    res.status(400).json({ error: 'A mensagem não pode estar vazia.' });
    return;
  }

  let savedAttachment:
    | { storagePath: string; fileName: string; mimeType: string; fileSizeBytes: number; durationMs: number | null }
    | null = null;

  if (attachment?.dataUrl) {
    const match = attachment.dataUrl.match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      res.status(400).json({ error: 'Formato de ficheiro inválido.' });
      return;
    }
    const mimeType = match[1].toLowerCase();
    const buffer = Buffer.from(match[2], 'base64');
    if (!ALLOWED_MEDIA_RULES.attachment.mimes.has(mimeType)) {
      res.status(400).json({ error: 'Tipo de ficheiro não permitido.' });
      return;
    }
    if (buffer.length === 0 || buffer.length > ALLOWED_MEDIA_RULES.attachment.maxBytes) {
      res.status(400).json({ error: 'O ficheiro excede o limite de 25 MB.' });
      return;
    }

    const origName = typeof attachment.fileName === 'string' ? attachment.fileName : 'ficheiro';
    const ext = path.extname(origName).toLowerCase() || '.bin';
    if (!ALLOWED_MEDIA_RULES.attachment.exts.has(ext)) {
      res.status(400).json({ error: 'Extensão de ficheiro não permitida.' });
      return;
    }

    const safeFileName = `${crypto.randomUUID()}${ext}`;
    const relPath = path.join('tobe-chat-media', convId, safeFileName);
    const fullPath = resolveSafePath(getStorageRoot(), relPath);
    if (!fullPath) {
      res.status(400).json({ error: 'Caminho de armazenamento inválido.' });
      return;
    }
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, buffer);

    savedAttachment = {
      storagePath: `/api/media/tobe-chat-media/${convId}/${safeFileName}`,
      fileName: origName.slice(0, 120),
      mimeType,
      fileSizeBytes: buffer.length,
      durationMs: typeof attachment.durationMs === 'number' ? attachment.durationMs : null,
    };
  }

  const msgId = crypto.randomUUID();
  const now = new Date().toISOString();

  runTransaction((tx) => {
    tx.prepare(
      `INSERT INTO messages (id, conversation_id, sender_id, message_type, body, encrypted_payload, reply_to_message_id, forwarded_from_message_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(msgId, convId, userId, messageType, body, encryptedPayload, replyToMessageId, forwardedFromMessageId, now);

    if (savedAttachment) {
      tx.prepare(
        `INSERT INTO message_attachments (id, message_id, uploader_id, storage_path, file_name, mime_type, file_size_bytes, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        crypto.randomUUID(),
        msgId,
        userId,
        savedAttachment.storagePath,
        savedAttachment.fileName,
        savedAttachment.mimeType,
        savedAttachment.fileSizeBytes,
        savedAttachment.durationMs,
      );
    }

    tx.prepare(`UPDATE conversations SET last_message_at = ?, updated_at = ? WHERE id = ?`).run(now, now, convId);
    tx.prepare(`UPDATE conversation_members SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?`).run(
      now,
      convId,
      userId,
    );

    const recipients = tx
      .prepare(`SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ?`)
      .all(convId, userId) as Array<{ user_id: string }>;

    const senderProfile = tx.prepare(`SELECT full_name FROM profiles WHERE id = ?`).get(userId) as { full_name: string };

    for (const r of recipients) {
      const status = isUserOnline(r.user_id) ? 'delivered' : 'sent';
      tx.prepare(
        `INSERT INTO message_receipts (id, message_id, user_id, status, delivered_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(crypto.randomUUID(), msgId, r.user_id, status, status === 'delivered' ? now : null);

      tx.prepare(
        `INSERT INTO notifications (id, user_id, kind, title, body, reference_id)
         VALUES (?, ?, 'message', ?, ?, ?)`,
      ).run(
        crypto.randomUUID(),
        r.user_id,
        `Nova mensagem de ${senderProfile.full_name}`,
        encryptedPayload ? 'Mensagem cifrada recebida' : body.slice(0, 100) || 'Anexo partilhado',
        convId,
      );
    }
  });

  const row = db
    .prepare(
      `SELECT m.*, p.full_name as sender_name, p.username as sender_username, p.avatar_url as sender_avatar
       FROM messages m
       JOIN profiles p ON p.id = m.sender_id
       WHERE m.id = ?`,
    )
    .get(msgId) as Record<string, unknown>;

  const formatted = formatMessageRows([row])[0];
  broadcastToConversation(convId, 'message:new', formatted);
  res.status(201).json(formatted);
});

conversationsRouter.post('/:id/read', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const userId = req.auth!.userId;
  if (!isConversationMember(convId, userId)) {
    res.status(403).json({ error: 'Sem permissão.' });
    return;
  }

  const now = new Date().toISOString();
  const db = getDb();
  db.prepare(`UPDATE conversation_members SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?`).run(
    now,
    convId,
    userId,
  );
  db.prepare(
    `UPDATE message_receipts SET status = 'read', read_at = COALESCE(read_at, ?), updated_at = ?
     WHERE user_id = ? AND message_id IN (SELECT id FROM messages WHERE conversation_id = ?)`,
  ).run(now, now, userId, convId);

  broadcastToConversation(convId, 'message:receipt', { conversationId: convId, userId, status: 'read', readAt: now }, userId);
  res.json({ ok: true });
});

conversationsRouter.patch('/messages/:messageId', requireAuth, (req: AuthedRequest, res) => {
  const msgId = String(req.params.messageId);
  const userId = req.auth!.userId;
  const db = getDb();
  const msg = db.prepare(`SELECT id, conversation_id, sender_id, deleted_at FROM messages WHERE id = ?`).get(msgId) as
    | { id: string; conversation_id: string; sender_id: string; deleted_at: string | null }
    | undefined;

  if (!msg) {
    res.status(404).json({ error: 'Mensagem não encontrada.' });
    return;
  }
  if (msg.sender_id !== userId) {
    res.status(403).json({ error: 'Apenas o autor pode editar a mensagem.' });
    return;
  }
  if (msg.deleted_at) {
    res.status(400).json({ error: 'Não é possível editar uma mensagem eliminada.' });
    return;
  }

  const body = typeof req.body?.body === 'string' ? req.body.body.trim().slice(0, 8000) : '';
  if (!body) {
    res.status(400).json({ error: 'Conteúdo inválido.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE messages SET body = ?, edited_at = ? WHERE id = ?`).run(body, now, msgId);
  broadcastToConversation(msg.conversation_id, 'message:updated', { id: msgId, conversationId: msg.conversation_id, body, editedAt: now });
  res.json({ ok: true, body, editedAt: now });
});

conversationsRouter.delete('/messages/:messageId', requireAuth, (req: AuthedRequest, res) => {
  const msgId = String(req.params.messageId);
  const userId = req.auth!.userId;
  const db = getDb();
  const msg = db.prepare(`SELECT id, conversation_id, sender_id FROM messages WHERE id = ?`).get(msgId) as
    | { id: string; conversation_id: string; sender_id: string }
    | undefined;

  if (!msg) {
    res.status(404).json({ error: 'Mensagem não encontrada.' });
    return;
  }
  if (msg.sender_id !== userId) {
    res.status(403).json({ error: 'Apenas o autor pode eliminar esta mensagem.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE messages SET deleted_at = ?, body = '' WHERE id = ?`).run(now, msgId);
  broadcastToConversation(msg.conversation_id, 'message:deleted', { id: msgId, conversationId: msg.conversation_id, deletedAt: now });
  res.json({ ok: true });
});

conversationsRouter.post('/messages/:messageId/pin', requireAuth, (req: AuthedRequest, res) => {
  const msgId = String(req.params.messageId);
  const db = getDb();
  const msg = db.prepare(`SELECT id, conversation_id, is_pinned FROM messages WHERE id = ?`).get(msgId) as
    | { id: string; conversation_id: string; is_pinned: number }
    | undefined;
  if (!msg || !isConversationMember(msg.conversation_id, req.auth!.userId)) {
    res.status(403).json({ error: 'Sem permissão.' });
    return;
  }
  const nextPinned = msg.is_pinned === 1 ? 0 : 1;
  db.prepare(`UPDATE messages SET is_pinned = ? WHERE id = ?`).run(nextPinned, msgId);
  broadcastToConversation(msg.conversation_id, 'message:updated', {
    id: msgId,
    conversationId: msg.conversation_id,
    isPinned: nextPinned === 1,
  });
  res.json({ isPinned: nextPinned === 1 });
});

conversationsRouter.post('/messages/:messageId/reactions', requireAuth, (req: AuthedRequest, res) => {
  const msgId = String(req.params.messageId);
  const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji.trim().slice(0, 8) : '';
  const userId = req.auth!.userId;
  if (!emoji) {
    res.status(400).json({ error: 'Reação inválida.' });
    return;
  }

  const db = getDb();
  const msg = db.prepare(`SELECT id, conversation_id, sender_id FROM messages WHERE id = ?`).get(msgId) as
    | { id: string; conversation_id: string; sender_id: string }
    | undefined;
  if (!msg || !isConversationMember(msg.conversation_id, userId)) {
    res.status(403).json({ error: 'Sem permissão.' });
    return;
  }

  const existing = db
    .prepare(`SELECT id FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?`)
    .get(msgId, userId, emoji) as { id: string } | undefined;

  if (existing) {
    db.prepare(`DELETE FROM message_reactions WHERE id = ?`).run(existing.id);
  } else {
    db.prepare(`INSERT INTO message_reactions (id, message_id, user_id, emoji) VALUES (?, ?, ?, ?)`).run(
      crypto.randomUUID(),
      msgId,
      userId,
      emoji,
    );
    if (msg.sender_id !== userId) {
      sendToUser(msg.sender_id, 'notification:new', { kind: 'reaction', referenceId: msg.conversation_id });
    }
  }

  const reactions = db
    .prepare(`SELECT emoji, user_id FROM message_reactions WHERE message_id = ?`)
    .all(msgId) as Array<{ emoji: string; user_id: string }>;

  broadcastToConversation(msg.conversation_id, 'message:reaction', {
    messageId: msgId,
    conversationId: msg.conversation_id,
    reactions,
  });
  res.json({ reactions });
});

conversationsRouter.get('/:id/files', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  if (!isConversationMember(convId, req.auth!.userId)) {
    res.status(403).json({ error: 'Sem permissão.' });
    return;
  }

  const files = getDb()
    .prepare(
      `SELECT ma.id, ma.storage_path, ma.file_name, ma.mime_type, ma.file_size_bytes, ma.created_at
       FROM message_attachments ma
       JOIN messages m ON m.id = ma.message_id
       WHERE m.conversation_id = ? AND m.deleted_at IS NULL
       ORDER BY ma.created_at DESC
       LIMIT 50`,
    )
    .all(convId) as Array<Record<string, unknown>>;

  res.json(
    files.map((f) => ({
      id: f.id,
      url: f.storage_path,
      fileName: f.file_name,
      mimeType: f.mime_type,
      fileSizeBytes: f.file_size_bytes,
      createdAt: f.created_at,
    })),
  );
});
