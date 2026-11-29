import React from 'react';
import { Mic, Phone, PhoneOff, Video, VideoOff } from 'lucide-react';

export const CallsPage: React.FC = () => {
  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-8">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Chamadas de Voz e Vídeo</h1>
        <p className="text-sm text-[#748486] mt-1">
          Arquitetura preparada para WebRTC ponto a ponto com servidores STUN/TURN.
        </p>
      </div>

      <div className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-5">
        <div className="flex items-start gap-3">
          <Phone className="w-5 h-5 text-[#087E8B] dark:text-[#42B8B0] mt-0.5 shrink-0" />
          <div>
            <h2 className="font-display text-base font-semibold">
              Funcionalidade de chamadas aguarda infraestrutura TURN e sinalização
            </h2>
            <p className="text-sm text-[#748486] mt-1 leading-relaxed">
              Para ligar chamadas de voz e vídeo em produção na Vercel é necessária uma Edge Function para credenciais TURN temporárias e a tabela <span className="font-mono-nums">calls</span> no Supabase.
            </p>
          </div>
        </div>

        <div className="p-4 rounded-lg bg-white dark:bg-[#101C1E] border border-black/8 dark:border-white/8 space-y-2">
          <p className="text-xs font-semibold">Variáveis necessárias no servidor / Edge Function:</p>
          <p className="font-mono-nums text-xs text-[#748486]">
            TURN_SERVER_URL <span aria-hidden="true">·</span> TURN_USERNAME <span aria-hidden="true">·</span> TURN_CREDENTIAL
          </p>
        </div>

        <div className="pt-2 border-t border-black/8 dark:border-white/8">
          <p className="text-xs font-medium text-[#748486] mb-3">
            Controlos previstos para a interface de chamada WebRTC:
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs text-[#748486]">
            <div className="p-3 rounded-lg bg-white dark:bg-[#101C1E] border border-black/6 dark:border-white/8 flex items-center gap-2">
              <Mic className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />
              <span>Silenciar microfone</span>
            </div>
            <div className="p-3 rounded-lg bg-white dark:bg-[#101C1E] border border-black/6 dark:border-white/8 flex items-center gap-2">
              <Video className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />
              <span>Câmara ativa</span>
            </div>
            <div className="p-3 rounded-lg bg-white dark:bg-[#101C1E] border border-black/6 dark:border-white/8 flex items-center gap-2">
              <VideoOff className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />
              <span>Alternar câmara</span>
            </div>
            <div className="p-3 rounded-lg bg-white dark:bg-[#101C1E] border border-black/6 dark:border-white/8 flex items-center gap-2">
              <PhoneOff className="w-4 h-4 text-red-500" />
              <span>Terminar chamada</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
