-- TOBE Migration 0002: Invitations, Mutual Contact Requests, Contacts, and Blocks (Phase 2)

-- 2. invitations (token stored ONLY as SHA-256 hex digest, never plaintext)
CREATE TABLE IF NOT EXISTS public.invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1 AND max_uses <= 10),
  uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invitations_creator ON public.invitations(creator_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invitations_expires ON public.invitations(expires_at);

-- 3. contact_requests (dual mutual approval state machine)
CREATE TABLE IF NOT EXISTS public.contact_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id UUID REFERENCES public.invitations(id) ON DELETE SET NULL,
  initiator_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'pending_recipient' CHECK (
    state IN ('pending_recipient', 'pending_initiator', 'accepted', 'rejected', 'blocked', 'revoked')
  ),
  recipient_responded_at TIMESTAMPTZ,
  initiator_responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT contact_requests_no_self CHECK (initiator_id <> recipient_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_contact_requests_pair
  ON public.contact_requests (LEAST(initiator_id, recipient_id), GREATEST(initiator_id, recipient_id))
  WHERE state IN ('pending_recipient', 'pending_initiator', 'accepted');

CREATE INDEX IF NOT EXISTS idx_contact_requests_recipient ON public.contact_requests(recipient_id, state);
CREATE INDEX IF NOT EXISTS idx_contact_requests_initiator ON public.contact_requests(initiator_id, state);

DROP TRIGGER IF EXISTS trg_contact_requests_updated_at ON public.contact_requests;
CREATE TRIGGER trg_contact_requests_updated_at
  BEFORE UPDATE ON public.contact_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. contacts (only established after dual approval)
CREATE TABLE IF NOT EXISTS public.contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  contact_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  nickname TEXT,
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT contacts_no_self CHECK (user_id <> contact_user_id),
  CONSTRAINT contacts_unique_pair UNIQUE (user_id, contact_user_id)
);

CREATE INDEX IF NOT EXISTS idx_contacts_user ON public.contacts(user_id);

-- 5. blocked_users
CREATE TABLE IF NOT EXISTS public.blocked_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT blocked_users_no_self CHECK (blocker_id <> blocked_id),
  CONSTRAINT blocked_users_unique_pair UNIQUE (blocker_id, blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_blocked_users_pair ON public.blocked_users(blocker_id, blocked_id);
