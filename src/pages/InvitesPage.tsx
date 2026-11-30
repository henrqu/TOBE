import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Link2, Plus, Share2, Trash2, X } from 'lucide-react';
import { Avatar } from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import {
  acceptInvitationRecipient,
  confirmInvitationInitiator,
  createInvitation,
  fetchMyContactRequests,
  fetchMyInvitations,
  revokeInvitation,
} from '../services/supabaseData';
import type { ContactRequest } from '../types/tobe';

const STATE_LABELS: Record<ContactRequest['state'], string> = {
  pending_recipient: 'Aguarda destinatário',
  pending_initiator: 'Aguarda aprovação final',
  accepted: 'Ligação estabelecida',
  rejected: 'Recusado',
  blocked: 'Bloqueado',
  revoked: 'Revogado',
};

export const InvitesPage: React.FC = () => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [label, setLabel] = useState('');
  const [expiresInHours, setExpiresInHours] = useState(48);
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [manualToken, setManualToken] = useState('');

  const { data: invites = [] } = useQuery({
    queryKey: ['invitations'],
    queryFn: () => fetchMyInvitations(),
    enabled: Boolean(user),
  });

  const { data: requests = [] } = useQuery({
    queryKey: ['contact-requests'],
    queryFn: () => fetchMyContactRequests(user!.id),
    enabled: Boolean(user),
  });

  const createInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || creatingInvite) return;
    setError(null);
    setCopied(false);
    setCreatedLink(null);
    setCreatingInvite(true);
    try {
      const res = await createInvitation({ label, expiresInHours, maxUses: 1 });
      const url = `${window.location.origin}/invite/${res.token}`;
      setCreatedLink(url);
      setLabel('');
      queryClient.invalidateQueries({ queryKey: ['invitations'] });
    } catch (err: unknown) {
      setError((err as Error).message || 'Não foi possível gerar convite.');
    } finally {
      setCreatingInvite(false);
    }
  };

  const revokeInvite = async (id: string) => {
    setError(null);
    try {
      await revokeInvitation(id);
      queryClient.invalidateQueries({ queryKey: ['invitations'] });
    } catch (err: unknown) {
      setError((err as Error).message || 'Não foi possível cancelar o convite.');
    }
  };

  const respondRequest = async (id: string, approve: boolean) => {
    setError(null);
    try {
      await confirmInvitationInitiator(id, approve);
      queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } catch (err: unknown) {
      setError((err as Error).message || 'Não foi possível confirmar o pedido.');
    }
  };

  const acceptManualToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleaned = manualToken.includes('/invite/')
      ? manualToken.split('/invite/').pop()?.split(/[?#]/)[0] || ''
      : manualToken.trim();
    if (!cleaned) return;
    try {
      await acceptInvitationRecipient(cleaned, 'accept');
      setManualToken('');
      queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
      queryClient.invalidateQueries({ queryKey: ['invitations'] });
    } catch (err: unknown) {
      setError((err as Error).message || 'Convite inválido.');
    }
  };

  const copyLink = async () => {
    if (!createdLink) return;
    await navigator.clipboard.writeText(createdLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const shareLink = async () => {
    if (!createdLink || !navigator.share) return;
    await navigator.share({
      title: 'Convite privado TOBE',
      text: 'Junta-te a mim em privado na TOBE:',
      url: createdLink,
    });
  };

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-8">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Convites e Aprovação Mútua</h1>
        <p className="text-sm text-[#748486] mt-1">
          Os links são de utilização única, armazenados apenas em hash SHA-256 e exigem aprovação de ambas as partes.
        </p>
      </div>

      {/* Create Invite Form */}
      <div className="grid md:grid-cols-2 gap-6">
        <form
          onSubmit={createInvite}
          className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-4"
        >
          <h2 className="font-display text-base font-semibold">Gerar link de convite exclusivo</h2>
          <div>
            <label className="block text-xs font-medium text-[#748486] mb-1.5">Nota privada (opcional)</label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Ex. Convite para a Ana"
              className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#748486] mb-1.5">Validade do link</label>
            <select
              value={expiresInHours}
              onChange={(e) => setExpiresInHours(Number(e.target.value))}
              className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
            >
              <option value={1}>1 hora</option>
              <option value={24}>24 horas</option>
              <option value={48}>48 horas</option>
              <option value={168}>7 dias</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={creatingInvite}
            className="w-full py-2.5 px-4 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
          >
            <Plus className="w-4 h-4" />
            {creatingInvite ? 'A gerar convite...' : 'Gerar convite privado'}
          </button>

          {createdLink && (
            <div className="p-3.5 rounded-lg bg-[#F4F7F7] dark:bg-[#101C1E] border border-[#087E8B]/30 space-y-2.5">
              <p className="text-xs font-medium text-[#087E8B] dark:text-[#42B8B0]">
                Link pronto (visível apenas agora por segurança):
              </p>
              <p className="text-xs font-mono-nums break-all select-all">{createdLink}</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={copyLink}
                  className="flex-1 py-2 px-3 rounded-lg bg-[#087E8B] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copiado' : 'Copiar link'}
                </button>
                {typeof navigator !== 'undefined' && 'share' in navigator && (
                  <button
                    type="button"
                    onClick={shareLink}
                    className="py-2 px-3 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    Partilhar
                  </button>
                )}
              </div>
            </div>
          )}
        </form>

        {/* Accept Invite Token Manually */}
        <form
          onSubmit={acceptManualToken}
          className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-4 flex flex-col justify-between"
        >
          <div className="space-y-3">
            <h2 className="font-display text-base font-semibold">Recebeu um convite?</h2>
            <p className="text-xs text-[#748486] leading-relaxed">
              Abra o link recebido ou cole o link/código abaixo para enviar o seu pedido de aceitação ao remetente.
            </p>
            <input
              type="text"
              value={manualToken}
              onChange={(e) => setManualToken(e.target.value)}
              placeholder="Cole o link https://.../invite/..."
              className="w-full px-3.5 py-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
            />
          </div>
          <button
            type="submit"
            className="w-full py-2.5 px-4 rounded-lg border border-[#087E8B] text-[#087E8B] dark:text-[#42B8B0] dark:border-[#42B8B0] hover:bg-[#087E8B] hover:text-white text-sm font-medium transition-colors"
          >
            Validar e aceitar convite
          </button>
        </form>
      </div>

      {error && (
        <p className="text-xs font-medium text-red-600 dark:text-red-400">{error}</p>
      )}

      {/* Mutual Approval Requests */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold">Pedidos de ligação</h2>
        {requests.length === 0 ? (
          <p className="text-xs text-[#748486] p-4 rounded-xl border border-black/8 dark:border-white/8">
            Sem pedidos de ligação pendentes ou recentes.
          </p>
        ) : (
          <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
            {requests.map((req) => (
              <div key={req.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar name={req.peer.fullName} src={req.peer.avatarUrl} size="md" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{req.peer.fullName}</p>
                    <p className="text-xs text-[#748486] truncate">
                      @{req.peer.username} <span aria-hidden="true">·</span> {STATE_LABELS[req.state]}
                    </p>
                  </div>
                </div>

                {req.state === 'pending_initiator' && req.direction === 'outgoing' && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => respondRequest(req.id, true)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#087E8B] text-white text-xs font-medium hover:bg-[#066974]"
                    >
                      <Check className="w-3.5 h-3.5" /> Confirmar ligação
                    </button>
                    <button
                      type="button"
                      onClick={() => respondRequest(req.id, false)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium"
                    >
                      <X className="w-3.5 h-3.5" /> Recusar
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Active Invitations History */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold">Links gerados</h2>
        {invites.length === 0 ? (
          <p className="text-xs text-[#748486]">Ainda não gerou links de convite.</p>
        ) : (
          <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
            {invites.map((inv) => {
              const expired = new Date(inv.expiresAt).getTime() <= Date.now();
              const usedUp = inv.usesCount >= inv.maxUses;
              const status = inv.revokedAt ? 'Cancelado' : usedUp ? 'Utilizado' : expired ? 'Expirado' : 'Ativo';
              return (
                <div key={inv.id} className="p-4 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <Link2 className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0] shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{inv.label || 'Convite privado'}</p>
                      <p className="text-xs text-[#748486] tabular-nums">
                        {status} <span aria-hidden="true">·</span> {inv.usesCount}/{inv.maxUses} usos <span aria-hidden="true">·</span> Expira {new Date(inv.expiresAt).toLocaleDateString()}
                      </p>
                    </div>
                  </div>
                  {!inv.revokedAt && !usedUp && !expired && (
                    <button
                      type="button"
                      onClick={() => revokeInvite(inv.id)}
                      title="Cancelar convite"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-red-600 dark:text-red-400 hover:bg-red-500/10"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Cancelar
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
