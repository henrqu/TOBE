export interface UserSettings {
  theme: 'light' | 'dark' | 'system';
  language: 'pt' | 'en' | 'es' | 'fr';
  showLastSeen: boolean;
  showReadReceipts: boolean;
  showOnlineStatus: boolean;
  allowGroupInvites: boolean;
  pushNotificationsEnabled: boolean;
}

export interface PlanSummary {
  code: 'FREE' | 'PREMIUM' | 'FAMILY' | 'SCHOOL';
  name: string;
  storageLimitMb: number;
  maxGroups: number;
  maxFileSizeMb: number;
}

export interface UserProfile {
  id: string;
  email: string;
  emailVerified: boolean;
  username: string;
  fullName: string;
  avatarUrl: string | null;
  bio: string;
  statusText: string;
  identityPublicKey: string | null;
  isPlatformAdmin: boolean;
  lastSeenAt: string;
  createdAt: string;
  settings: UserSettings;
  plan: PlanSummary;
}

export interface SessionInfo {
  id: string;
  userAgent: string;
  ipAddress: string;
  lastActiveAt: string;
  createdAt: string;
  isCurrent: boolean;
}

export interface Invitation {
  id: string;
  token?: string;
  label: string;
  maxUses: number;
  usesCount: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface ContactRequest {
  id: string;
  initiatorId: string;
  recipientId: string;
  state: 'pending_recipient' | 'pending_initiator' | 'accepted' | 'rejected' | 'blocked' | 'revoked';
  direction: 'incoming' | 'outgoing';
  createdAt: string;
  updatedAt: string;
  peer: {
    id: string;
    fullName: string;
    username: string;
    avatarUrl: string | null;
  };
}

export interface Contact {
  id: string;
  username: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  bio: string;
  statusText: string;
  identityPublicKey: string | null;
  isFavorite: boolean;
  online: boolean;
  lastSeenAt: string | null;
  connectedAt: string;
}

export interface BlockedUser {
  userId: string;
  fullName: string;
  username: string;
  avatarUrl: string | null;
  reason: string;
  blockedAt: string;
}

export interface Conversation {
  id: string;
  kind: 'direct' | 'group';
  isMuted: boolean;
  isArchived?: boolean;
  isBlocked: boolean;
  lastMessageAt: string | null;
  unreadCount: number;
  memberCount: number;
  peer: {
    id: string;
    username: string;
    fullName: string;
    avatarUrl: string | null;
    statusText: string;
    identityPublicKey: string | null;
    online: boolean;
    lastSeenAt: string | null;
  } | null;
  group: {
    id: string;
    name: string;
    description: string;
    avatarUrl: string | null;
    category: string;
  } | null;
  lastMessage: {
    id: string;
    senderId: string;
    messageType: string;
    body: string;
    createdAt: string;
  } | null;
}

export interface MessageAttachment {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationMs: number | null;
}

export interface MessageReaction {
  emoji: string;
  user_id: string;
}

export interface MessageReceipt {
  user_id: string;
  status: 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
  read_at: string | null;
}

export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  senderUsername: string;
  senderAvatar: string | null;
  messageType: 'text' | 'image' | 'video' | 'audio' | 'voice' | 'document' | 'system';
  body: string;
  encryptedPayload: string | null;
  replyToMessageId: string | null;
  forwardedFromMessageId: string | null;
  isPinned: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  attachments: MessageAttachment[];
  reactions: MessageReaction[];
  receipts: MessageReceipt[];
}

export interface GroupItem {
  id: string;
  conversationId: string;
  name: string;
  description: string;
  avatarUrl: string | null;
  category: 'family' | 'friends' | 'school_class' | 'teachers' | 'guardians' | 'general';
  requireAdminApproval: boolean;
  myRole: 'owner' | 'admin' | 'member';
  myStatus: 'active' | 'pending_approval' | 'removed';
  isMuted: boolean;
  memberCount: number;
  createdAt: string;
}

export interface GroupMember {
  userId: string;
  role: 'owner' | 'admin' | 'member';
  status: 'active' | 'pending_approval';
  joinedAt: string;
  fullName: string;
  username: string;
  avatarUrl: string | null;
}

export interface GroupInvitationItem {
  id: string;
  groupId: string;
  groupName: string;
  groupDescription: string;
  groupAvatarUrl: string | null;
  groupCategory: GroupItem['category'];
  inviterId: string;
  inviterName: string;
  inviterUsername: string;
  inviterAvatarUrl: string | null;
  status: 'pending' | 'accepted' | 'rejected' | 'revoked' | 'expired';
  expiresAt: string;
  createdAt: string;
}

export interface StatusItem {
  id: string;
  userId: string;
  authorName: string;
  authorUsername: string;
  authorAvatar: string | null;
  mediaType: 'text' | 'image' | 'video';
  content: string;
  mediaUrl: string | null;
  backgroundColor: string;
  privacyMode: 'all_contacts' | 'selected_contacts' | 'exclude_contacts';
  allowedContactIds?: string[];
  excludedContactIds?: string[];
  expiresAt: string;
  createdAt: string;
  viewsCount: number;
  isViewedByMe?: boolean;
  myReaction?: string | null;
  views: Array<{
    viewerId: string;
    fullName: string;
    username: string;
    avatarUrl?: string | null;
    reaction: string | null;
    viewedAt: string;
  }>;
}

export interface NotificationItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  referenceId: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface PlanCatalogItem {
  id: string;
  code: 'FREE' | 'PREMIUM' | 'FAMILY' | 'SCHOOL';
  name: string;
  description: string;
  monthlyPriceCents: number;
  currency: string;
  storageLimitMb: number;
  maxGroups: number;
  maxFileSizeMb: number;
  features: string[];
}

export interface AppConfigStatus {
  supabaseConfigured: boolean;
  smtpConfigured: boolean;
  oauthConfigured: boolean;
  webrtcTurnConfigured: boolean;
  stripeConfigured: boolean;
  webPushConfigured: boolean;
}
