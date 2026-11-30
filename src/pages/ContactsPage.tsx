import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Check, Link2, MessageSquare, ShieldOff, Trash2, Users, X } from 'lucide-react';
import { Avatar } from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import {
  blockUser,
  confirmInvitationInitiator,
  fetchConversations,
  fetchMyBlockedUsers,
  fetchMyContactRequests,
  fetchMyContacts,
  removeContact,
  unblockUser,
} from '../services/supabaseData';

interface ContactsPageProps {
  onlineUserIds?: Set<string>;
}

export const ContactsPage: React.FC<ContactsPageProps> = ({ onlineUserIds }) => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'authorized' | 'blocked'>('authorized');
  const [filter, setFilter] = useState('');
  const [respondingRequestId, setRespondingRequestId] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const { data: contacts = [], isLoading } = useQuery({
    queryKey: ['contacts'],
    queryFn: () => fetchMyContacts(user!.id, onlineUserIds),
    enabled: Boolean(user),
  });

  const { data: requests = [] } = useQuery({
    queryKey: ['contact-requests'],
    queryFn: () => fetchMyContactRequests(user!.id),
    enabled: Boolean(user),
  });

  const { data: blocked = [] } = useQuery({
    queryKey: ['blocked-users'],
    queryFn: () => fetchMyBlockedUsers(),
    enabled: Boolean(user),
  });

  const { data: conversations = [] } = useQuery({
    queryKey: ['conversations'],
    queryFn: () => fetchConversations(user!.id, onlineUserIds),
    enabled: Boolean(user),
  });

  const pendingConfirmations = requests.filter(
    (r) => r.state === 'pending_initiator' && r.direction === 'outgoing',
  );

  const handleRespondRequest = async (id: string, approve: boolean) => {
    if (respondingRequestId) return;
    setRequestError(null);
    setRespondingRequestId(id);
    try {
      await confirmInvitationInitiator(id, approve);
      queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
      queryClient.invalidateQueries({ queryKey: ['invitations'] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } catch (err: unknown) {
      setRequestError((err as Error).message || 'Não foi possível confirmar o pedido.');
    } finally {
      setRespondingRequestId(null);
    }
  };

  const openChatWith = (contactId: string) => {
    const conv = conversations.find((c) => c.kind === 'direct' && c.peer?.id === contactId);
    if (conv) {
      navigate(`/app/chats?c=${conv.id}`);
    } else {
      navigate('/app/chats');
    }
  };

  const handleBlock = async (targetUserId: string) => {
    await blockUser(targetUserId);
    queryClient.invalidateQueries({ queryKey: ['contacts'] });
    queryClient.invalidateQueries({ queryKey: ['blocked-users'] });
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
    queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
  };

  const handleUnblock = async (targetUserId: string) => {
    if (!user) return;
    await unblockUser(targetUserId);
    queryClient.invalidateQueries({ queryKey: ['blocked-users'] });
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
    queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
  };

  const handleRemove = async (targetUserId: string) => {
    await removeContact(targetUserId);
    queryClient.invalidateQueries({ queryKey: ['contacts'] });
    queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
  };

  const filteredContacts = contacts.filter(
    (c) =>
      c.fullName.toLowerCase().includes(filter.toLowerCase()) ||
      c.username.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Contactos</h1>
          <p className="text-sm text-[#748486] mt-1">
            Apenas pessoas ligadas por convite privado e aprovação mútua. Não existe pesquisa pública.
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

      {pendingConfirmations.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-sm font-semibold">
            Pedidos a aguardar a sua confirmação ({pendingConfirmations.length})
          </h2>
          {requestError && (
            <p className="text-xs font-medium text-red-600 dark:text-red-400">{requestError}</p>
          )}
          <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-[#087E8B]/25 bg-white dark:bg-[#192A2C]">
            {pendingConfirmations.map((req) => (
              <div key={req.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar name={req.peer.fullName} src={req.peer.avatarUrl} size="md" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{req.peer.fullName}</p>
                    <p className="text-xs text-[#748486] truncate">
                      @{req.peer.username} aceitou o seu convite
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={respondingRequestId === req.id}
                    onClick={() => handleRespondRequest(req.id, true)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#087E8B] text-white text-xs font-medium hover:bg-[#066974] disabled:opacity-60"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {respondingRequestId === req.id ? 'A confirmar...' : 'Confirmar ligação'}
                  </button>
                  <button
                    type="button"
                    disabled={respondingRequestId === req.id}
                    onClick={() => handleRespondRequest(req.id, false)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium disabled:opacity-60"
                  >
                    <X className="w-3.5 h-3.5" /> Recusar
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex p-1 rounded-lg bg-[#F4F7F7] dark:bg-[#192A2C] self-start">
          <button
            type="button"
            onClick={() => setTab('authorized')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors ${
              tab === 'authorized'
                ? 'bg-white dark:bg-[#101C1E] text-[#172A2C] dark:text-[#F4F7F7] shadow-sm'
                : 'text-[#748486]'
            }`}
          >
            Contactos ({contacts.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('blocked')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors ${
              tab === 'blocked'
                ? 'bg-white dark:bg-[#101C1E] text-[#172A2C] dark:text-[#F4F7F7] shadow-sm'
                : 'text-[#748486]'
            }`}
          >
            Bloqueados ({blocked.length})
          </button>
        </div>

        {tab === 'authorized' && contacts.length > 0 && (
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filtrar nos seus contactos..."
            className="w-full sm:w-64 px-3.5 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-[#192A2C] text-sm focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
          />
        )}
      </div>

      {tab === 'authorized' ? (
        isLoading ? (
          <p className="text-sm text-[#748486]">A carregar contactos...</p>
        ) : filteredContacts.length === 0 ? (
          <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] text-center space-y-3">
            <Users className="w-8 h-8 text-[#087E8B] dark:text-[#42B8B0] mx-auto" />
            <p className="text-sm font-semibold">Nenhum contacto autorizado ainda</p>
            <p className="text-xs text-[#748486] max-w-md mx-auto">
              Gere um link de convite privado e partilhe-o por WhatsApp, SMS ou email para estabelecer a sua primeira ligação segura.
            </p>
            <button
              type="button"
              onClick={() => navigate('/app/invites')}
              className="px-4 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium hover:bg-[#066974]"
            >
              Convidar pessoa
            </button>
          </div>
        ) : (
          <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
            {filteredContacts.map((contact) => (
              <div key={contact.id} className="p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar name={contact.fullName} src={contact.avatarUrl} size="md" online={contact.online} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{contact.fullName}</p>
                    <p className="text-xs text-[#748486] truncate">
                      @{contact.username} <span aria-hidden="true">·</span> {contact.online ? 'Online' : contact.statusText}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => openChatWith(contact.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#087E8B]/10 text-[#087E8B] dark:bg-[#42B8B0]/15 dark:text-[#42B8B0] text-xs font-medium hover:bg-[#087E8B] hover:text-white transition-colors"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    Conversar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBlock(contact.id)}
                    title="Bloquear contacto"
                    className="p-2 rounded-lg text-[#748486] hover:text-red-600 hover:bg-red-500/10 transition-colors"
                  >
                    <Ban className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemove(contact.id)}
                    title="Remover ligação"
                    className="p-2 rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : blocked.length === 0 ? (
        <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] text-center text-xs text-[#748486]">
          Não tem utilizadores bloqueados.
        </div>
      ) : (
        <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
          {blocked.map((b) => (
            <div key={b.userId} className="p-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <Avatar name={b.fullName} src={b.avatarUrl} size="md" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{b.fullName}</p>
                  <p className="text-xs text-[#748486] truncate">@{b.username}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleUnblock(b.userId)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-[#F4F7F7] dark:hover:bg-white/5"
              >
                <ShieldOff className="w-3.5 h-3.5" />
                Desbloquear
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
