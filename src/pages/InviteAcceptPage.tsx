import React, { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ShieldCheck, X } from 'lucide-react';
import { TobeLogo } from '../components/brand/TobeLogo';
import { Avatar } from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import { apiRequest } from '../services/apiClient';

interface InvitePreview {
  invitationId: string;
  label: string;
  expiresAt: string;
  inviter: {
    fullName: string;
    username: string;
    avatarUrl: string | null;
  };
}

export const InviteAcceptPage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { data: preview, isLoading, error } = useQuery({
    queryKey: ['invite-preview', token],
    queryFn: () => apiRequest<InvitePreview>(`/api/invitations/preview/${token}`),
    enabled: Boolean(user && token),
    retry: false,
  });

  if (!user) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#F4F7F7] dark:bg-[#101C1E] p-6">
        <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#192A2C] border border-black/10 dark:border-white/10 p-8 text-center space-y-5">
          <TobeLogo size={36} className="mx-auto" />
          <h1 className="font-display text-xl font-bold">Convite privado TOBE</h1>
          <p className="text-sm text-[#748486]">
            Para aceitar este convite privado, entre na sua conta ou crie uma conta TOBE. A ligação só será estabelecida após aprovação mútua.
          </p>
          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={() => navigate(`/?redirect=${encodeURIComponent(`/invite/${token}`)}`)}
              className="flex-1 py-2.5 px-4 rounded-lg bg-[#087E8B] text-white text-sm font-medium hover:bg-[#066974] transition-colors"
            >
              Entrar
            </button>
            <button
              type="button"
              onClick={() => navigate(`/?mode=register&redirect=${encodeURIComponent(`/invite/${token}`)}`)}
              className="flex-1 py-2.5 px-4 rounded-lg border border-black/10 dark:border-white/10 text-sm font-medium hover:bg-[#F4F7F7] dark:hover:bg-white/5 transition-colors"
            >
              Criar conta
            </button>
          </div>
        </div>
      </div>
    );
  }

  const respond = async (decision: 'accept' | 'reject') => {
    if (!token) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ state: string }>('/api/invitations/accept', {
        method: 'POST',
        body: JSON.stringify({ token, decision }),
      });
      queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
      if (res.state === 'pending_initiator') {
        setStatusMsg('Pedido enviado. Aguarda agora a confirmação final de quem enviou o convite.');
      } else {
        setStatusMsg('Convite recusado.');
      }
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível processar o convite.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh flex items-center justify-center bg-[#F4F7F7] dark:bg-[#101C1E] p-6">
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#192A2C] border border-black/10 dark:border-white/10 p-8 space-y-6">
        <TobeLogo size={30} />

        {isLoading && <p className="text-sm text-[#748486]">A validar convite privado...</p>}

        {error && (
          <div className="space-y-4">
            <p className="text-sm text-red-600 dark:text-red-400">{(error as Error).message}</p>
            <button
              type="button"
              onClick={() => navigate('/app')}
              className="w-full py-2.5 rounded-lg bg-[#087E8B] text-white text-sm font-medium"
            >
              Voltar ao início
            </button>
          </div>
        )}

        {preview && !statusMsg && (
          <>
            <div className="flex items-center gap-4">
              <Avatar name={preview.inviter.fullName} src={preview.inviter.avatarUrl} size="lg" />
              <div>
                <h1 className="font-display text-lg font-bold">{preview.inviter.fullName}</h1>
                <p className="text-xs text-[#748486]">@{preview.inviter.username}</p>
                {preview.label && <p className="text-xs text-[#087E8B] dark:text-[#42B8B0] mt-1">{preview.label}</p>}
              </div>
            </div>

            <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-[#F4F7F7] dark:bg-[#101C1E] text-xs text-[#748486]">
              <ShieldCheck className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0] shrink-0 mt-0.5" />
              <span>
                Depois de aceitar, {preview.inviter.fullName} receberá um pedido de confirmação final antes de a conversa ficar ativa.
              </span>
            </div>

            {errorMsg && <p className="text-xs text-red-600 dark:text-red-400">{errorMsg}</p>}

            <div className="flex gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => respond('accept')}
                className="flex-1 py-2.5 px-4 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                Aceitar ligação
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => respond('reject')}
                className="py-2.5 px-4 rounded-lg border border-black/10 dark:border-white/10 text-sm font-medium inline-flex items-center justify-center gap-1.5 hover:bg-black/5 dark:hover:bg-white/5"
              >
                <X className="w-4 h-4" />
                Rejeitar
              </button>
            </div>
          </>
        )}

        {statusMsg && (
          <div className="space-y-4">
            <p className="text-sm font-medium text-[#087E8B] dark:text-[#42B8B0]">{statusMsg}</p>
            <button
              type="button"
              onClick={() => navigate('/app/invites')}
              className="w-full py-2.5 rounded-lg bg-[#087E8B] text-white text-sm font-medium hover:bg-[#066974]"
            >
              Ver estado dos convites
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
