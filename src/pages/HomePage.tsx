import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, KeyRound, Link2, MessageSquare, Shield, UserCheck, Users } from 'lucide-react';
import { Avatar } from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import { apiRequest } from '../services/apiClient';
import { getKeyFingerprint } from '../services/e2ee';
import type { Contact, ContactRequest, Conversation, GroupItem } from '../types/tobe';

export const HomePage: React.FC = () => {
  const { user, refreshProfile } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [devVerifyToken, setDevVerifyToken] = useState<string | null>(null);

  const { data: contacts = [] } = useQuery({
    queryKey: ['contacts'],
    queryFn: () => apiRequest<Contact[]>('/api/contacts'),
  });

  const { data: conversations = [] } = useQuery({
    queryKey: ['conversations'],
    queryFn: () => apiRequest<Conversation[]>('/api/conversations'),
  });

  const { data: requests = [] } = useQuery({
    queryKey: ['contact-requests'],
    queryFn: () => apiRequest<ContactRequest[]>('/api/invitations/requests'),
  });

  const { data: groups = [] } = useQuery({
    queryKey: ['groups'],
    queryFn: () => apiRequest<GroupItem[]>('/api/groups'),
  });

  useEffect(() => {
    if (user?.identityPublicKey) {
      getKeyFingerprint(user.identityPublicKey).then(setFingerprint).catch(() => null);
    }
  }, [user?.identityPublicKey]);

  const pendingConfirmations = requests.filter(
    (r) => r.state === 'pending_initiator' && r.direction === 'outgoing',
  );

  const handleResendVerification = async () => {
    const res = await apiRequest<{ smtpConfigured: boolean; devVerificationToken?: string }>('/api/auth/resend-verification', {
      method: 'POST',
    });
    if (res.devVerificationToken) {
      setDevVerifyToken(res.devVerificationToken);
      setVerifyMsg('Link de confirmação gerado. Clique em Confirmar agora.');
    } else {
      setVerifyMsg('Enviámos um novo email de confirmação.');
    }
  };

  const handleConfirmDevToken = async () => {
    if (!devVerifyToken) return;
    await apiRequest('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token: devVerifyToken }),
    });
    setDevVerifyToken(null);
    setVerifyMsg(null);
    await refreshProfile();
  };

  const handleRespondRequest = async (id: string, approve: boolean) => {
    await apiRequest(`/api/invitations/requests/${id}/respond`, {
      method: 'POST',
      body: JSON.stringify({ approve }),
    });
    queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
    queryClient.invalidateQueries({ queryKey: ['contacts'] });
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
  };

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 py-8 space-y-8">
      {/* Greeting Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-black/8 dark:border-white/8">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">
            Olá, {user?.fullName}
          </h1>
          <p className="mt-1 text-sm text-[#748486]">
            @{user?.username} <span aria-hidden="true">·</span> {user?.plan.name} <span aria-hidden="true">·</span> Mais perto. Mais juntos. Seja TOBE.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/app/invites')}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
        >
          <Link2 className="w-4 h-4" />
          Convidar pessoa
        </button>
      </div>

      {/* Email Verification Notice */}
      {user && !user.emailVerified && (
        <div className="p-4 rounded-xl bg-[#F4F7F7] dark:bg-[#192A2C] border border-black/8 dark:border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold">Confirme o seu endereço de email</p>
            <p className="text-xs text-[#748486] mt-0.5">
              {verifyMsg || `Valide ${user.email} para proteger a recuperação da sua conta.`}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {devVerifyToken ? (
              <button
                type="button"
                onClick={handleConfirmDevToken}
                className="px-3.5 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium"
              >
                Confirmar agora
              </button>
            ) : (
              <button
                type="button"
                onClick={handleResendVerification}
                className="px-3.5 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-white dark:hover:bg-[#101C1E]"
              >
                Confirmar email
              </button>
            )}
          </div>
        </div>
      )}

      {/* Summary Stats Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Link
          to="/app/chats"
          className="p-5 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] hover:border-[#087E8B]/40 transition-colors"
        >
          <MessageSquare className="w-5 h-5 text-[#087E8B] dark:text-[#42B8B0]" />
          <p className="mt-3 font-display text-2xl font-bold tabular-nums">{conversations.length}</p>
          <p className="text-xs text-[#748486] mt-0.5">Conversas ativas</p>
        </Link>

        <Link
          to="/app/contacts"
          className="p-5 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] hover:border-[#087E8B]/40 transition-colors"
        >
          <Users className="w-5 h-5 text-[#087E8B] dark:text-[#42B8B0]" />
          <p className="mt-3 font-display text-2xl font-bold tabular-nums">{contacts.length}</p>
          <p className="text-xs text-[#748486] mt-0.5">Contactos autorizados</p>
        </Link>

        <Link
          to="/app/groups"
          className="p-5 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] hover:border-[#087E8B]/40 transition-colors"
        >
          <Shield className="w-5 h-5 text-[#087E8B] dark:text-[#42B8B0]" />
          <p className="mt-3 font-display text-2xl font-bold tabular-nums">{groups.length}</p>
          <p className="text-xs text-[#748486] mt-0.5">Grupos privados</p>
        </Link>

        <Link
          to="/app/invites"
          className="p-5 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] hover:border-[#087E8B]/40 transition-colors"
        >
          <UserCheck className="w-5 h-5 text-[#087E8B] dark:text-[#42B8B0]" />
          <p className="mt-3 font-display text-2xl font-bold tabular-nums">{pendingConfirmations.length}</p>
          <p className="text-xs text-[#748486] mt-0.5">Aprovações pendentes</p>
        </Link>
      </div>

      {/* Pending Mutual Confirmations */}
      {pendingConfirmations.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-base font-semibold">Aguardam a sua confirmação final</h2>
          <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
            {pendingConfirmations.map((req) => (
              <div key={req.id} className="p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar name={req.peer.fullName} src={req.peer.avatarUrl} size="md" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{req.peer.fullName}</p>
                    <p className="text-xs text-[#748486] truncate">@{req.peer.username} aceitou o seu convite</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleRespondRequest(req.id, true)}
                    className="px-3.5 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium hover:bg-[#066974]"
                  >
                    Confirmar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRespondRequest(req.id, false)}
                    className="px-3.5 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    Recusar
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Quick Start / Empty or Recent Conversations */}
      <div className="grid lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold">Conversas recentes</h2>
            <Link to="/app/chats" className="text-xs font-medium text-[#087E8B] dark:text-[#42B8B0] hover:underline inline-flex items-center gap-1">
              Ver todas <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          {conversations.length === 0 ? (
            <div className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-3">
              <p className="text-sm font-medium">Ainda não tem conversas privadas</p>
              <p className="text-xs text-[#748486] leading-relaxed">
                Comece por gerar um link de convite único na secção Convites e partilhe-o com alguém da sua confiança.
              </p>
              <button
                type="button"
                onClick={() => navigate('/app/invites')}
                className="px-4 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium hover:bg-[#066974]"
              >
                Gerar primeiro convite
              </button>
            </div>
          ) : (
            <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
              {conversations.slice(0, 5).map((conv) => {
                const title = conv.kind === 'group' ? conv.group?.name || 'Grupo' : conv.peer?.fullName || 'Contacto';
                const avatar = conv.kind === 'group' ? conv.group?.avatarUrl : conv.peer?.avatarUrl;
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => navigate(`/app/chats?c=${conv.id}`)}
                    className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#F4F7F7] dark:hover:bg-white/5 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar name={title} src={avatar} size="md" online={conv.peer?.online} />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">{title}</p>
                        <p className="text-xs text-[#748486] truncate">
                          {conv.lastMessage?.body || 'Sem mensagens ainda'}
                        </p>
                      </div>
                    </div>
                    {conv.unreadCount > 0 && (
                      <span className="text-xs font-mono-nums font-bold text-[#087E8B] dark:text-[#42B8B0] tabular-nums">
                        {conv.unreadCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <section className="lg:col-span-5 space-y-3">
          <h2 className="font-display text-base font-semibold">Segurança do dispositivo</h2>
          <div className="p-5 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-3">
            <div className="flex items-center gap-2 text-[#087E8B] dark:text-[#42B8B0]">
              <KeyRound className="w-4 h-4" />
              <span className="text-xs font-semibold">Identidade criptográfica ativa (ECDH P-256)</span>
            </div>
            <p className="text-xs text-[#748486] leading-relaxed">
              A sua chave privada permanece exclusivamente neste dispositivo. Partilhe a impressão digital abaixo para confirmar ligações:
            </p>
            <p className="font-mono-nums text-xs font-medium tracking-wider p-2.5 rounded-lg bg-white dark:bg-[#101C1E] border border-black/8 dark:border-white/8">
              {fingerprint || 'A gerar chave no navegador...'}
            </p>
            <div className="flex items-center gap-2 text-xs text-[#748486] pt-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#087E8B] dark:text-[#42B8B0]" />
              <span>Sem diretório público · Ligação apenas por convite mútuo</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
