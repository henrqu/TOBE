import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Mic, Phone, PhoneOff, Video, VideoOff } from 'lucide-react';
import { apiRequest } from '../services/apiClient';

interface CallInfraStatus {
  available: boolean;
  stunConfigured: boolean;
  turnConfigured: boolean;
  message: string;
}

export const CallsPage: React.FC = () => {
  const { data: status, isLoading } = useQuery({
    queryKey: ['calls-status'],
    queryFn: () => apiRequest<CallInfraStatus>('/api/calls/status'),
  });

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-8">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Chamadas de Voz e Vídeo</h1>
        <p className="text-sm text-[#748486] mt-1">
          Arquitetura preparada para WebRTC ponto a ponto com servidores STUN/TURN.
        </p>
      </div>

      {isLoading ? (
        <p className="text-sm text-[#748486]">A verificar infraestrutura de chamadas...</p>
      ) : (
        <div className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-5">
          <div className="flex items-start gap-3">
            <Phone className="w-5 h-5 text-[#087E8B] dark:text-[#42B8B0] mt-0.5 shrink-0" />
            <div>
              <h2 className="font-display text-base font-semibold">
                {status?.available
                  ? 'Infraestrutura WebRTC/TURN pronta'
                  : 'Funcionalidade de chamadas ainda não disponível neste ambiente'}
              </h2>
              <p className="text-sm text-[#748486] mt-1 leading-relaxed">{status?.message}</p>
            </div>
          </div>

          {!status?.available && (
            <div className="p-4 rounded-lg bg-white dark:bg-[#101C1E] border border-black/8 dark:border-white/8 space-y-2">
              <p className="text-xs font-semibold">Variáveis necessárias para ativar chamadas em produção:</p>
              <p className="font-mono-nums text-xs text-[#748486]">
                TURN_SERVER_URL <span aria-hidden="true">·</span> TURN_USERNAME <span aria-hidden="true">·</span> TURN_CREDENTIAL
              </p>
            </div>
          )}

          {/* Prepared WebRTC Controls Blueprint */}
          <div className="pt-2 border-t border-black/8 dark:border-white/8">
            <p className="text-xs font-medium text-[#748486] mb-3">
              Controlos disponíveis assim que a infraestrutura TURN estiver configurada:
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
      )}
    </div>
  );
};
