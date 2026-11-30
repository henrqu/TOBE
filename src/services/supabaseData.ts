import type { User } from '@supabase/supabase-js';
import { getSupabaseClient, supabaseConfigError } from './supabaseClient';
import type {
  BlockedUser,
  Contact,
  ContactRequest,
  Conversation,
  GroupInvitationItem,
  GroupItem,
  GroupMember,
  Invitation,
  Message,
  MessageAttachment,
  MessageReaction,
  MessageReceipt,
  NotificationItem,
  PlanSummary,
  StatusItem,
  UserProfile,
  UserSettings,
} from '../types/tobe';

export const DEFAULT_USER_SETTINGS: UserSettings = {
  theme: 'light',
  language: 'pt',
  showLastSeen: true,
  showReadReceipts: true,
  showOnlineStatus: true,
  allowGroupInvites: true,
  pushNotificationsEnabled: true,
};

export const DEFAULT_PLAN_SUMMARY: PlanSummary = {
  code: 'FREE',
  name: 'Plano Gratuito',
  storageLimitMb: 250,
  maxGroups: 5,
  maxFileSizeMb: 50,
};

export function requireSupabase() {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error(
      supabaseConfigError ||
        'Configuração do Supabase em falta. Defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY.',
    );
  }
  return client;
}

export function generateInviteToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function hashInviteToken(rawToken: string): Promise<string> {
  const encoded = new TextEncoder().encode(rawToken.trim());
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function normalizeUsername(raw: string, fallbackId: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .slice(0, 30);
  if (cleaned.length >= 3) return cleaned;
  return `user_${fallbackId.replace(/-/g, '').slice(0, 8)}`;
}

// ---------------------------------------------------------------------------
// Private Storage Signed URLs (tobe-avatars, tobe-chat-media, tobe-status-media, tobe-group-media)
// ---------------------------------------------------------------------------
const SIGNED_URL_TTL_SECONDS = 3600;
const CACHE_TTL_MS = 45 * 60 * 1000;
const signedUrlCache = new Map<string, { url: string; expiresAt: number }>();

const PRIVATE_BUCKETS = [
  'tobe-avatars',
  'tobe-chat-media',
  'tobe-status-media',
  'tobe-group-media',
] as const;

export function invalidateSignedUrl(ref: string | null | undefined): void {
  if (ref) signedUrlCache.delete(ref);
}

async function removeStorageRef(ref: string | null | undefined): Promise<void> {
  if (!ref) return;
  const parsed = parseStorageRef(ref);
  if (!parsed) return;
  invalidateSignedUrl(ref);
  const supabase = getSupabaseClient();
  if (!supabase) return;
  await supabase.storage.from(parsed.bucket).remove([parsed.path]).catch(() => null);
}

async function requireAuthenticatedUser(): Promise<User> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user?.id) {
    throw new Error('Sessão inválida ou expirada. Inicie sessão novamente.');
  }
  return data.user;
}

export function parseStorageRef(ref: string): { bucket: string; path: string } | null {
  const trimmed = ref.replace(/^\/+/, '');
  for (const bucket of PRIVATE_BUCKETS) {
    const prefix = `${bucket}/`;
    if (trimmed.startsWith(prefix)) {
      const objectPath = trimmed.slice(prefix.length);
      if (objectPath) return { bucket, path: objectPath };
    }
  }
  return null;
}

export async function resolvePrivateStorageUrl(ref: string | null | undefined): Promise<string | null> {
  if (!ref) return null;
  if (
    ref.startsWith('http://') ||
    ref.startsWith('https://') ||
    ref.startsWith('blob:') ||
    ref.startsWith('data:')
  ) {
    return ref;
  }

  const parsed = parseStorageRef(ref);
  if (!parsed) return ref;

  const cached = signedUrlCache.get(ref);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.url;
  }

  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const { data, error } = await supabase.storage
    .from(parsed.bucket)
    .createSignedUrl(parsed.path, SIGNED_URL_TTL_SECONDS);

  if (error || !data?.signedUrl) {
    return null;
  }

  signedUrlCache.set(ref, {
    url: data.signedUrl,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
  return data.signedUrl;
}

export function dataUrlToBlob(dataUrl: string): { blob: Blob; mimeType: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    throw new Error('Formato de ficheiro inválido.');
  }
  const mimeType = match[1];
  const byteChars = atob(match[2]);
  const bytes = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i += 1) {
    bytes[i] = byteChars.charCodeAt(i);
  }
  return { blob: new Blob([bytes], { type: mimeType }), mimeType };
}

function extensionFromMime(mimeType: string, fallbackName = ''): string {
  const byName = fallbackName.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (byName && byName.length <= 6) return byName;
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'video/mp4') return 'mp4';
  if (mimeType === 'video/webm') return 'webm';
  if (mimeType === 'audio/webm') return 'webm';
  if (mimeType === 'audio/mpeg') return 'mp3';
  if (mimeType === 'audio/ogg') return 'ogg';
  if (mimeType === 'audio/wav') return 'wav';
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType === 'text/plain') return 'txt';
  return 'bin';
}

// ---------------------------------------------------------------------------
// Profiles (TAREFA 2)
// ---------------------------------------------------------------------------
interface DbProfileRow {
  id: string;
  username?: string | null;
  full_name?: string | null;
  avatar_url?: string | null;
  bio?: string | null;
  status_text?: string | null;
  identity_public_key?: string | null;
  is_platform_admin?: boolean | null;
  is_suspended?: boolean | null;
  last_seen_at?: string | null;
  created_at?: string | null;
}

function isMissingColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = (error.code || '').toUpperCase();
  const msg = (error.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    (msg.includes('column') && msg.includes('does not exist')) ||
    (msg.includes('could not find the') && msg.includes('column'))
  );
}

function mapProfile(authUser: User, row: DbProfileRow): UserProfile {
  const emailLocal = authUser.email?.split('@')[0] || 'utilizador';
  const safeUsername =
    typeof row.username === 'string' && row.username.trim()
      ? row.username.trim()
      : normalizeUsername(emailLocal, authUser.id);
  const safeFullName =
    typeof row.full_name === 'string' && row.full_name.trim()
      ? row.full_name.trim()
      : safeUsername;
  const nowIso = new Date().toISOString();

  return {
    id: row.id || authUser.id,
    email: authUser.email || '',
    emailVerified: Boolean(authUser.email_confirmed_at),
    username: safeUsername,
    fullName: safeFullName,
    avatarUrl: row.avatar_url ?? null,
    bio: row.bio ?? '',
    statusText: row.status_text ?? 'Disponível',
    identityPublicKey: row.identity_public_key ?? null,
    isPlatformAdmin: Boolean(row.is_platform_admin),
    lastSeenAt: row.last_seen_at || nowIso,
    createdAt: row.created_at || nowIso,
    settings: { ...DEFAULT_USER_SETTINGS },
    plan: { ...DEFAULT_PLAN_SUMMARY },
  };
}

const PROFILE_SELECT_COLUMNS =
  'id, username, full_name, avatar_url, bio, status_text, identity_public_key, is_platform_admin, is_suspended, last_seen_at, created_at';

const PROFILE_FETCH_RETRIES = 4;
const PROFILE_FETCH_RETRY_DELAY_MS = 200;

async function waitMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const PROFILE_CORE_FALLBACK_COLUMNS = 'id, username, full_name, avatar_url';

export async function fetchMyProfile(authUser: User): Promise<UserProfile> {
  const supabase = requireSupabase();
  if (!authUser?.id) {
    throw new Error('Identificador de utilizador inválido.');
  }

  let row: DbProfileRow | null = null;
  let useCoreFallback = false;

  for (let attempt = 0; attempt < PROFILE_FETCH_RETRIES; attempt += 1) {
    const queryResult = useCoreFallback
      ? await supabase
          .from('profiles')
          .select(PROFILE_CORE_FALLBACK_COLUMNS)
          .eq('id', authUser.id)
          .maybeSingle()
      : await supabase
          .from('profiles')
          .select(PROFILE_SELECT_COLUMNS)
          .eq('id', authUser.id)
          .maybeSingle();

    if (queryResult.error) {
      if (!useCoreFallback && isMissingColumnError(queryResult.error)) {
        useCoreFallback = true;
        const fallback = await supabase
          .from('profiles')
          .select(PROFILE_CORE_FALLBACK_COLUMNS)
          .eq('id', authUser.id)
          .maybeSingle();
        if (fallback.error) {
          throw new Error(fallback.error.message || 'Erro ao carregar perfil.');
        }
        if (fallback.data) {
          row = fallback.data as DbProfileRow;
          break;
        }
      } else {
        throw new Error(queryResult.error.message || 'Erro ao carregar perfil.');
      }
    }

    if (queryResult.data) {
      row = queryResult.data as DbProfileRow;
      break;
    }

    if (attempt < PROFILE_FETCH_RETRIES - 1) {
      await waitMs(PROFILE_FETCH_RETRY_DELAY_MS * (attempt + 1));
    }
  }

  if (!row) {
    throw new Error(
      'Perfil não encontrado em public.profiles para este utilizador. Confirme que o trigger de criação automática de perfil está ativo no Supabase.',
    );
  }

  if (row.is_suspended) {
    await supabase.auth.signOut().catch(() => null);
    throw new Error('Esta conta encontra-se suspensa.');
  }

  return mapProfile(authUser, row);
}

export async function updateMyProfile(
  userId: string,
  patch: {
    fullName?: string;
    bio?: string;
    statusText?: string;
    identityPublicKey?: string | null;
    avatarUrl?: string | null;
  },
): Promise<void> {
  const supabase = requireSupabase();
  // Explicit whitelist: NEVER allow mutating is_platform_admin or is_suspended from the client.
  const payload: Record<string, unknown> = {};
  if (patch.fullName !== undefined) payload.full_name = patch.fullName.trim().slice(0, 80);
  if (patch.bio !== undefined) payload.bio = patch.bio.slice(0, 500);
  if (patch.statusText !== undefined) payload.status_text = patch.statusText.slice(0, 120);
  if (patch.identityPublicKey !== undefined) payload.identity_public_key = patch.identityPublicKey;
  if (patch.avatarUrl !== undefined) payload.avatar_url = patch.avatarUrl;

  if (Object.keys(payload).length === 0) return;

  const { error } = await supabase.from('profiles').update(payload).eq('id', userId);
  if (error) {
    throw new Error(error.message || 'Não foi possível atualizar o perfil.');
  }
}

export async function uploadMyAvatar(
  userId: string,
  input: File | string,
): Promise<string> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  const targetUserId = authUser.id;
  if (userId && userId !== targetUserId) {
    throw new Error('Operação não autorizada para outro utilizador.');
  }

  let blob: Blob;
  let mimeType: string;
  let ext: string;

  if (typeof input === 'string') {
    const parsed = dataUrlToBlob(input);
    blob = parsed.blob;
    mimeType = parsed.mimeType;
    ext = extensionFromMime(mimeType);
  } else {
    blob = input;
    mimeType = input.type || 'image/png';
    ext = extensionFromMime(mimeType, input.name);
  }

  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
    throw new Error('Selecione uma imagem JPEG, PNG ou WebP.');
  }
  if (blob.size > 5 * 1024 * 1024) {
    throw new Error('A fotografia deve ter no máximo 5 MB.');
  }

  const { data: currentProfile } = await supabase
    .from('profiles')
    .select('avatar_url')
    .eq('id', targetUserId)
    .maybeSingle();
  const previousAvatarRef = (currentProfile?.avatar_url as string | null | undefined) ?? null;

  const objectPath = `${targetUserId}/avatar-${Date.now()}.${ext}`;
  const { error: uploadError } = await supabase.storage
    .from('tobe-avatars')
    .upload(objectPath, blob, { contentType: mimeType, upsert: false });

  if (uploadError) {
    throw new Error(uploadError.message || 'Erro ao guardar fotografia de perfil.');
  }

  const storageRef = `tobe-avatars/${objectPath}`;
  try {
    await updateMyProfile(targetUserId, { avatarUrl: storageRef });
  } catch (err) {
    await removeStorageRef(storageRef);
    throw err;
  }

  if (previousAvatarRef && previousAvatarRef !== storageRef) {
    await removeStorageRef(previousAvatarRef);
  }

  return storageRef;
}

export async function removeMyAvatar(userId: string): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  const targetUserId = authUser.id;
  if (userId && userId !== targetUserId) {
    throw new Error('Operação não autorizada para outro utilizador.');
  }

  const { data: currentProfile } = await supabase
    .from('profiles')
    .select('avatar_url')
    .eq('id', targetUserId)
    .maybeSingle();
  const previousAvatarRef = (currentProfile?.avatar_url as string | null | undefined) ?? null;

  await updateMyProfile(targetUserId, { avatarUrl: null });
  if (previousAvatarRef) {
    await removeStorageRef(previousAvatarRef);
  }
}

export async function touchLastSeen(userId: string): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;
  await supabase
    .from('profiles')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', userId);
}

// ---------------------------------------------------------------------------
// Invitations, Mutual Approval & Contacts (TAREFA 3)
// ---------------------------------------------------------------------------
export async function fetchMyInvitations(): Promise<Invitation[]> {
  const supabase = requireSupabase();
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user?.id) {
    throw new Error('Sessão inválida ou expirada. Inicie sessão novamente.');
  }

  const authenticatedUserId = userData.user.id;
  const ownerFilter = `inviter_id.eq.${authenticatedUserId},creator_id.eq.${authenticatedUserId}`;

  const primary = await supabase
    .from('invitations')
    .select('id, label, max_uses, uses_count, expires_at, revoked_at, created_at')
    .or(ownerFilter)
    .order('created_at', { ascending: false });

  if (!primary.error) {
    return (primary.data || []).map((inv) => ({
      id: inv.id,
      label: inv.label || '',
      maxUses: inv.max_uses ?? 1,
      usesCount: inv.uses_count ?? 0,
      expiresAt: inv.expires_at,
      revokedAt: inv.revoked_at ?? null,
      createdAt: inv.created_at || inv.expires_at || new Date().toISOString(),
    }));
  }

  if (isMissingColumnError(primary.error)) {
    const fallback = await supabase
      .from('invitations')
      .select('id, label, max_uses, uses_count, expires_at, revoked_at')
      .or(ownerFilter)
      .order('expires_at', { ascending: false });

    if (fallback.error) {
      throw new Error(fallback.error.message || 'Erro ao carregar convites.');
    }

    return (fallback.data || []).map((inv) => ({
      id: inv.id,
      label: inv.label || '',
      maxUses: inv.max_uses ?? 1,
      usesCount: inv.uses_count ?? 0,
      expiresAt: inv.expires_at,
      revokedAt: inv.revoked_at ?? null,
      createdAt: inv.expires_at || new Date().toISOString(),
    }));
  }

  throw new Error(primary.error.message || 'Erro ao carregar convites.');
}

export async function createInvitation(
  payload: { label?: string; expiresInHours?: number; maxUses?: number },
): Promise<Invitation & { token: string }> {
  const supabase = requireSupabase();

  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !sessionData.session?.access_token) {
    throw new Error(
      'Sessão autenticada inexistente ou expirada. Inicie sessão novamente antes de criar um convite.',
    );
  }

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user?.id) {
    throw new Error('Não foi possível validar o utilizador autenticado. Inicie sessão novamente.');
  }

  const authenticatedUserId = userData.user.id;
  const token = generateInviteToken();
  const tokenHash = await hashInviteToken(token);
  const hours = Math.min(Math.max(payload.expiresInHours || 48, 1), 168);
  const maxUses = Math.min(Math.max(payload.maxUses || 1, 1), 10);
  const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();
  const safeLabel = (payload.label || '').trim().slice(0, 100);

  const insertPayload = {
    inviter_id: authenticatedUserId,
    creator_id: authenticatedUserId,
    token_hash: tokenHash,
    label: safeLabel,
    max_uses: maxUses,
    expires_at: expiresAt,
  };

  if (import.meta.env?.DEV) {
    console.info('[TOBE][createInvitation] INSERT payload:', {
      inviter_id: insertPayload.inviter_id,
      creator_id: insertPayload.creator_id,
      label: insertPayload.label,
      max_uses: insertPayload.max_uses,
      expires_at: insertPayload.expires_at,
      hasTokenHash: Boolean(insertPayload.token_hash),
    });
  }

  const { data, error } = await supabase
    .from('invitations')
    .insert(insertPayload)
    .select('id, label, max_uses, uses_count, expires_at, revoked_at')
    .single();

  if (error || !data) {
    if (error?.code === '42501') {
      throw new Error(
        'Permissão recusada pela política de segurança (RLS) ao criar convite. Confirme a sessão ativa e tente novamente.',
      );
    }
    throw new Error(error?.message || 'Não foi possível criar o convite.');
  }

  return {
    id: data.id,
    token,
    label: data.label || '',
    maxUses: data.max_uses ?? maxUses,
    usesCount: data.uses_count ?? 0,
    expiresAt: data.expires_at,
    revokedAt: data.revoked_at ?? null,
    createdAt: new Date().toISOString(),
  };
}

export async function revokeInvitation(invitationId: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('revoke_invitation_tx', {
    p_invitation_id: invitationId,
  });
  if (error) {
    throw new Error(error.message || 'Não foi possível cancelar o convite.');
  }
}

export interface InvitePreviewResult {
  invitationId: string;
  label: string;
  expiresAt: string;
  inviter: {
    fullName: string;
    username: string;
    avatarUrl: string | null;
  };
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeInvitePreviewRow(raw: unknown): InvitePreviewResult {
  const row = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | null | undefined;
  if (!row || typeof row !== 'object') {
    throw new Error('Convite não encontrado.');
  }

  const nestedInviter =
    row.inviter && typeof row.inviter === 'object'
      ? (row.inviter as Record<string, unknown>)
      : null;

  const rawFullName =
    readTrimmedString(row.inviter_full_name) ||
    readTrimmedString(row.inviter_name) ||
    readTrimmedString(row.full_name) ||
    readTrimmedString(row.creator_full_name) ||
    readTrimmedString(row.creator_name) ||
    readTrimmedString(nestedInviter?.fullName) ||
    readTrimmedString(nestedInviter?.full_name);

  const rawUsername =
    readTrimmedString(row.inviter_username) ||
    readTrimmedString(row.username) ||
    readTrimmedString(row.creator_username) ||
    readTrimmedString(nestedInviter?.username);

  const rawEmail =
    readTrimmedString(row.inviter_email) ||
    readTrimmedString(row.email) ||
    readTrimmedString(row.creator_email) ||
    readTrimmedString(nestedInviter?.email);

  const rawAvatar =
    readTrimmedString(row.inviter_avatar_url) ||
    readTrimmedString(row.avatar_url) ||
    readTrimmedString(row.creator_avatar_url) ||
    readTrimmedString(nestedInviter?.avatarUrl) ||
    readTrimmedString(nestedInviter?.avatar_url) ||
    null;

  const fullName = rawFullName || rawUsername || rawEmail || 'O remetente';
  const username = rawUsername || (rawEmail ? rawEmail.split('@')[0] : 'utilizador');

  return {
    invitationId: readTrimmedString(row.invitation_id ?? row.id),
    label: readTrimmedString(row.label),
    expiresAt: readTrimmedString(row.expires_at ?? row.expiresAt) || new Date().toISOString(),
    inviter: {
      fullName,
      username,
      avatarUrl: rawAvatar,
    },
  };
}

export async function getInvitationPreview(rawToken: string): Promise<InvitePreviewResult> {
  const supabase = requireSupabase();
  const tokenHash = await hashInviteToken(rawToken);
  const { data, error } = await supabase.rpc('get_invitation_preview', {
    p_token_hash: tokenHash,
  });

  if (error) throw new Error(error.message || 'Convite inválido ou expirado.');
  return normalizeInvitePreviewRow(data);
}

export async function acceptInvitationRecipient(
  rawToken: string,
  decision: 'accept' | 'reject' = 'accept',
): Promise<{ requestId: string; state: 'pending_initiator' | 'rejected' }> {
  const supabase = requireSupabase();
  const tokenHash = await hashInviteToken(rawToken);
  const { data, error } = await supabase.rpc('accept_invitation_recipient', {
    p_token_hash: tokenHash,
    p_decision: decision,
  });
  if (error) throw new Error(error.message || 'Não foi possível responder ao convite.');

  return {
    requestId: String(data),
    state: decision === 'reject' ? 'rejected' : 'pending_initiator',
  };
}

export async function confirmInvitationInitiator(
  requestId: string,
  approve: boolean,
): Promise<'accepted' | 'rejected'> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('confirm_invitation_initiator', {
    p_request_id: requestId,
    p_approve: approve,
  });
  if (error) throw new Error(error.message || 'Não foi possível confirmar o pedido.');
  return (data as 'accepted' | 'rejected') || (approve ? 'accepted' : 'rejected');
}

function isMissingRpcError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'PGRST202' || error.code === '42883') return true;
  const msg = (error.message || '').toLowerCase();
  return msg.includes('could not find the function') || msg.includes('does not exist');
}

export async function fetchMyContactRequests(userId: string): Promise<ContactRequest[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_my_contact_requests');

  if (!error) {
    return ((data || []) as Array<{
      id: string;
      initiator_id: string;
      recipient_id: string;
      state: ContactRequest['state'];
      created_at: string;
      updated_at: string;
      peer_id: string;
      peer_full_name: string | null;
      peer_username: string | null;
      peer_avatar_url: string | null;
    }>).map((r) => {
      const safeUsername = readTrimmedString(r.peer_username) || 'utilizador';
      const safeFullName = readTrimmedString(r.peer_full_name) || safeUsername || 'Utilizador';
      return {
        id: r.id,
        initiatorId: r.initiator_id,
        recipientId: r.recipient_id,
        state: r.state,
        direction: r.initiator_id === userId ? 'outgoing' : 'incoming',
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        peer: {
          id: r.peer_id,
          fullName: safeFullName,
          username: safeUsername,
          avatarUrl: r.peer_avatar_url ?? null,
        },
      };
    });
  }

  if (!isMissingRpcError(error)) {
    throw new Error(error.message || 'Erro ao carregar pedidos de contacto.');
  }

  // Fallback quando get_my_contact_requests ainda não está na schema cache
  const { data: reqRows, error: reqError } = await supabase
    .from('contact_requests')
    .select('id, initiator_id, recipient_id, state, created_at, updated_at')
    .or(`initiator_id.eq.${userId},recipient_id.eq.${userId}`)
    .order('updated_at', { ascending: false })
    .limit(100);

  if (reqError) {
    throw new Error(reqError.message || 'Erro ao carregar pedidos de contacto.');
  }
  if (!reqRows || reqRows.length === 0) return [];

  const peerIds = Array.from(
    new Set(
      reqRows.map((r) => (r.initiator_id === userId ? r.recipient_id : r.initiator_id)),
    ),
  );

  const profileMap = new Map<
    string,
    { id: string; full_name?: string | null; username?: string | null; avatar_url?: string | null }
  >();

  if (peerIds.length > 0) {
    const { data: profRows } = await supabase
      .from('profiles')
      .select('id, full_name, username, avatar_url')
      .in('id', peerIds);
    for (const p of profRows || []) {
      profileMap.set(p.id, p);
    }
  }

  return reqRows.map((r) => {
    const peerId = r.initiator_id === userId ? r.recipient_id : r.initiator_id;
    const p = profileMap.get(peerId);
    const safeUsername = readTrimmedString(p?.username) || 'utilizador';
    const safeFullName = readTrimmedString(p?.full_name) || safeUsername || 'Utilizador';
    return {
      id: r.id,
      initiatorId: r.initiator_id,
      recipientId: r.recipient_id,
      state: r.state as ContactRequest['state'],
      direction: r.initiator_id === userId ? 'outgoing' : 'incoming',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      peer: {
        id: peerId,
        fullName: safeFullName,
        username: safeUsername,
        avatarUrl: p?.avatar_url ?? null,
      },
    };
  });
}

function isRecentlySeen(lastSeenAt: string | null | undefined): boolean {
  if (!lastSeenAt) return false;
  return Date.now() - new Date(lastSeenAt).getTime() < 2 * 60 * 1000;
}

export async function fetchMyContacts(
  userId: string,
  onlineUserIds?: Set<string>,
): Promise<Contact[]> {
  const supabase = requireSupabase();
  const { data: contactRows, error } = await supabase
    .from('contacts')
    .select('contact_user_id, nickname, is_favorite, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });

  if (error) throw new Error(error.message || 'Erro ao carregar contactos.');
  if (!contactRows || contactRows.length === 0) return [];

  const peerIds = contactRows.map((c) => c.contact_user_id);
  let profilesData: DbProfileRow[] | null = null;

  const profRes = await supabase
    .from('profiles')
    .select('id, username, full_name, avatar_url, bio, status_text, identity_public_key, last_seen_at')
    .in('id', peerIds);

  if (profRes.error) {
    if (isMissingColumnError(profRes.error)) {
      const fallbackRes = await supabase
        .from('profiles')
        .select(PROFILE_CORE_FALLBACK_COLUMNS)
        .in('id', peerIds);
      if (fallbackRes.error) {
        throw new Error(fallbackRes.error.message || 'Erro ao carregar perfis de contactos.');
      }
      profilesData = (fallbackRes.data || []) as DbProfileRow[];
    } else {
      throw new Error(profRes.error.message || 'Erro ao carregar perfis de contactos.');
    }
  } else {
    profilesData = (profRes.data || []) as DbProfileRow[];
  }

  const profileMap = new Map((profilesData || []).map((p) => [p.id, p]));

  const result: Contact[] = [];
  for (const row of contactRows) {
    const p = profileMap.get(row.contact_user_id);
    if (!p) continue;
    result.push({
      id: p.id,
      username: p.username || 'utilizador',
      fullName: p.full_name || p.username || 'Utilizador',
      nickname: row.nickname,
      avatarUrl: p.avatar_url ?? null,
      bio: p.bio ?? '',
      statusText: p.status_text ?? 'Disponível',
      identityPublicKey: p.identity_public_key ?? null,
      isFavorite: Boolean(row.is_favorite),
      online: Boolean(onlineUserIds?.has(p.id) || isRecentlySeen(p.last_seen_at)),
      lastSeenAt: p.last_seen_at || row.created_at,
      connectedAt: row.created_at,
    });
  }
  return result;
}

export async function fetchMyBlockedUsers(): Promise<BlockedUser[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_my_blocked_users');
  if (error) throw new Error(error.message || 'Erro ao carregar utilizadores bloqueados.');

  return ((data || []) as Array<{
    user_id: string;
    full_name: string;
    username: string;
    avatar_url: string | null;
    reason: string;
    blocked_at: string;
  }>).map((b) => ({
    userId: b.user_id,
    fullName: b.full_name,
    username: b.username,
    avatarUrl: b.avatar_url,
    reason: b.reason || '',
    blockedAt: b.blocked_at,
  }));
}

export async function blockUser(blockedUserId: string, reason = ''): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('block_user_tx', {
    p_blocked_id: blockedUserId,
    p_reason: reason,
  });
  if (error) throw new Error(error.message || 'Não foi possível bloquear o utilizador.');
}

export async function unblockUser(blockedUserId: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('unblock_user_tx', {
    p_blocked_id: blockedUserId,
  });
  if (error) throw new Error(error.message || 'Não foi possível desbloquear o utilizador.');
}

export async function removeContact(contactUserId: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('remove_contact_tx', {
    p_contact_user_id: contactUserId,
  });
  if (error) throw new Error(error.message || 'Não foi possível remover o contacto.');
}

// ---------------------------------------------------------------------------
// Conversations, Messages, Attachments & Notifications (TAREFA 4)
// ---------------------------------------------------------------------------
interface MembershipRow {
  conversation_id: string;
  is_muted?: boolean | null;
  is_archived?: boolean | null;
  last_read_at?: string | null;
}

interface DbGroupSummaryRow {
  id: string;
  conversation_id: string;
  name: string;
  description: string | null;
  avatar_url: string | null;
  category: string;
}

export async function fetchConversations(
  userId: string,
  onlineUserIds?: Set<string>,
): Promise<Conversation[]> {
  const supabase = requireSupabase();

  let myMemberships: MembershipRow[] = [];
  const primaryMem = await supabase
    .from('conversation_members')
    .select('conversation_id, is_muted, is_archived, last_read_at')
    .eq('user_id', userId);

  if (primaryMem.error) {
    if (isMissingColumnError(primaryMem.error)) {
      const fallbackMem = await supabase
        .from('conversation_members')
        .select('conversation_id, is_muted, last_read_at')
        .eq('user_id', userId);
      if (fallbackMem.error) throw new Error(fallbackMem.error.message || 'Erro ao carregar conversas.');
      myMemberships = (fallbackMem.data || []) as MembershipRow[];
    } else {
      throw new Error(primaryMem.error.message || 'Erro ao carregar conversas.');
    }
  } else {
    myMemberships = (primaryMem.data || []) as MembershipRow[];
  }

  if (myMemberships.length === 0) return [];

  const convIds = myMemberships.map((m) => m.conversation_id);
  const myMemMap = new Map(myMemberships.map((m) => [m.conversation_id, m]));

  const [convRes, allMembersRes, blockedRes, recentMsgRes, groupsRes] = await Promise.all([
    supabase
      .from('conversations')
      .select('id, kind, last_message_at, created_at')
      .in('id', convIds),
    supabase
      .from('conversation_members')
      .select('conversation_id, user_id')
      .in('conversation_id', convIds),
    supabase
      .from('blocked_users')
      .select('blocker_id, blocked_id')
      .or(`blocker_id.eq.${userId},blocked_id.eq.${userId}`),
    supabase
      .from('messages')
      .select('id, conversation_id, sender_id, message_type, body, encrypted_payload, deleted_at, created_at')
      .in('conversation_id', convIds)
      .order('created_at', { ascending: false })
      .limit(200),
    supabase
      .from('groups')
      .select('id, conversation_id, name, description, avatar_url, category')
      .in('conversation_id', convIds),
  ]);

  if (convRes.error) throw new Error(convRes.error.message || 'Erro ao carregar conversas.');

  const allMemberRows = allMembersRes.data || [];
  const otherUserIds = Array.from(
    new Set(allMemberRows.map((m) => m.user_id).filter((id) => id !== userId)),
  );

  const profileMap = new Map<string, DbProfileRow>();

  if (otherUserIds.length > 0) {
    const convProfRes = await supabase
      .from('profiles')
      .select('id, username, full_name, avatar_url, status_text, identity_public_key, last_seen_at')
      .in('id', otherUserIds);

    let convProfiles = convProfRes.data as DbProfileRow[] | null;
    if (convProfRes.error && isMissingColumnError(convProfRes.error)) {
      const fallback = await supabase
        .from('profiles')
        .select(PROFILE_CORE_FALLBACK_COLUMNS)
        .in('id', otherUserIds);
      convProfiles = (fallback.data || []) as DbProfileRow[];
    }
    for (const p of convProfiles || []) {
      profileMap.set(p.id, p);
    }
  }

  const groupByConv = new Map<string, DbGroupSummaryRow>();
  if (!groupsRes.error && groupsRes.data) {
    for (const g of groupsRes.data as DbGroupSummaryRow[]) {
      groupByConv.set(g.conversation_id, g);
    }
  }

  const blockedSet = new Set<string>();
  for (const b of blockedRes.data || []) {
    blockedSet.add(b.blocker_id === userId ? b.blocked_id : b.blocker_id);
  }

  const membersByConv = new Map<string, string[]>();
  for (const m of allMemberRows) {
    const list = membersByConv.get(m.conversation_id) || [];
    list.push(m.user_id);
    membersByConv.set(m.conversation_id, list);
  }

  const lastMessageByConv = new Map<string, Conversation['lastMessage']>();
  const unreadByConv = new Map<string, number>();

  for (const msg of recentMsgRes.data || []) {
    if (!lastMessageByConv.has(msg.conversation_id)) {
      const previewBody = msg.deleted_at
        ? 'Mensagem eliminada'
        : msg.encrypted_payload
          ? 'Mensagem cifrada'
          : msg.body || (msg.message_type !== 'text' ? `[${msg.message_type}]` : '');
      lastMessageByConv.set(msg.conversation_id, {
        id: msg.id,
        senderId: msg.sender_id,
        messageType: msg.message_type,
        body: previewBody,
        createdAt: msg.created_at,
      });
    }

    const myMem = myMemMap.get(msg.conversation_id);
    if (
      msg.sender_id !== userId &&
      !msg.deleted_at &&
      (!myMem?.last_read_at || new Date(msg.created_at) > new Date(myMem.last_read_at))
    ) {
      unreadByConv.set(msg.conversation_id, (unreadByConv.get(msg.conversation_id) || 0) + 1);
    }
  }

  const conversations: Conversation[] = (convRes.data || []).map((c) => {
    const myMem = myMemMap.get(c.id);
    const memberIds = membersByConv.get(c.id) || [];
    const peerId = c.kind === 'direct' ? memberIds.find((id) => id !== userId) || null : null;
    const peerProfile = peerId ? profileMap.get(peerId) || null : null;
    const grp = c.kind === 'group' ? groupByConv.get(c.id) || null : null;

    return {
      id: c.id,
      kind: c.kind as 'direct' | 'group',
      isMuted: Boolean(myMem?.is_muted),
      isArchived: Boolean(myMem?.is_archived),
      isBlocked: Boolean(peerId && blockedSet.has(peerId)),
      lastMessageAt: c.last_message_at,
      unreadCount: unreadByConv.get(c.id) || 0,
      memberCount: memberIds.length,
      peer: peerProfile
        ? {
            id: peerProfile.id,
            username: peerProfile.username || 'utilizador',
            fullName: peerProfile.full_name || peerProfile.username || 'Contacto',
            avatarUrl: peerProfile.avatar_url ?? null,
            statusText: peerProfile.status_text ?? 'Disponível',
            identityPublicKey: peerProfile.identity_public_key ?? null,
            online: Boolean(
              onlineUserIds?.has(peerProfile.id) || isRecentlySeen(peerProfile.last_seen_at),
            ),
            lastSeenAt: peerProfile.last_seen_at || c.created_at,
          }
        : null,
      group: grp
        ? {
            id: grp.id,
            name: grp.name,
            description: grp.description || '',
            avatarUrl: grp.avatar_url ?? null,
            category: grp.category || 'friends',
          }
        : null,
      lastMessage: lastMessageByConv.get(c.id) || null,
    };
  });

  conversations.sort((a, b) => {
    const da = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
    const db = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
    return db - da;
  });

  return conversations;
}

export async function setConversationMuted(conversationId: string, isMuted: boolean): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  const { error } = await supabase
    .from('conversation_members')
    .update({ is_muted: isMuted })
    .eq('conversation_id', conversationId)
    .eq('user_id', authUser.id);
  if (error) throw new Error(error.message || 'Não foi possível silenciar a conversa.');
}

export async function setConversationArchived(conversationId: string, isArchived: boolean): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  const { error } = await supabase
    .from('conversation_members')
    .update({ is_archived: isArchived })
    .eq('conversation_id', conversationId)
    .eq('user_id', authUser.id);
  if (error) throw new Error(error.message || 'Não foi possível arquivar a conversa.');
}

interface DbMessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  message_type: Message['messageType'];
  body: string;
  encrypted_payload: string | null;
  reply_to_message_id: string | null;
  forwarded_from_message_id: string | null;
  is_pinned: boolean;
  edited_at: string | null;
  deleted_at: string | null;
  created_at: string;
}

async function hydrateMessages(rows: DbMessageRow[]): Promise<Message[]> {
  if (rows.length === 0) return [];
  const supabase = requireSupabase();
  const msgIds = rows.map((m) => m.id);
  const senderIds = Array.from(new Set(rows.map((m) => m.sender_id)));

  const [attachRes, senderRes, reactRes, receiptRes] = await Promise.all([
    supabase
      .from('message_attachments')
      .select('id, message_id, storage_path, file_name, mime_type, file_size_bytes, duration_ms')
      .in('message_id', msgIds),
    supabase
      .from('profiles')
      .select('id, username, full_name, avatar_url')
      .in('id', senderIds),
    supabase
      .from('message_reactions')
      .select('message_id, user_id, emoji')
      .in('message_id', msgIds),
    supabase
      .from('message_receipts')
      .select('message_id, user_id, status, read_at')
      .in('message_id', msgIds),
  ]);

  const attachMap = new Map<string, MessageAttachment[]>();
  for (const att of attachRes.data || []) {
    const list = attachMap.get(att.message_id) || [];
    list.push({
      id: att.id,
      url: att.storage_path,
      fileName: att.file_name,
      mimeType: att.mime_type,
      fileSizeBytes: att.file_size_bytes,
      durationMs: att.duration_ms,
    });
    attachMap.set(att.message_id, list);
  }

  const reactMap = new Map<string, MessageReaction[]>();
  if (!reactRes.error && reactRes.data) {
    for (const r of reactRes.data) {
      const list = reactMap.get(r.message_id) || [];
      list.push({ emoji: r.emoji, user_id: r.user_id });
      reactMap.set(r.message_id, list);
    }
  }

  const receiptMap = new Map<string, MessageReceipt[]>();
  if (!receiptRes.error && receiptRes.data) {
    for (const rc of receiptRes.data) {
      const list = receiptMap.get(rc.message_id) || [];
      list.push({
        user_id: rc.user_id,
        status: rc.status as MessageReceipt['status'],
        read_at: rc.read_at,
      });
      receiptMap.set(rc.message_id, list);
    }
  }

  const senderMap = new Map((senderRes.data || []).map((s) => [s.id, s]));

  return rows.map((m) => {
    const sender = senderMap.get(m.sender_id);
    return {
      id: m.id,
      conversationId: m.conversation_id,
      senderId: m.sender_id,
      senderName: sender?.full_name || 'Utilizador',
      senderUsername: sender?.username || 'utilizador',
      senderAvatar: sender?.avatar_url || null,
      messageType: m.message_type,
      body: m.body,
      encryptedPayload: m.encrypted_payload,
      replyToMessageId: m.reply_to_message_id,
      forwardedFromMessageId: m.forwarded_from_message_id,
      isPinned: Boolean(m.is_pinned),
      editedAt: m.edited_at,
      deletedAt: m.deleted_at,
      createdAt: m.created_at,
      attachments: attachMap.get(m.id) || [],
      reactions: reactMap.get(m.id) || [],
      receipts: receiptMap.get(m.id) || [],
    };
  });
}

export async function fetchConversationMessages(
  conversationId: string,
  limit = 50,
): Promise<{ messages: Message[]; hasMore: boolean }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('messages')
    .select(
      'id, conversation_id, sender_id, message_type, body, encrypted_payload, reply_to_message_id, forwarded_from_message_id, is_pinned, edited_at, deleted_at, created_at',
    )
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(limit + 1);

  if (error) throw new Error(error.message || 'Erro ao carregar mensagens.');
  const rows = (data || []) as DbMessageRow[];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  const messages = await hydrateMessages(page);
  return { messages, hasMore };
}

export async function searchConversationMessages(
  conversationId: string,
  queryText: string,
): Promise<Message[]> {
  const supabase = requireSupabase();
  const trimmed = queryText.trim();
  if (!trimmed) return [];

  const { data, error } = await supabase
    .from('messages')
    .select(
      'id, conversation_id, sender_id, message_type, body, encrypted_payload, reply_to_message_id, forwarded_from_message_id, is_pinned, edited_at, deleted_at, created_at',
    )
    .eq('conversation_id', conversationId)
    .is('deleted_at', null)
    .ilike('body', `%${trimmed}%`)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) throw new Error(error.message || 'Erro ao pesquisar mensagens.');
  return hydrateMessages(((data || []) as DbMessageRow[]).reverse());
}

export async function fetchConversationFiles(
  conversationId: string,
): Promise<Array<{ id: string; url: string; fileName: string; mimeType: string; fileSizeBytes: number; createdAt: string }>> {
  const supabase = requireSupabase();
  const { data: msgRows, error: msgError } = await supabase
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(200);

  if (msgError || !msgRows || msgRows.length === 0) return [];
  const msgIds = msgRows.map((m) => m.id);

  const { data: atts, error: attError } = await supabase
    .from('message_attachments')
    .select('id, storage_path, file_name, mime_type, file_size_bytes, created_at')
    .in('message_id', msgIds)
    .order('created_at', { ascending: false });

  if (attError) return [];
  return (atts || []).map((a) => ({
    id: a.id,
    url: a.storage_path,
    fileName: a.file_name,
    mimeType: a.mime_type,
    fileSizeBytes: a.file_size_bytes,
    createdAt: a.created_at,
  }));
}

export async function markConversationRead(conversationId: string, userId: string): Promise<void> {
  const supabase = requireSupabase();
  const rpcRes = await supabase.rpc('mark_conversation_read_tx', {
    p_conversation_id: conversationId,
  });
  if (rpcRes.error) {
    await supabase
      .from('conversation_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', conversationId)
      .eq('user_id', userId);
  }
}

export async function toggleMessageReaction(messageId: string, emoji: string): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  const cleanEmoji = emoji.trim().slice(0, 16);
  if (!cleanEmoji) return;

  const { data: existing } = await supabase
    .from('message_reactions')
    .select('id')
    .eq('message_id', messageId)
    .eq('user_id', authUser.id)
    .eq('emoji', cleanEmoji)
    .maybeSingle();

  if (existing?.id) {
    const { error } = await supabase
      .from('message_reactions')
      .delete()
      .eq('id', existing.id)
      .eq('user_id', authUser.id);
    if (error) throw new Error(error.message || 'Não foi possível remover a reação.');
  } else {
    const { error } = await supabase.from('message_reactions').insert({
      message_id: messageId,
      user_id: authUser.id,
      emoji: cleanEmoji,
    });
    if (error) throw new Error(error.message || 'Não foi possível adicionar a reação.');
  }
}

export async function sendMessage(payload: {
  conversationId: string;
  senderId?: string;
  messageType: Message['messageType'];
  body: string;
  encryptedPayload?: string | null;
  replyToMessageId?: string | null;
  forwardedFromMessageId?: string | null;
  attachment?: {
    blob: Blob;
    fileName: string;
    mimeType: string;
    durationMs?: number | null;
  };
}): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  const verifiedSenderId = authUser.id;

  const { data: msgRow, error: msgError } = await supabase
    .from('messages')
    .insert({
      conversation_id: payload.conversationId,
      sender_id: verifiedSenderId,
      message_type: payload.messageType,
      body: payload.body,
      encrypted_payload: payload.encryptedPayload || null,
      reply_to_message_id: payload.replyToMessageId || null,
      forwarded_from_message_id: payload.forwardedFromMessageId || null,
    })
    .select('id')
    .single();

  if (msgError || !msgRow) {
    throw new Error(msgError?.message || 'Não foi possível enviar a mensagem.');
  }

  if (payload.attachment) {
    const { blob, fileName, mimeType, durationMs } = payload.attachment;
    if (blob.size > 50 * 1024 * 1024) {
      await supabase
        .from('messages')
        .update({ deleted_at: new Date().toISOString(), body: '' })
        .eq('id', msgRow.id);
      throw new Error('O ficheiro excede o limite de 50 MB.');
    }
    const safeExt = extensionFromMime(mimeType, fileName);
    const objectPath = `${payload.conversationId}/${verifiedSenderId}/${crypto.randomUUID()}.${safeExt}`;

    const { error: uploadError } = await supabase.storage
      .from('tobe-chat-media')
      .upload(objectPath, blob, { contentType: mimeType, upsert: false });

    if (uploadError) {
      await supabase
        .from('messages')
        .update({ deleted_at: new Date().toISOString(), body: '' })
        .eq('id', msgRow.id);
      throw new Error(uploadError.message || 'Falha no carregamento do anexo.');
    }

    const storageRef = `tobe-chat-media/${objectPath}`;
    const { error: attError } = await supabase.from('message_attachments').insert({
      message_id: msgRow.id,
      uploader_id: verifiedSenderId,
      storage_path: storageRef,
      file_name: fileName.slice(0, 180),
      mime_type: mimeType,
      file_size_bytes: blob.size,
      duration_ms: durationMs ?? null,
    });

    if (attError) {
      await removeStorageRef(storageRef);
      await supabase
        .from('messages')
        .update({ deleted_at: new Date().toISOString(), body: '' })
        .eq('id', msgRow.id);
      throw new Error(attError.message || 'Falha ao registar anexo da mensagem.');
    }
  }
}

export async function editMessage(
  messageId: string,
  senderId: string,
  body: string,
): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  if (senderId && senderId !== authUser.id) {
    throw new Error('Sem permissão para editar mensagem de outro utilizador.');
  }
  const { error } = await supabase
    .from('messages')
    .update({ body, edited_at: new Date().toISOString() })
    .eq('id', messageId)
    .eq('sender_id', authUser.id);
  if (error) throw new Error(error.message || 'Não foi possível editar a mensagem.');
}

export async function softDeleteMessage(messageId: string, senderId: string): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  if (senderId && senderId !== authUser.id) {
    throw new Error('Sem permissão para eliminar mensagem de outro utilizador.');
  }
  const { error } = await supabase
    .from('messages')
    .update({
      deleted_at: new Date().toISOString(),
      body: '',
      encrypted_payload: null,
    })
    .eq('id', messageId)
    .eq('sender_id', authUser.id);
  if (error) throw new Error(error.message || 'Não foi possível eliminar a mensagem.');
}

export async function togglePinMessage(
  messageId: string,
  senderId: string,
  currentlyPinned: boolean,
): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  if (senderId && senderId !== authUser.id) {
    throw new Error('Sem permissão para fixar mensagem.');
  }
  const { error } = await supabase
    .from('messages')
    .update({ is_pinned: !currentlyPinned })
    .eq('id', messageId)
    .eq('sender_id', authUser.id);
  if (error) throw new Error(error.message || 'Não foi possível atualizar a fixação da mensagem.');
}

// ---------------------------------------------------------------------------
// Private Groups (groups, group_members, group_invitations, tobe-group-media)
// ---------------------------------------------------------------------------
export async function fetchMyGroups(): Promise<GroupItem[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_my_groups');
  if (error) throw new Error(error.message || 'Erro ao carregar grupos privados.');

  return ((data || []) as Array<{
    id: string;
    conversation_id: string;
    name: string;
    description: string;
    avatar_url: string | null;
    category: GroupItem['category'];
    require_admin_approval: boolean;
    my_role: GroupItem['myRole'];
    my_status: GroupItem['myStatus'];
    is_muted: boolean;
    member_count: number;
    created_at: string;
  }>).map((g) => ({
    id: g.id,
    conversationId: g.conversation_id,
    name: g.name,
    description: g.description || '',
    avatarUrl: g.avatar_url ?? null,
    category: g.category,
    requireAdminApproval: Boolean(g.require_admin_approval),
    myRole: g.my_role,
    myStatus: g.my_status,
    isMuted: Boolean(g.is_muted),
    memberCount: Number(g.member_count || 1),
    createdAt: g.created_at,
  }));
}

export async function fetchGroupMembers(groupId: string): Promise<GroupMember[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_group_members', {
    p_group_id: groupId,
  });
  if (error) throw new Error(error.message || 'Erro ao carregar membros do grupo.');

  return ((data || []) as Array<{
    user_id: string;
    role: GroupMember['role'];
    status: GroupMember['status'];
    joined_at: string;
    full_name: string;
    username: string;
    avatar_url: string | null;
  }>).map((m) => ({
    userId: m.user_id,
    role: m.role,
    status: m.status,
    joinedAt: m.joined_at,
    fullName: m.full_name,
    username: m.username,
    avatarUrl: m.avatar_url ?? null,
  }));
}

export async function fetchMyGroupInvitations(): Promise<GroupInvitationItem[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_my_group_invitations');
  if (error) throw new Error(error.message || 'Erro ao carregar convites para grupos.');

  return ((data || []) as Array<{
    id: string;
    group_id: string;
    group_name: string;
    group_description: string;
    group_avatar_url: string | null;
    group_category: GroupItem['category'];
    inviter_id: string;
    inviter_name: string;
    inviter_username: string;
    inviter_avatar_url: string | null;
    status: GroupInvitationItem['status'];
    expires_at: string;
    created_at: string;
  }>).map((gi) => ({
    id: gi.id,
    groupId: gi.group_id,
    groupName: gi.group_name,
    groupDescription: gi.group_description || '',
    groupAvatarUrl: gi.group_avatar_url ?? null,
    groupCategory: gi.group_category,
    inviterId: gi.inviter_id,
    inviterName: gi.inviter_name,
    inviterUsername: gi.inviter_username,
    inviterAvatarUrl: gi.inviter_avatar_url ?? null,
    status: gi.status,
    expiresAt: gi.expires_at,
    createdAt: gi.created_at,
  }));
}

async function uploadGroupAvatarFile(groupId: string, uploaderId: string, file: File): Promise<string> {
  const supabase = requireSupabase();
  const mimeType = file.type || 'image/png';
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
    throw new Error('Selecione uma imagem JPEG, PNG ou WebP para o grupo.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('A fotografia do grupo deve ter no máximo 5 MB.');
  }
  const ext = extensionFromMime(mimeType, file.name);
  const objectPath = `${groupId}/${uploaderId}/avatar-${Date.now()}.${ext}`;

  const { error } = await supabase.storage
    .from('tobe-group-media')
    .upload(objectPath, file, { contentType: mimeType, upsert: false });

  if (error) {
    throw new Error(error.message || 'Erro ao carregar fotografia do grupo.');
  }
  return `tobe-group-media/${objectPath}`;
}

export async function createGroup(payload: {
  name: string;
  description?: string;
  category?: GroupItem['category'];
  requireAdminApproval?: boolean;
  memberIds?: string[];
  avatarFile?: File | null;
}): Promise<{ groupId: string; conversationId: string }> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();

  const { data, error } = await supabase.rpc('create_group_tx', {
    p_name: payload.name.trim(),
    p_description: (payload.description || '').trim(),
    p_category: payload.category || 'friends',
    p_require_admin_approval: payload.requireAdminApproval ?? true,
    p_member_ids: payload.memberIds || [],
    p_avatar_url: null,
  });

  if (error) throw new Error(error.message || 'Não foi possível criar o grupo.');
  const row = (Array.isArray(data) ? data[0] : data) as
    | { group_id: string; conversation_id: string }
    | undefined;
  if (!row?.group_id || !row?.conversation_id) {
    throw new Error('Resposta inválida ao criar grupo.');
  }

  if (payload.avatarFile) {
    const uploadedRef = await uploadGroupAvatarFile(row.group_id, authUser.id, payload.avatarFile);
    const { error: updErr } = await supabase.rpc('update_group_tx', {
      p_group_id: row.group_id,
      p_avatar_url: uploadedRef,
    });
    if (updErr) {
      await removeStorageRef(uploadedRef);
      throw new Error(updErr.message || 'Grupo criado, mas falhou ao associar fotografia.');
    }
  }

  return { groupId: row.group_id, conversationId: row.conversation_id };
}

export async function updateGroup(
  groupId: string,
  patch: {
    name?: string;
    description?: string;
    category?: GroupItem['category'];
    requireAdminApproval?: boolean;
    avatarFile?: File | null;
    clearAvatar?: boolean;
    previousAvatarUrl?: string | null;
  },
): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();

  let newAvatarRef: string | null = null;
  if (patch.avatarFile) {
    newAvatarRef = await uploadGroupAvatarFile(groupId, authUser.id, patch.avatarFile);
  }

  const { error } = await supabase.rpc('update_group_tx', {
    p_group_id: groupId,
    p_name: patch.name !== undefined ? patch.name.trim() : null,
    p_description: patch.description !== undefined ? patch.description.trim() : null,
    p_category: patch.category ?? null,
    p_avatar_url: newAvatarRef,
    p_clear_avatar: Boolean(patch.clearAvatar),
    p_require_admin_approval: patch.requireAdminApproval ?? null,
  });

  if (error) {
    if (newAvatarRef) await removeStorageRef(newAvatarRef);
    throw new Error(error.message || 'Não foi possível atualizar o grupo.');
  }

  if ((newAvatarRef || patch.clearAvatar) && patch.previousAvatarUrl && patch.previousAvatarUrl !== newAvatarRef) {
    await removeStorageRef(patch.previousAvatarUrl);
  }
}

export async function inviteToGroup(groupId: string, inviteeId: string): Promise<string> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('invite_to_group_tx', {
    p_group_id: groupId,
    p_invitee_id: inviteeId,
  });
  if (error) throw new Error(error.message || 'Não foi possível enviar o convite para o grupo.');
  return String(data);
}

export async function respondGroupInvitation(
  invitationId: string,
  accept: boolean,
): Promise<'accepted' | 'rejected'> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('respond_group_invitation_tx', {
    p_invitation_id: invitationId,
    p_accept: accept,
  });
  if (error) throw new Error(error.message || 'Não foi possível responder ao convite do grupo.');
  return (data as 'accepted' | 'rejected') || (accept ? 'accepted' : 'rejected');
}

export async function updateGroupMemberRole(
  groupId: string,
  targetUserId: string,
  role: 'admin' | 'member',
): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('update_group_member_role_tx', {
    p_group_id: groupId,
    p_target_user_id: targetUserId,
    p_role: role,
  });
  if (error) throw new Error(error.message || 'Não foi possível atualizar o cargo do membro.');
}

export async function removeGroupMember(groupId: string, targetUserId: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('remove_or_leave_group_tx', {
    p_group_id: groupId,
    p_target_user_id: targetUserId,
  });
  if (error) throw new Error(error.message || 'Não foi possível remover o membro.');
}

export async function leaveGroup(groupId: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('remove_or_leave_group_tx', {
    p_group_id: groupId,
    p_target_user_id: null,
  });
  if (error) throw new Error(error.message || 'Não foi possível sair do grupo.');
}

export async function closeGroup(groupId: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('close_group_tx', {
    p_group_id: groupId,
  });
  if (error) throw new Error(error.message || 'Não foi possível encerrar o grupo.');
}

export async function setGroupMuted(groupId: string, muted: boolean): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('set_group_muted_tx', {
    p_group_id: groupId,
    p_muted: muted,
  });
  if (error) throw new Error(error.message || 'Não foi possível atualizar o silêncio do grupo.');
}

// ---------------------------------------------------------------------------
// 24h Ephemeral Statuses (statuses, status_views, tobe-status-media)
// ---------------------------------------------------------------------------
export async function fetchStatusesFeed(userId: string): Promise<StatusItem[]> {
  const supabase = requireSupabase();
  const nowIso = new Date().toISOString();

  const { data: statusRows, error } = await supabase
    .from('statuses')
    .select(
      'id, user_id, media_type, content, media_path, background_color, privacy_mode, allowed_contact_ids, excluded_contact_ids, expires_at, created_at',
    )
    .gt('expires_at', nowIso)
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) throw new Error(error.message || 'Erro ao carregar estados.');
  if (!statusRows || statusRows.length === 0) return [];

  const statusIds = statusRows.map((s) => s.id);
  const authorIds = Array.from(new Set(statusRows.map((s) => s.user_id)));

  const [authorsRes, viewsRes] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, full_name, username, avatar_url')
      .in('id', authorIds),
    supabase
      .from('status_views')
      .select('status_id, viewer_id, reaction, viewed_at')
      .in('status_id', statusIds)
      .order('viewed_at', { ascending: false }),
  ]);

  const viewerIds = Array.from(new Set((viewsRes.data || []).map((v) => v.viewer_id)));
  const viewerProfilesRes =
    viewerIds.length > 0
      ? await supabase
          .from('profiles')
          .select('id, full_name, username, avatar_url')
          .in('id', viewerIds)
      : { data: [] };

  const profileMap = new Map<
    string,
    { id: string; full_name: string; username: string; avatar_url: string | null }
  >();
  for (const p of authorsRes.data || []) profileMap.set(p.id, p);
  for (const p of viewerProfilesRes.data || []) profileMap.set(p.id, p);

  const viewsByStatus = new Map<string, StatusItem['views']>();
  for (const v of viewsRes.data || []) {
    const vp = profileMap.get(v.viewer_id);
    const list = viewsByStatus.get(v.status_id) || [];
    list.push({
      viewerId: v.viewer_id,
      fullName: vp?.full_name || 'Contacto',
      username: vp?.username || 'contacto',
      avatarUrl: vp?.avatar_url ?? null,
      reaction: v.reaction ?? null,
      viewedAt: v.viewed_at,
    });
    viewsByStatus.set(v.status_id, list);
  }

  return statusRows.map((s) => {
    const author = profileMap.get(s.user_id);
    const statusViews = viewsByStatus.get(s.id) || [];
    const myView = statusViews.find((v) => v.viewerId === userId);
    return {
      id: s.id,
      userId: s.user_id,
      authorName: author?.full_name || 'Contacto',
      authorUsername: author?.username || 'contacto',
      authorAvatar: author?.avatar_url ?? null,
      mediaType: s.media_type as StatusItem['mediaType'],
      content: s.content || '',
      mediaUrl: s.media_path ?? null,
      backgroundColor: s.background_color || '#087E8B',
      privacyMode: s.privacy_mode as StatusItem['privacyMode'],
      allowedContactIds: s.allowed_contact_ids || [],
      excludedContactIds: s.excluded_contact_ids || [],
      expiresAt: s.expires_at,
      createdAt: s.created_at,
      viewsCount: statusViews.length,
      isViewedByMe: Boolean(myView),
      myReaction: myView?.reaction ?? null,
      views: statusViews,
    };
  });
}

export async function createStatus(payload: {
  mediaType: 'text' | 'image' | 'video';
  content: string;
  file?: File | null;
  backgroundColor?: string;
  privacyMode: 'all_contacts' | 'selected_contacts' | 'exclude_contacts';
  allowedContactIds?: string[];
  excludedContactIds?: string[];
}): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  const cleanContent = payload.content.trim().slice(0, 700);

  if (payload.mediaType === 'text' && !cleanContent) {
    throw new Error('Escreva uma mensagem para publicar um estado de texto.');
  }
  if (payload.mediaType !== 'text' && !payload.file) {
    throw new Error('Selecione uma imagem ou vídeo para publicar.');
  }

  let uploadedRef: string | null = null;
  if (payload.file) {
    const mimeType = payload.file.type;
    const allowedMimes =
      payload.mediaType === 'image'
        ? ['image/jpeg', 'image/png', 'image/webp']
        : ['video/mp4', 'video/webm'];
    if (!allowedMimes.includes(mimeType)) {
      throw new Error(
        payload.mediaType === 'image'
          ? 'Selecione uma imagem JPEG, PNG ou WebP.'
          : 'Selecione um vídeo MP4 ou WebM.',
      );
    }
    if (payload.file.size > 20 * 1024 * 1024) {
      throw new Error('O ficheiro de estado deve ter no máximo 20 MB.');
    }

    const ext = extensionFromMime(mimeType, payload.file.name);
    const objectPath = `${authUser.id}/${crypto.randomUUID()}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from('tobe-status-media')
      .upload(objectPath, payload.file, { contentType: mimeType, upsert: false });
    if (uploadError) {
      throw new Error(uploadError.message || 'Falha no carregamento do estado.');
    }
    uploadedRef = `tobe-status-media/${objectPath}`;
  }

  const { error } = await supabase.from('statuses').insert({
    user_id: authUser.id,
    media_type: payload.mediaType,
    content: cleanContent,
    media_path: uploadedRef,
    background_color: payload.backgroundColor || '#087E8B',
    privacy_mode: payload.privacyMode,
    allowed_contact_ids: payload.privacyMode === 'selected_contacts' ? payload.allowedContactIds || [] : [],
    excluded_contact_ids: payload.privacyMode === 'exclude_contacts' ? payload.excludedContactIds || [] : [],
  });

  if (error) {
    if (uploadedRef) await removeStorageRef(uploadedRef);
    throw new Error(error.message || 'Não foi possível publicar o estado.');
  }
}

export async function recordStatusView(statusId: string, reaction?: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('record_status_view_tx', {
    p_status_id: statusId,
    p_reaction: reaction ?? null,
  });
  if (error) throw new Error(error.message || 'Não foi possível registar visualização.');
}

export async function deleteStatus(statusId: string, mediaPath?: string | null): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  const { error } = await supabase
    .from('statuses')
    .delete()
    .eq('id', statusId)
    .eq('user_id', authUser.id);
  if (error) throw new Error(error.message || 'Não foi possível eliminar o estado.');
  if (mediaPath) {
    await removeStorageRef(mediaPath);
  }
}

export async function cleanupExpiredStatuses(): Promise<number> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('cleanup_expired_statuses_tx');
  if (error) return 0;
  const rows = (data || []) as Array<{ deleted_media_path: string | null }>;
  await Promise.all(rows.map((r) => removeStorageRef(r.deleted_media_path)));
  return rows.length;
}

// ---------------------------------------------------------------------------
// Notifications (TAREFA 4 & Global Integration)
// ---------------------------------------------------------------------------
export async function fetchNotifications(userId: string): Promise<NotificationItem[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('notifications')
    .select('id, kind, title, body, reference_id, is_read, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(40);

  if (error) throw new Error(error.message || 'Erro ao carregar notificações.');
  return (data || []).map((n) => ({
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body || '',
    referenceId: n.reference_id,
    isRead: Boolean(n.is_read),
    createdAt: n.created_at,
  }));
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  const supabase = requireSupabase();
  const authUser = await requireAuthenticatedUser();
  const rpcRes = await supabase.rpc('mark_notifications_read_tx', {
    p_notification_ids: [notificationId],
  });
  if (rpcRes.error) {
    await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('id', notificationId)
      .eq('user_id', authUser.id);
  }
}

export async function markAllNotificationsRead(userId: string): Promise<void> {
  const supabase = requireSupabase();
  const rpcRes = await supabase.rpc('mark_notifications_read_tx', {
    p_notification_ids: null,
  });
  if (rpcRes.error) {
    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', userId)
      .eq('is_read', false);
    if (error) throw new Error(error.message || 'Erro ao atualizar notificações.');
  }
}
