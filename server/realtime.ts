import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { verifyAccessToken } from './security.ts';
import { getDb, isConversationMember } from './db.ts';

const userSockets = new Map<string, Set<WebSocket>>();

export function isUserOnline(userId: string): boolean {
  const set = userSockets.get(userId);
  return Boolean(set && set.size > 0);
}

export function sendToUser(userId: string, event: string, payload: unknown): void {
  const sockets = userSockets.get(userId);
  if (!sockets || sockets.size === 0) return;
  const serialized = JSON.stringify({ event, payload });
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(serialized);
    }
  }
}

export function broadcastToConversation(conversationId: string, event: string, payload: unknown, excludeUserId?: string): void {
  const db = getDb();
  const members = db
    .prepare(`SELECT user_id FROM conversation_members WHERE conversation_id = ?`)
    .all(conversationId) as Array<{ user_id: string }>;

  for (const member of members) {
    if (excludeUserId && member.user_id === excludeUserId) continue;
    sendToUser(member.user_id, event, payload);
  }
}

function notifyContactsPresence(userId: string, online: boolean): void {
  const db = getDb();
  const settings = db
    .prepare(`SELECT show_online_status FROM user_settings WHERE user_id = ?`)
    .get(userId) as { show_online_status: number } | undefined;

  if (settings && settings.show_online_status === 0) return;

  const contacts = db
    .prepare(`SELECT contact_user_id FROM contacts WHERE user_id = ?`)
    .all(userId) as Array<{ contact_user_id: string }>;

  const lastSeenAt = new Date().toISOString();
  for (const c of contacts) {
    sendToUser(c.contact_user_id, 'presence:update', {
      userId,
      online,
      lastSeenAt,
    });
  }
}

export function attachRealtimeServer(httpServer: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      return;
    }
    if (pathname !== '/ws') return;

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    let authedUserId: string | null = null;

    const authTimeout = setTimeout(() => {
      if (!authedUserId) {
        ws.close(4001, 'Authentication timeout');
      }
    }, 8000);

    ws.on('message', (raw) => {
      let msg: { event?: string; token?: string; payload?: Record<string, unknown> };
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }

      if (msg.event === 'auth' && typeof msg.token === 'string') {
        const verified = verifyAccessToken(msg.token);
        if (!verified) {
          ws.close(4003, 'Invalid token');
          return;
        }
        const db = getDb();
        const session = db
          .prepare(`SELECT id, revoked_at, expires_at FROM sessions WHERE id = ? AND user_id = ?`)
          .get(verified.sid, verified.sub) as { id: string; revoked_at: string | null; expires_at: string } | undefined;

        if (!session || session.revoked_at || new Date(session.expires_at).getTime() < Date.now()) {
          ws.close(4003, 'Session expired');
          return;
        }

        const profile = db
          .prepare(`SELECT is_suspended FROM profiles WHERE id = ?`)
          .get(verified.sub) as { is_suspended: number } | undefined;
        if (!profile || profile.is_suspended === 1) {
          ws.close(4003, 'Account suspended');
          return;
        }

        clearTimeout(authTimeout);
        authedUserId = verified.sub;
        if (!userSockets.has(authedUserId)) {
          userSockets.set(authedUserId, new Set());
        }
        userSockets.get(authedUserId)!.add(ws);

        db.prepare(`UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?`).run(authedUserId);
        ws.send(JSON.stringify({ event: 'auth:ok', payload: { userId: authedUserId } }));
        notifyContactsPresence(authedUserId, true);
        return;
      }

      if (!authedUserId) return;

      if (msg.event === 'typing' && msg.payload) {
        const conversationId = typeof msg.payload.conversationId === 'string' ? msg.payload.conversationId : '';
        const isTyping = Boolean(msg.payload.isTyping);
        if (conversationId && isConversationMember(conversationId, authedUserId)) {
          broadcastToConversation(
            conversationId,
            'typing',
            { conversationId, userId: authedUserId, isTyping },
            authedUserId,
          );
        }
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (authedUserId) {
        const set = userSockets.get(authedUserId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) {
            userSockets.delete(authedUserId);
            const db = getDb();
            db.prepare(`UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?`).run(authedUserId);
            notifyContactsPresence(authedUserId, false);
          }
        }
      }
    });
  });

  return wss;
}
