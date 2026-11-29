import React from 'react';
import { CircleDot } from 'lucide-react';

export const StatusesPage: React.FC = () => {
  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Estados (24h)</h1>
        <p className="text-sm text-[#748486] mt-1">
          Partilhe momentos por 24 horas com controlo rigoroso de audiência entre contactos autorizados.
        </p>
      </div>

      <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-3">
        <CircleDot className="w-7 h-7 text-[#087E8B] dark:text-[#42B8B0]" />
        <h2 className="font-display text-base font-semibold">
          Funcionalidade pendente de migração de fase seguinte
        </h2>
        <p className="text-xs text-[#748486] leading-relaxed max-w-xl">
          Os estados temporários serão ativados após a criação das tabelas{' '}
          <span className="font-mono-nums">statuses</span> e{' '}
          <span className="font-mono-nums">status_views</span> no projeto Supabase.
        </p>
      </div>
    </div>
  );
};
