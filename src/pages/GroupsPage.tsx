import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Link2, LogOut, MessageSquare, Plus, Shield, Trash2, Users } from 'lucide-react';
import { Avatar } from '../components/common/PrivateMedia';
import { apiRequest } from '../services/apiClient';
import type { Contact, GroupItem, GroupMember } from '../types/tobe';

const CATEGORY_LABELS: Record<GroupItem['category'], string> = {
  family: 'Família',
  friends: 'Amigos',
  school_class: 'Turma escolar',
  teachers: 'Professores',
  guardians: 'Encarregados de educação',
  general: 'Geral',
};

export const GroupsPage: React.FC = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<GroupItem['category']>('friends');
  const [requireApproval, setRequireApproval] = useState(true);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [joinToken, setJoinToken] = useState('');
  const [groupInviteToken, setGroupInviteToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: groups = [] } = useQuery({
    queryKey: ['groups'],
    queryFn: () => apiRequest<GroupItem[]>('/api/groups'),
  });

  const { data: contacts = [] } = useQuery({
    queryKey: ['contacts'],
    queryFn: () => apiRequest<Contact[]>('/api/contacts'),
  });

  const activeGroup = groups.find((g) => g.id === selectedGroupId) || null;

  const { data: members = [] } = useQuery({
    queryKey: ['group-members', selectedGroupId],
    queryFn: () => apiRequest<GroupMember[]>(`/api/groups/${selectedGroupId}/members`),
    enabled: Boolean(selectedGroupId && activeGroup?.myStatus === 'active'),
  });

  const createGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const created = await apiRequest<{ id: string; conversationId: string }>('/api/groups', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description,
          category,
          requireAdminApproval: requireApproval,
          memberIds: selectedContactIds,
        }),
      });
      setName('');
      setDescription('');
      setSelectedContactIds([]);
      setShowCreate(false);
      setSelectedGroupId(created.id);
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err: unknown) {
      setError((err as Error).message || 'Não foi possível criar grupo.');
    }
  };

  const joinViaToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleaned = joinToken.trim();
    if (!cleaned) return;
    try {
      await apiRequest('/api/groups/join', {
        method: 'POST',
        body: JSON.stringify({ token: cleaned }),
      });
      setJoinToken('');
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err: unknown) {
      setError((err as Error).message || 'Convite de grupo inválido.');
    }
  };

  const generateGroupInvite = async (groupId: string) => {
    const res = await apiRequest<{ token: string }>(`/api/groups/${groupId}/invites`, { method: 'POST' });
    setGroupInviteToken(res.token);
  };

  const approveMember = async (groupId: string, userId: string, approve: boolean) => {
    await apiRequest(`/api/groups/${groupId}/members/${userId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ approve }),
    });
    queryClient.invalidateQueries({ queryKey: ['group-members', groupId] });
    queryClient.invalidateQueries({ queryKey: ['groups'] });
  };

  const removeMember = async (groupId: string, userId: string) => {
    await apiRequest(`/api/groups/${groupId}/members/${userId}`, { method: 'DELETE' });
    queryClient.invalidateQueries({ queryKey: ['group-members', groupId] });
    queryClient.invalidateQueries({ queryKey: ['groups'] });
  };

  const leaveGroup = async (groupId: string) => {
    await apiRequest(`/api/groups/${groupId}/leave`, { method: 'POST' });
    setSelectedGroupId(null);
    queryClient.invalidateQueries({ queryKey: ['groups'] });
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
  };

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Grupos Privados</h1>
          <p className="text-sm text-[#748486] mt-1">
            Família, amigos, turmas escolares e professores com admissão controlada por administradores.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((s) => !s)}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-sm font-medium whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          Criar grupo
        </button>
      </div>

      {error && <p className="text-xs font-medium text-red-600 dark:text-red-400">{error}</p>}

      {showCreate && (
        <form
          onSubmit={createGroup}
          className="p-6 rounded-xl border border-black/10 dark:border-white/10 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-4"
        >
          <h2 className="font-display text-base font-semibold">Novo grupo privado</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#748486] mb-1">Nome do grupo</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex. Família Silva ou Turma 9ºB"
                className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#748486] mb-1">Categoria</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as GroupItem['category'])}
                className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
              >
                {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#748486] mb-1">Descrição</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Finalidade deste espaço..."
              className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
            />
          </div>

          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={requireApproval}
              onChange={(e) => setRequireApproval(e.target.checked)}
              className="accent-[#087E8B]"
            />
            Exigir aprovação de administrador para novos membros via convite
          </label>

          {contacts.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-[#748486]">Adicionar contactos autorizados</p>
              <div className="flex flex-wrap gap-2">
                {contacts.map((c) => {
                  const selected = selectedContactIds.includes(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() =>
                        setSelectedContactIds((prev) =>
                          selected ? prev.filter((id) => id !== c.id) : [...prev, c.id],
                        )
                      }
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                        selected
                          ? 'bg-[#087E8B] text-white border-[#087E8B]'
                          : 'bg-white dark:bg-[#101C1E] border-black/10 dark:border-white/10'
                      }`}
                    >
                      {c.fullName}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex gap-3">
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#087E8B] text-white text-sm font-medium">
              Criar grupo
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="px-4 py-2 rounded-lg border border-black/10 dark:border-white/10 text-sm"
            >
              Cancelar
            </button>
          </div>
        </form>
      )}

      {/* Join by group token */}
      <form onSubmit={joinViaToken} className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={joinToken}
          onChange={(e) => setJoinToken(e.target.value)}
          placeholder="Tem um código de convite de grupo? Cole aqui..."
          className="flex-1 px-3.5 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-[#192A2C] text-sm"
        />
        <button
          type="submit"
          className="px-4 py-2 rounded-lg border border-[#087E8B] text-[#087E8B] dark:text-[#42B8B0] text-sm font-medium hover:bg-[#087E8B] hover:text-white transition-colors"
        >
          Entrar no grupo
        </button>
      </form>

      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 space-y-3">
          {groups.length === 0 ? (
            <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] text-center space-y-2">
              <Users className="w-8 h-8 text-[#087E8B] dark:text-[#42B8B0] mx-auto" />
              <p className="text-sm font-semibold">Sem grupos privados ainda</p>
              <p className="text-xs text-[#748486]">Crie um grupo para família, amigos ou turmas escolares.</p>
            </div>
          ) : (
            <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
              {groups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    setSelectedGroupId(g.id);
                    setGroupInviteToken(null);
                  }}
                  className={`w-full p-4 flex items-center justify-between gap-3 text-left transition-colors ${
                    selectedGroupId === g.id ? 'bg-[#087E8B]/10' : 'hover:bg-black/3 dark:hover:bg-white/3'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{g.name}</p>
                    <p className="text-xs text-[#748486] truncate">
                      {CATEGORY_LABELS[g.category]} <span aria-hidden="true">·</span> {g.memberCount} membros{' '}
                      {g.myStatus === 'pending_approval' ? '· Aguarda aprovação' : ''}
                    </p>
                  </div>
                  <Shield className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0] shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-6">
          {activeGroup ? (
            <div className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-bold">{activeGroup.name}</h2>
                  <p className="text-xs text-[#748486] mt-0.5">
                    {CATEGORY_LABELS[activeGroup.category]} <span aria-hidden="true">·</span> {activeGroup.description || 'Sem descrição'}
                  </p>
                </div>
                {activeGroup.myStatus === 'active' && (
                  <button
                    type="button"
                    onClick={() => navigate(`/app/chats?c=${activeGroup.conversationId}`)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium shrink-0"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    Abrir conversa
                  </button>
                )}
              </div>

              {['owner', 'admin'].includes(activeGroup.myRole) && (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => generateGroupInvite(activeGroup.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    Gerar código de convite do grupo
                  </button>
                  {groupInviteToken && (
                    <div className="p-3 rounded-lg bg-[#F4F7F7] dark:bg-[#101C1E] flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono-nums truncate">{groupInviteToken}</span>
                      <button
                        type="button"
                        onClick={() => navigator.clipboard.writeText(groupInviteToken)}
                        className="text-[#087E8B] dark:text-[#42B8B0] font-medium inline-flex items-center gap-1 shrink-0"
                      >
                        <Copy className="w-3.5 h-3.5" /> Copiar
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#748486]">Participantes</p>
                <div className="divide-y divide-black/6 dark:divide-white/6">
                  {members.map((m) => (
                    <div key={m.userId} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar name={m.fullName} src={m.avatarUrl} size="sm" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold truncate">{m.fullName}</p>
                          <p className="text-[11px] text-[#748486]">
                            @{m.username} <span aria-hidden="true">·</span> {m.role} {m.status === 'pending_approval' ? '· Pendente' : ''}
                          </p>
                        </div>
                      </div>

                      {['owner', 'admin'].includes(activeGroup.myRole) && m.role !== 'owner' && (
                        <div className="flex items-center gap-1 shrink-0">
                          {m.status === 'pending_approval' ? (
                            <button
                              type="button"
                              onClick={() => approveMember(activeGroup.id, m.userId, true)}
                              className="px-2 py-1 rounded bg-[#087E8B] text-white text-[11px] inline-flex items-center gap-1"
                            >
                              <Check className="w-3 h-3" /> Aprovar
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => removeMember(activeGroup.id, m.userId)}
                              title="Remover participante"
                              className="p-1.5 rounded text-red-600 hover:bg-red-500/10"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {activeGroup.myRole !== 'owner' && (
                <button
                  type="button"
                  onClick={() => leaveGroup(activeGroup.id)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:underline"
                >
                  <LogOut className="w-3.5 h-3.5" /> Sair do grupo
                </button>
              )}
            </div>
          ) : (
            <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 text-center text-xs text-[#748486]">
              Selecione um grupo para gerir membros, aprovações e convites.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
