import React from 'react';
import { Shield } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';

export const AdminPage: React.FC = () => {
  const { user } = useAuth();

  if (!user?.isPlatformAdmin) {
    return (
      <div className="max-w-4xl mx-auto px-4 md:px-8 py-8">
        <div className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] text-sm text-[#748486]">
          Acesso restrito a administradores da plataforma.
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Painel Administrativo TOBE</h1>
        <p className="text-sm text-[#748486] mt-1">
          Métricas agregadas, moderação e planos via Supabase Edge Functions com validação de administrador.
        </p>
      </div>

      <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-3">
        <Shield className="w-7 h-7 text-[#087E8B] dark:text-[#42B8B0]" />
        <h2 className="font-display text-base font-semibold">
          Painel administrativo aguarda Edge Functions e migração de planos/denúncias
        </h2>
        <p className="text-xs text-[#748486] leading-relaxed max-w-xl">
          Por segurança, operações administrativas não são executadas diretamente com a chave pública no navegador. Requerem as tabelas{' '}
          <span className="font-mono-nums">plans</span>, <span className="font-mono-nums">subscriptions</span> e{' '}
          <span className="font-mono-nums">reports</span> e Edge Functions autenticadas no Supabase.
        </p>
      </div>
    </div>
  );
};
