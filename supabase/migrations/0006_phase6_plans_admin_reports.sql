-- TOBE Migration 0006: Plans, Subscriptions, and Reports (Phase 6)

-- 20. plans
CREATE TABLE IF NOT EXISTS public.plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE CHECK (code IN ('FREE', 'PREMIUM', 'FAMILY', 'SCHOOL')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  monthly_price_cents INTEGER NOT NULL CHECK (monthly_price_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  storage_limit_mb INTEGER NOT NULL CHECK (storage_limit_mb > 0),
  max_groups INTEGER NOT NULL CHECK (max_groups > 0),
  max_file_size_mb INTEGER NOT NULL CHECK (max_file_size_mb > 0),
  features JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.plans (code, name, description, monthly_price_cents, currency, storage_limit_mb, max_groups, max_file_size_mb, features)
VALUES
  ('FREE', 'TOBE Free', 'Comunicação privada essencial para uso diário.', 0, 'USD', 512, 5, 15, '["Mensagens em tempo real","Convites com aprovação mútua","Até 5 grupos privados","512 MB de armazenamento"]'::jsonb),
  ('PREMIUM', 'TOBE Premium', 'Mais espaço, grupos ilimitados e personalização avançada.', 299, 'USD', 20480, 100, 100, '["20 GB de armazenamento privado","Até 100 grupos","Ficheiros até 100 MB","Personalização avançada"]'::jsonb),
  ('FAMILY', 'TOBE Family', 'Espaço familiar seguro com gestão de membros e controlo parental.', 599, 'USD', 102400, 100, 100, '["Espaço familiar dedicado","Até 6 membros","100 GB partilhados","Controlo parental integrado"]'::jsonb),
  ('SCHOOL', 'TOBE School', 'Comunicação institucional entre professores, alunos e encarregados.', 1999, 'USD', 512000, 1000, 250, '["Espaços escolares verificados","Grupos por turma e disciplina","Comunicados institucionais","Gestão de permissões"]'::jsonb)
ON CONFLICT (code) DO NOTHING;

-- 19. subscriptions
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES public.plans(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL DEFAULT 'none' CHECK (provider IN ('none', 'stripe', 'manual')),
  provider_subscription_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trialing', 'past_due', 'canceled')),
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  current_period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON public.subscriptions(user_id, status);

-- 26. reports
CREATE TABLE IF NOT EXISTS public.reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reported_user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  reported_group_id UUID REFERENCES public.groups(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 1000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
