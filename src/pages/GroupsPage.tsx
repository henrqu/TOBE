import React from 'react';
import { Users } from 'lucide-react';

export const GroupsPage: React.FC = () => {
  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Grupos Privados</h1>
        <p className="text-sm text-[#748486] mt-1">
          Família, amigos, turmas escolares e professores com admissão controlada por administradores.
        </p>
      </div>

      <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-3">
        <Users className="w-7 h-7 text-[#087E8B] dark:text-[#42B8B0]" />
        <h2 className="font-display text-base font-semibold">
          Funcionalidade pendente de migração de fase seguinte
        </h2>
        <p className="text-xs text-[#748486] leading-relaxed max-w-xl">
          Esta área será ativada após a aplicação das tabelas de grupos (<span className="font-mono-nums">groups</span>,{' '}
          <span className="font-mono-nums">group_members</span> e{' '}
          <span className="font-mono-nums">group_invitations</span>) e respetivas políticas RLS no Supabase.
        </p>
      </div>
    </div>
  );
};
