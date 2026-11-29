-- TOBE Migration 0009: Supabase Realtime Publication & Auth Profile Sync Trigger

-- 1. Automatic profile + user_settings + default FREE subscription creation on auth.users signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_username TEXT;
  v_full_name TEXT;
  v_free_plan_id UUID;
BEGIN
  v_username := lower(regexp_replace(
    COALESCE(NEW.raw_user_meta_data->>'username', 'user_' || substr(NEW.id::text, 1, 8)),
    '[^a-z0-9_]',
    '_',
    'g'
  ));
  IF char_length(v_username) < 3 THEN
    v_username := 'user_' || substr(NEW.id::text, 1, 8);
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE username = v_username) THEN
    v_username := substr(v_username, 1, 22) || '_' || substr(replace(NEW.id::text, '-', ''), 1, 6);
  END IF;

  v_full_name := COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''), v_username);

  INSERT INTO public.profiles (id, username, full_name, avatar_url)
  VALUES (NEW.id, v_username, substr(v_full_name, 1, 80), NEW.raw_user_meta_data->>'avatar_url')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_settings (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT id INTO v_free_plan_id FROM public.plans WHERE code = 'FREE' LIMIT 1;
  IF v_free_plan_id IS NOT NULL THEN
    INSERT INTO public.subscriptions (user_id, plan_id, provider, status)
    VALUES (NEW.id, v_free_plan_id, 'none', 'active')
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 2. Configure Supabase Realtime publication for live messaging, mutual invites, receipts, and notifications
ALTER TABLE public.messages REPLICA IDENTITY FULL;
ALTER TABLE public.message_receipts REPLICA IDENTITY FULL;
ALTER TABLE public.contact_requests REPLICA IDENTITY FULL;

DO $$
DECLARE
  t TEXT;
  realtime_tables TEXT[] := ARRAY[
    'contact_requests',
    'contacts',
    'conversations',
    'messages',
    'message_reactions',
    'message_receipts',
    'notifications'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH t IN ARRAY realtime_tables LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
      END IF;
    END LOOP;
  END IF;
END;
$$;
