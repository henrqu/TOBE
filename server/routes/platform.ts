import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db.ts';
import { requireAuth, requirePlatformAdmin, type AuthedRequest } from '../middleware/auth.ts';
import { hashPassword, verifyPassword } from '../security.ts';

export const platformRouter = Router();

// Notifications
platformRouter.get('/notifications', requireAuth, (req: AuthedRequest, res) => {
  const rows = getDb()
    .prepare(
      `SELECT id, kind, title, body, reference_id, is_read, created_at
       FROM notifications
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 60`,
    )
    .all(req.auth!.userId) as Array<Record<string, unknown>>;

  res.json(
    rows.map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      body: n.body,
      referenceId: n.reference_id,
      isRead: n.is_read === 1,
      createdAt: n.created_at,
    })),
  );
});

platformRouter.post('/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
  getDb().prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ?`).run(req.auth!.userId);
  res.json({ ok: true });
});

// Calls readiness (honest WebRTC/TURN state — never simulated)
platformRouter.get('/calls/status', requireAuth, (_req, res) => {
  const turnUrl = process.env.TURN_SERVER_URL || '';
  const turnConfigured = Boolean(turnUrl && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL);
  res.json({
    available: turnConfigured,
    stunConfigured: true,
    turnConfigured,
    message: turnConfigured
      ? 'Infraestrutura WebRTC/TURN configurada e pronta.'
      : 'Funcionalidade de chamadas WebRTC ainda não disponível neste servidor: configure TURN_SERVER_URL, TURN_USERNAME e TURN_CREDENTIAL para chamadas de voz e vídeo em produção.',
  });
});

// Plans & Subscriptions
platformRouter.get('/plans', requireAuth, (_req, res) => {
  const rows = getDb()
    .prepare(`SELECT * FROM plans WHERE is_active = 1 ORDER BY monthly_price_cents ASC`)
    .all() as Array<Record<string, unknown>>;

  res.json({
    stripeConfigured: Boolean(process.env.STRIPE_SECRET_KEY),
    plans: rows.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      monthlyPriceCents: p.monthly_price_cents,
      currency: p.currency,
      storageLimitMb: p.storage_limit_mb,
      maxGroups: p.max_groups,
      maxFileSizeMb: p.max_file_size_mb,
      features: JSON.parse((p.features as string) || '[]'),
    })),
  });
});

// Family & School Spaces
platformRouter.get('/spaces', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const db = getDb();

  const families = db
    .prepare(
      `SELECT fs.*, fm.role as my_role,
              (SELECT COUNT(*) FROM family_members fm2 WHERE fm2.family_space_id = fs.id) as member_count
       FROM family_spaces fs
       JOIN family_members fm ON fm.family_space_id = fs.id
       WHERE fm.user_id = ?`,
    )
    .all(userId) as Array<Record<string, unknown>>;

  const schools = db
    .prepare(
      `SELECT sc.*, sm.role as my_role, sm.class_name, sm.subject_name,
              (SELECT COUNT(*) FROM school_members sm2 WHERE sm2.school_id = sc.id) as member_count
       FROM schools sc
       JOIN school_members sm ON sm.school_id = sc.id
       WHERE sm.user_id = ?`,
    )
    .all(userId) as Array<Record<string, unknown>>;

  res.json({
    families: families.map((f) => ({
      id: f.id,
      name: f.name,
      myRole: f.my_role,
      sharedStorageLimitMb: f.shared_storage_limit_mb,
      memberCount: f.member_count,
    })),
    schools: schools.map((s) => ({
      id: s.id,
      name: s.name,
      domain: s.domain,
      isVerified: s.is_verified === 1,
      myRole: s.my_role,
      className: s.class_name,
      subjectName: s.subject_name,
      memberCount: s.member_count,
    })),
  });
});

platformRouter.post('/spaces/family', requireAuth, (req: AuthedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'Nome do espaço familiar inválido.' });
    return;
  }
  const spaceId = crypto.randomUUID();
  const db = getDb();
  db.prepare(`INSERT INTO family_spaces (id, owner_id, name) VALUES (?, ?, ?)`).run(spaceId, req.auth!.userId, name);
  db.prepare(`INSERT INTO family_members (id, family_space_id, user_id, role) VALUES (?, ?, ?, 'parent_admin')`).run(
    crypto.randomUUID(),
    spaceId,
    req.auth!.userId,
  );
  res.status(201).json({ id: spaceId, name });
});

platformRouter.post('/spaces/school', requireAuth, (req: AuthedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim().toLowerCase() : '';
  if (name.length < 2 || name.length > 120) {
    res.status(400).json({ error: 'Nome da instituição inválido.' });
    return;
  }
  const schoolId = crypto.randomUUID();
  const db = getDb();
  db.prepare(`INSERT INTO schools (id, admin_user_id, name, domain) VALUES (?, ?, ?, ?)`).run(
    schoolId,
    req.auth!.userId,
    name,
    domain,
  );
  db.prepare(`INSERT INTO school_members (id, school_id, user_id, role) VALUES (?, ?, ?, 'institution_admin')`).run(
    crypto.randomUUID(),
    schoolId,
    req.auth!.userId,
  );
  res.status(201).json({ id: schoolId, name, domain });
});

// Reports
platformRouter.post('/reports', requireAuth, (req: AuthedRequest, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const reportedUserId = typeof req.body?.reportedUserId === 'string' ? req.body.reportedUserId : null;
  if (reason.length < 5 || reason.length > 1000) {
    res.status(400).json({ error: 'Descreva o motivo da denúncia (mínimo 5 caracteres).' });
    return;
  }
  const id = crypto.randomUUID();
  getDb()
    .prepare(`INSERT INTO reports (id, reporter_id, reported_user_id, reason) VALUES (?, ?, ?, ?)`)
    .run(id, req.auth!.userId, reportedUserId, reason);
  res.status(201).json({ id });
});

// Admin bootstrap / claim (follows securecoder-persona: env TOBE_ADMIN_PASSCODE or one-time first-run setup)
platformRouter.get('/admin/bootstrap-status', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const adminExists = db.prepare(`SELECT 1 FROM profiles WHERE is_platform_admin = 1 LIMIT 1`).get();
  const configuredPasscode = Boolean(process.env.TOBE_ADMIN_PASSCODE);
  const claimedHash = db.prepare(`SELECT value FROM platform_config WHERE key = 'admin_passcode_hash'`).get();

  res.json({
    isAdmin: req.auth!.isPlatformAdmin,
    adminExists: Boolean(adminExists),
    requiresClaimSetup: !configuredPasscode && !claimedHash,
    envPasscodeConfigured: configuredPasscode,
  });
});

platformRouter.post('/admin/claim', requireAuth, (req: AuthedRequest, res) => {
  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
  if (passcode.length < 8) {
    res.status(400).json({ error: 'O código de administrador deve ter pelo menos 8 caracteres.' });
    return;
  }

  const db = getDb();
  const envPasscode = process.env.TOBE_ADMIN_PASSCODE;

  if (envPasscode) {
    if (passcode !== envPasscode) {
      res.status(403).json({ error: 'Código de administrador incorreto.' });
      return;
    }
    db.prepare(`UPDATE profiles SET is_platform_admin = 1 WHERE id = ?`).run(req.auth!.userId);
    res.json({ isAdmin: true });
    return;
  }

  const existingClaim = db
    .prepare(`SELECT value FROM platform_config WHERE key = 'admin_passcode_hash'`)
    .get() as { value: string } | undefined;

  if (!existingClaim) {
    // First-run atomic bootstrap
    db.prepare(`INSERT INTO platform_config (key, value) VALUES ('admin_passcode_hash', ?)`).run(hashPassword(passcode));
    db.prepare(`UPDATE profiles SET is_platform_admin = 1 WHERE id = ?`).run(req.auth!.userId);
    res.json({ isAdmin: true });
    return;
  }

  if (!verifyPassword(passcode, existingClaim.value)) {
    res.status(403).json({ error: 'Código de administrador incorreto.' });
    return;
  }

  db.prepare(`UPDATE profiles SET is_platform_admin = 1 WHERE id = ?`).run(req.auth!.userId);
  res.json({ isAdmin: true });
});

// Admin Overview & Management (NEVER returns private message contents!)
platformRouter.get('/admin/overview', requireAuth, requirePlatformAdmin, (_req, res) => {
  const db = getDb();
  const totalUsers = (db.prepare(`SELECT COUNT(*) as c FROM profiles`).get() as { c: number }).c;
  const activeUsers = (
    db.prepare(`SELECT COUNT(*) as c FROM profiles WHERE last_seen_at >= datetime('now', '-7 days')`).get() as { c: number }
  ).c;
  const newRegistrations = (
    db.prepare(`SELECT COUNT(*) as c FROM profiles WHERE created_at >= datetime('now', '-7 days')`).get() as { c: number }
  ).c;
  const conversationsCount = (db.prepare(`SELECT COUNT(*) as c FROM conversations`).get() as { c: number }).c;
  const messagesCount = (db.prepare(`SELECT COUNT(*) as c FROM messages`).get() as { c: number }).c;
  const groupsCount = (db.prepare(`SELECT COUNT(*) as c FROM groups`).get() as { c: number }).c;
  const storageBytes = (
    db.prepare(`SELECT COALESCE(SUM(file_size_bytes), 0) as total FROM message_attachments`).get() as { total: number }
  ).total;
  const mrrRow = db
    .prepare(
      `SELECT COALESCE(SUM(p.monthly_price_cents), 0) as mrr_cents, COUNT(*) as sub_count
       FROM subscriptions s JOIN plans p ON p.id = s.plan_id
       WHERE s.status = 'active' AND p.monthly_price_cents > 0`,
    )
    .get() as { mrr_cents: number; sub_count: number };

  const users = db
    .prepare(
      `SELECT p.id, p.username, p.full_name, p.is_suspended, p.is_platform_admin, p.last_seen_at, p.created_at,
              u.email, u.email_verified
       FROM profiles p JOIN auth_users u ON u.id = p.id
       ORDER BY p.created_at DESC LIMIT 100`,
    )
    .all() as Array<Record<string, unknown>>;

  const reports = db
    .prepare(
      `SELECT r.id, r.reason, r.status, r.created_at,
              pr.username as reporter_username, pt.username as reported_username
       FROM reports r
       JOIN profiles pr ON pr.id = r.reporter_id
       LEFT JOIN profiles pt ON pt.id = r.reported_user_id
       ORDER BY r.created_at DESC LIMIT 50`,
    )
    .all() as Array<Record<string, unknown>>;

  const plans = db.prepare(`SELECT * FROM plans ORDER BY monthly_price_cents ASC`).all() as Array<Record<string, unknown>>;
  const schools = db.prepare(`SELECT id, name, domain, is_verified, created_at FROM schools ORDER BY created_at DESC`).all();

  res.json({
    metrics: {
      totalUsers,
      activeUsers,
      newRegistrations,
      conversationsCount,
      messagesCount,
      groupsCount,
      paidSubscriptions: mrrRow.sub_count,
      mrrCents: mrrRow.mrr_cents,
      storageBytes,
    },
    users: users.map((u) => ({
      id: u.id,
      username: u.username,
      fullName: u.full_name,
      email: u.email,
      emailVerified: u.email_verified === 1,
      isSuspended: u.is_suspended === 1,
      isPlatformAdmin: u.is_platform_admin === 1,
      lastSeenAt: u.last_seen_at,
      createdAt: u.created_at,
    })),
    reports,
    plans: plans.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      monthlyPriceCents: p.monthly_price_cents,
      storageLimitMb: p.storage_limit_mb,
      maxGroups: p.max_groups,
      maxFileSizeMb: p.max_file_size_mb,
    })),
    schools,
  });
});

platformRouter.patch('/admin/users/:id/suspend', requireAuth, requirePlatformAdmin, (req: AuthedRequest, res) => {
  const targetId = String(req.params.id);
  if (targetId === req.auth!.userId) {
    res.status(400).json({ error: 'Não pode suspender a própria conta.' });
    return;
  }
  const suspend = Boolean(req.body?.suspend);
  getDb().prepare(`UPDATE profiles SET is_suspended = ? WHERE id = ?`).run(suspend ? 1 : 0, targetId);
  if (suspend) {
    getDb().prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ?`).run(targetId);
  }
  res.json({ ok: true, isSuspended: suspend });
});

platformRouter.patch('/admin/plans/:id', requireAuth, requirePlatformAdmin, (req: AuthedRequest, res) => {
  const priceCents = Number(req.body?.monthlyPriceCents);
  const storageLimitMb = Number(req.body?.storageLimitMb);
  const maxGroups = Number(req.body?.maxGroups);

  if (!Number.isFinite(priceCents) || priceCents < 0 || !Number.isFinite(storageLimitMb) || storageLimitMb <= 0) {
    res.status(400).json({ error: 'Valores inválidos para o plano.' });
    return;
  }

  getDb()
    .prepare(
      `UPDATE plans SET monthly_price_cents = ?, storage_limit_mb = ?, max_groups = ?, updated_at = datetime('now') WHERE id = ?`,
    )
    .run(Math.round(priceCents), Math.round(storageLimitMb), Math.max(1, Math.round(maxGroups || 5)), req.params.id);

  res.json({ ok: true });
});

platformRouter.patch('/admin/reports/:id', requireAuth, requirePlatformAdmin, (req: AuthedRequest, res) => {
  const status = typeof req.body?.status === 'string' ? req.body.status : '';
  if (!['open', 'reviewing', 'resolved', 'dismissed'].includes(status)) {
    res.status(400).json({ error: 'Estado de denúncia inválido.' });
    return;
  }
  getDb()
    .prepare(`UPDATE reports SET status = ?, reviewed_by = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(status, req.auth!.userId, req.params.id);
  res.json({ ok: true });
});
