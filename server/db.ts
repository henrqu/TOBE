import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

let dbInstance: DatabaseSync | null = null;

export function getDbPath(): string {
  return process.env.TOBE_DB_PATH || path.resolve(process.cwd(), 'data', 'tobe.db');
}

export function getStorageRoot(): string {
  return process.env.TOBE_STORAGE_DIR || path.resolve(process.cwd(), 'data', 'storage');
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  const dbPath = getDbPath();
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  fs.mkdirSync(getStorageRoot(), { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  initializeSchema(db);
  dbInstance = db;
  return db;
}

export function resetDbForTests(newPath: string): DatabaseSync {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
  }
  process.env.TOBE_DB_PATH = newPath;
  return getDb();
}

function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS email_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      user_agent TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT '',
      revoked_at TEXT,
      expires_at TEXT NOT NULL,
      last_active_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
      username TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      avatar_url TEXT,
      bio TEXT NOT NULL DEFAULT '',
      status_text TEXT NOT NULL DEFAULT 'Disponível',
      identity_public_key TEXT,
      is_platform_admin INTEGER NOT NULL DEFAULT 0,
      is_suspended INTEGER NOT NULL DEFAULT 0,
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
      theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('light', 'dark', 'system')),
      language TEXT NOT NULL DEFAULT 'pt' CHECK (language IN ('pt', 'en', 'es', 'fr')),
      show_last_seen INTEGER NOT NULL DEFAULT 1,
      show_read_receipts INTEGER NOT NULL DEFAULT 1,
      show_online_status INTEGER NOT NULL DEFAULT 1,
      allow_group_invites INTEGER NOT NULL DEFAULT 1,
      push_notifications_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS invitations (
      id TEXT PRIMARY KEY,
      creator_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL DEFAULT '',
      max_uses INTEGER NOT NULL DEFAULT 1,
      uses_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contact_requests (
      id TEXT PRIMARY KEY,
      invitation_id TEXT REFERENCES invitations(id) ON DELETE SET NULL,
      initiator_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      recipient_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      state TEXT NOT NULL DEFAULT 'pending_recipient' CHECK (
        state IN ('pending_recipient', 'pending_initiator', 'accepted', 'rejected', 'blocked', 'revoked')
      ),
      recipient_responded_at TEXT,
      initiator_responded_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (initiator_id <> recipient_id)
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      contact_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      nickname TEXT,
      is_favorite INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (user_id <> contact_user_id),
      UNIQUE (user_id, contact_user_id)
    );

    CREATE TABLE IF NOT EXISTS blocked_users (
      id TEXT PRIMARY KEY,
      blocker_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      blocked_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (blocker_id <> blocked_id),
      UNIQUE (blocker_id, blocked_id)
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct', 'group')),
      direct_pair_key TEXT UNIQUE,
      last_message_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS conversation_members (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
      is_muted INTEGER NOT NULL DEFAULT 0,
      last_read_at TEXT,
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (conversation_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      message_type TEXT NOT NULL DEFAULT 'text' CHECK (
        message_type IN ('text', 'image', 'video', 'audio', 'voice', 'document', 'system')
      ),
      body TEXT NOT NULL DEFAULT '',
      encrypted_payload TEXT,
      reply_to_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      forwarded_from_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      edited_at TEXT,
      deleted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages(conversation_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS message_attachments (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      uploader_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      storage_path TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL,
      duration_ms INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS message_reactions (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (message_id, user_id, emoji)
    );

    CREATE TABLE IF NOT EXISTS message_receipts (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sending', 'sent', 'delivered', 'read', 'failed')),
      delivered_at TEXT,
      read_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (message_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
      creator_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      avatar_url TEXT,
      category TEXT NOT NULL DEFAULT 'friends' CHECK (
        category IN ('family', 'friends', 'school_class', 'teachers', 'guardians', 'general')
      ),
      require_admin_approval INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS group_members (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending_approval', 'removed')),
      is_muted INTEGER NOT NULL DEFAULT 0,
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (group_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS group_invitations (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      creator_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      requires_approval INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS statuses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      media_type TEXT NOT NULL DEFAULT 'text' CHECK (media_type IN ('text', 'image', 'video')),
      content TEXT NOT NULL DEFAULT '',
      media_path TEXT,
      background_color TEXT NOT NULL DEFAULT '#087E8B',
      privacy_mode TEXT NOT NULL DEFAULT 'all_contacts' CHECK (
        privacy_mode IN ('all_contacts', 'selected_contacts', 'exclude_contacts')
      ),
      allowed_contact_ids TEXT NOT NULL DEFAULT '[]',
      excluded_contact_ids TEXT NOT NULL DEFAULT '[]',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS status_views (
      id TEXT PRIMARY KEY,
      status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
      viewer_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      reaction TEXT,
      viewed_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (status_id, viewer_id)
    );

    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      initiator_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      call_type TEXT NOT NULL CHECK (call_type IN ('voice', 'video', 'group_voice', 'group_video')),
      status TEXT NOT NULL DEFAULT 'unavailable',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      reference_id TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE CHECK (code IN ('FREE', 'PREMIUM', 'FAMILY', 'SCHOOL')),
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      monthly_price_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      storage_limit_mb INTEGER NOT NULL,
      max_groups INTEGER NOT NULL,
      max_file_size_mb INTEGER NOT NULL,
      features TEXT NOT NULL DEFAULT '[]',
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
      provider TEXT NOT NULL DEFAULT 'none',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS family_spaces (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      shared_storage_limit_mb INTEGER NOT NULL DEFAULT 51200,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS family_members (
      id TEXT PRIMARY KEY,
      family_space_id TEXT NOT NULL REFERENCES family_spaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('parent_admin', 'adult', 'child')),
      parental_controls TEXT NOT NULL DEFAULT '{}',
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (family_space_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS schools (
      id TEXT PRIMARY KEY,
      admin_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      name TEXT NOT NULL,
      domain TEXT DEFAULT '',
      country_code TEXT DEFAULT 'PT',
      is_verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS school_members (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('institution_admin', 'teacher', 'student', 'guardian')),
      class_name TEXT DEFAULT '',
      subject_name TEXT DEFAULT '',
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (school_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      reporter_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      reported_user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      reported_group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
      reviewed_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS platform_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const insertPlan = db.prepare(`
    INSERT OR IGNORE INTO plans (id, code, name, description, monthly_price_cents, currency, storage_limit_mb, max_groups, max_file_size_mb, features)
    VALUES (?, ?, ?, ?, ?, 'USD', ?, ?, ?, ?)
  `);

  insertPlan.run(
    crypto.randomUUID(),
    'FREE',
    'TOBE Free',
    'Comunicação privada essencial para uso diário.',
    0,
    512,
    5,
    15,
    JSON.stringify(['Mensagens em tempo real', 'Convites com aprovação mútua', 'Até 5 grupos privados', '512 MB de armazenamento']),
  );
  insertPlan.run(
    crypto.randomUUID(),
    'PREMIUM',
    'TOBE Premium',
    'Mais espaço, grupos alargados e personalização avançada.',
    299,
    20480,
    100,
    100,
    JSON.stringify(['20 GB de armazenamento privado', 'Até 100 grupos', 'Ficheiros até 100 MB', 'Personalização avançada']),
  );
  insertPlan.run(
    crypto.randomUUID(),
    'FAMILY',
    'TOBE Family',
    'Espaço familiar seguro com gestão de membros e controlo parental.',
    599,
    102400,
    100,
    100,
    JSON.stringify(['Espaço familiar dedicado', 'Gestão de membros', '100 GB partilhados', 'Controlo parental integrado']),
  );
  insertPlan.run(
    crypto.randomUUID(),
    'SCHOOL',
    'TOBE School',
    'Comunicação institucional entre professores, alunos e encarregados.',
    1999,
    512000,
    1000,
    250,
    JSON.stringify(['Espaços escolares', 'Grupos por turma e disciplina', 'Comunicados escolares', 'Gestão institucional']),
  );
}

export function isBlockedBetween(userA: string, userB: string): boolean {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT 1 FROM blocked_users
       WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
       LIMIT 1`,
    )
    .get(userA, userB, userB, userA);
  return Boolean(row);
}

export function areContacts(userA: string, userB: string): boolean {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT 1 FROM contacts c1
       JOIN contacts c2 ON c2.user_id = c1.contact_user_id AND c2.contact_user_id = c1.user_id
       WHERE c1.user_id = ? AND c1.contact_user_id = ?
       LIMIT 1`,
    )
    .get(userA, userB);
  return Boolean(row);
}

export function isConversationMember(conversationId: string, userId: string): boolean {
  const db = getDb();
  const row = db
    .prepare(`SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1`)
    .get(conversationId, userId);
  return Boolean(row);
}

export function runTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}
