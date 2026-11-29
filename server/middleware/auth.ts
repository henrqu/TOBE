import type { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '../security.ts';
import { getDb } from '../db.ts';

export interface AuthContext {
  userId: string;
  sessionId: string;
  email: string;
  isPlatformAdmin: boolean;
}

export interface AuthedRequest extends Request {
  auth?: AuthContext;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Autenticação necessária.' });
    return;
  }

  const decoded = verifyAccessToken(token);
  if (!decoded) {
    res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    return;
  }

  const db = getDb();
  const session = db
    .prepare(`SELECT id, revoked_at, expires_at FROM sessions WHERE id = ? AND user_id = ?`)
    .get(decoded.sid, decoded.sub) as { id: string; revoked_at: string | null; expires_at: string } | undefined;

  if (!session || session.revoked_at || new Date(session.expires_at).getTime() < Date.now()) {
    res.status(401).json({ error: 'Sessão terminada ou expirada.' });
    return;
  }

  const user = db
    .prepare(
      `SELECT u.email, p.is_platform_admin, p.is_suspended
       FROM auth_users u
       JOIN profiles p ON p.id = u.id
       WHERE u.id = ?`,
    )
    .get(decoded.sub) as { email: string; is_platform_admin: number; is_suspended: number } | undefined;

  if (!user) {
    res.status(401).json({ error: 'Conta não encontrada.' });
    return;
  }

  if (user.is_suspended === 1) {
    res.status(403).json({ error: 'Conta suspensa pela administração.' });
    return;
  }

  db.prepare(`UPDATE sessions SET last_active_at = datetime('now') WHERE id = ?`).run(session.id);

  req.auth = {
    userId: decoded.sub,
    sessionId: session.id,
    email: user.email,
    isPlatformAdmin: user.is_platform_admin === 1,
  };
  next();
}

export function requirePlatformAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.auth?.isPlatformAdmin) {
    res.status(403).json({ error: 'Acesso reservado a administradores da plataforma.' });
    return;
  }
  next();
}
