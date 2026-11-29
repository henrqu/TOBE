-- TOBE Migration 0007: Hardened Row Level Security (RLS) Policies & Recursion-Safe Helpers
-- Enforces strict user isolation, zero public directory, mutual approval, and block enforcement.

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.statuses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.status_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schools ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.family_spaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.family_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;

-- Security-definer helpers with pinned search_path (prevents RLS infinite recursion)
CREATE OR REPLACE FUNCTION public.is_blocked_between(user_a UUID, user_b UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.blocked_users
    WHERE (blocker_id = user_a AND blocked_id = user_b)
       OR (blocker_id = user_b AND blocked_id = user_a)
  );
$$;

CREATE OR REPLACE FUNCTION public.are_contacts(user_a UUID, user_b UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.contacts
    WHERE user_id = user_a AND contact_user_id = user_b
  ) AND EXISTS (
    SELECT 1 FROM public.contacts
    WHERE user_id = user_b AND contact_user_id = user_a
  );
$$;

CREATE OR REPLACE FUNCTION public.is_conversation_member(p_conversation_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.conversation_members
    WHERE conversation_id = p_conversation_id AND user_id = p_user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.shares_conversation(user_a UUID, user_b UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.conversation_members cm1
    JOIN public.conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
    WHERE cm1.user_id = user_a AND cm2.user_id = user_b
  );
$$;

-- Profiles: NO public search! Visible ONLY to self, accepted contacts, or shared conversation members.
DROP POLICY IF EXISTS "profiles_select_authorized" ON public.profiles;
CREATE POLICY "profiles_select_authorized" ON public.profiles
  FOR SELECT USING (
    id = auth.uid()
    OR public.are_contacts(auth.uid(), id)
    OR public.shares_conversation(auth.uid(), id)
  );

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own" ON public.profiles
  FOR INSERT WITH CHECK (id = auth.uid() AND is_platform_admin = FALSE AND is_suspended = FALSE);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND is_platform_admin = (SELECT p.is_platform_admin FROM public.profiles p WHERE p.id = auth.uid())
    AND is_suspended = (SELECT p.is_suspended FROM public.profiles p WHERE p.id = auth.uid())
  );

-- User Settings: strictly private to owner
DROP POLICY IF EXISTS "user_settings_owner_all" ON public.user_settings;
CREATE POLICY "user_settings_owner_all" ON public.user_settings
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- Invitations: creator can read/create/revoke own invites
DROP POLICY IF EXISTS "invitations_creator_all" ON public.invitations;
CREATE POLICY "invitations_creator_all" ON public.invitations
  FOR ALL USING (creator_id = auth.uid()) WITH CHECK (creator_id = auth.uid());

-- Contact Requests: visible only to initiator or recipient (mutations handled via SECURITY DEFINER RPCs)
DROP POLICY IF EXISTS "contact_requests_participants_select" ON public.contact_requests;
CREATE POLICY "contact_requests_participants_select" ON public.contact_requests
  FOR SELECT USING (initiator_id = auth.uid() OR recipient_id = auth.uid());

-- Contacts: strictly private to owner (created/removed via mutual approval & block RPCs)
DROP POLICY IF EXISTS "contacts_owner_select" ON public.contacts;
CREATE POLICY "contacts_owner_select" ON public.contacts
  FOR SELECT USING (user_id = auth.uid());

-- Blocked Users: strictly private to blocker
DROP POLICY IF EXISTS "blocked_users_owner_all" ON public.blocked_users;
CREATE POLICY "blocked_users_owner_all" ON public.blocked_users
  FOR ALL USING (blocker_id = auth.uid()) WITH CHECK (blocker_id = auth.uid());

-- Conversations & Members: strictly participants only via recursion-safe helper
DROP POLICY IF EXISTS "conversations_member_select" ON public.conversations;
CREATE POLICY "conversations_member_select" ON public.conversations
  FOR SELECT USING (public.is_conversation_member(id, auth.uid()));

DROP POLICY IF EXISTS "conversation_members_select" ON public.conversation_members;
CREATE POLICY "conversation_members_select" ON public.conversation_members
  FOR SELECT USING (public.is_conversation_member(conversation_id, auth.uid()));

DROP POLICY IF EXISTS "conversation_members_update_own" ON public.conversation_members;
CREATE POLICY "conversation_members_update_own" ON public.conversation_members
  FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- Messages: strictly participants, and sender cannot send if blocked in direct chat
DROP POLICY IF EXISTS "messages_participant_select" ON public.messages;
CREATE POLICY "messages_participant_select" ON public.messages
  FOR SELECT USING (public.is_conversation_member(conversation_id, auth.uid()));

DROP POLICY IF EXISTS "messages_participant_insert" ON public.messages;
CREATE POLICY "messages_participant_insert" ON public.messages
  FOR INSERT WITH CHECK (
    sender_id = auth.uid()
    AND public.is_conversation_member(conversation_id, auth.uid())
    AND NOT EXISTS (
      SELECT 1 FROM public.conversation_members cm_other
      JOIN public.conversations c ON c.id = cm_other.conversation_id
      WHERE cm_other.conversation_id = messages.conversation_id
        AND cm_other.user_id <> auth.uid()
        AND c.kind = 'direct'
        AND public.is_blocked_between(auth.uid(), cm_other.user_id)
    )
  );

DROP POLICY IF EXISTS "messages_sender_update" ON public.messages;
CREATE POLICY "messages_sender_update" ON public.messages
  FOR UPDATE USING (sender_id = auth.uid()) WITH CHECK (sender_id = auth.uid());

-- Attachments: strictly conversation participants
DROP POLICY IF EXISTS "attachments_participant_select" ON public.message_attachments;
CREATE POLICY "attachments_participant_select" ON public.message_attachments
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_attachments.message_id
        AND public.is_conversation_member(m.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "attachments_sender_insert" ON public.message_attachments;
CREATE POLICY "attachments_sender_insert" ON public.message_attachments
  FOR INSERT WITH CHECK (
    uploader_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_attachments.message_id
        AND m.sender_id = auth.uid()
        AND public.is_conversation_member(m.conversation_id, auth.uid())
    )
  );

-- Message Reactions
DROP POLICY IF EXISTS "reactions_participant_select" ON public.message_reactions;
CREATE POLICY "reactions_participant_select" ON public.message_reactions
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_reactions.message_id
        AND public.is_conversation_member(m.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "reactions_own_write" ON public.message_reactions;
CREATE POLICY "reactions_own_write" ON public.message_reactions
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_reactions.message_id
        AND public.is_conversation_member(m.conversation_id, auth.uid())
    )
  );

-- Message Receipts
DROP POLICY IF EXISTS "receipts_participant_select" ON public.message_receipts;
CREATE POLICY "receipts_participant_select" ON public.message_receipts
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_receipts.message_id
        AND public.is_conversation_member(m.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "receipts_own_write" ON public.message_receipts;
CREATE POLICY "receipts_own_write" ON public.message_receipts
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- Statuses: only owner or authorized non-blocked contacts per privacy_mode
DROP POLICY IF EXISTS "statuses_authorized_select" ON public.statuses;
CREATE POLICY "statuses_authorized_select" ON public.statuses
  FOR SELECT USING (
    user_id = auth.uid()
    OR (
      expires_at > NOW()
      AND public.are_contacts(auth.uid(), user_id)
      AND NOT public.is_blocked_between(auth.uid(), user_id)
      AND (
        privacy_mode = 'all_contacts'
        OR (privacy_mode = 'selected_contacts' AND auth.uid() = ANY(allowed_contact_ids))
        OR (privacy_mode = 'exclude_contacts' AND NOT (auth.uid() = ANY(excluded_contact_ids)))
      )
    )
  );

DROP POLICY IF EXISTS "statuses_owner_write" ON public.statuses;
CREATE POLICY "statuses_owner_write" ON public.statuses
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- Notifications: strictly owner
DROP POLICY IF EXISTS "notifications_owner_all" ON public.notifications;
CREATE POLICY "notifications_owner_all" ON public.notifications
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- Plans & Subscriptions
DROP POLICY IF EXISTS "plans_read_authenticated" ON public.plans;
CREATE POLICY "plans_read_authenticated" ON public.plans
  FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "subscriptions_owner_select" ON public.subscriptions;
CREATE POLICY "subscriptions_owner_select" ON public.subscriptions
  FOR SELECT USING (user_id = auth.uid());

-- Reports
DROP POLICY IF EXISTS "reports_insert_own" ON public.reports;
CREATE POLICY "reports_insert_own" ON public.reports
  FOR INSERT WITH CHECK (reporter_id = auth.uid());

DROP POLICY IF EXISTS "reports_select_own_or_admin" ON public.reports;
CREATE POLICY "reports_select_own_or_admin" ON public.reports
  FOR SELECT USING (
    reporter_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_platform_admin = TRUE)
  );
