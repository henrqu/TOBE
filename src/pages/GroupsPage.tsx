import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  BellOff,
  Check,
  Crown,
  Edit3,
  LogOut,
  MessageSquare,
  Plus,
  Shield,
  Trash2,
  Upload,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { Avatar } from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import {
  createGroup,
  fetchGroupMembers,
  fetchMyContacts,
  fetchMyGroupInvitations,
  fetchMyGroups,
  inviteToGroup,
  leaveGroup,
  removeGroupMember,
  respondGroupInvitation,
  setGroupMuted,
  updateGroup,
  updateGroupMemberRole,
} from '../services/supabaseData';
import type { GroupItem } from '../types/tobe';

const CATEGORY_LABELS: Record<GroupItem['category'], string> = {
  family: 'Família',
  friends: 'Amigos',
  school_class: 'Turma Escolar',
  teachers: 'Professores',
  guardians: 'Encarregados',
  general: 'Geral',
};

const ROLE_LABELS: Record<'owner' | 'admin' | 'member', string> = {
  owner: 'Proprietário',
  admin: 'Administrador',
  member: 'Participante',
};

export const GroupsPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingGroup, setEditingGroup] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Create group form state
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newCategory, setNewCategory] = useState<GroupItem['category']>('friends');
  const [newRequireApproval, setNewRequireApproval] = useState(true);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [createAvatarFile, setCreateAvatarFile] = useState<File | null>(null);
  const [createAvatarPreview, setCreateAvatarPreview] = useState<string | null>(null);

  // Edit group form state
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editCategory, setEditCategory] = useState<GroupItem['category']>('friends');
  const [editRequireApproval, setEditRequireApproval] = useState(true);
  const [editAvatarFile, setEditAvatarFile] = useState<File | null>(null);
  const [editAvatarPreview, setEditAvatarPreview] = useState<string | null>(null);
  const [clearEditAvatar, setClearEditAvatar] = useState(false);

  // Invite contact selector
  const [inviteContactId, setInviteContactId] = useState('');

  const { data: groups = [], isLoading: loadingGroups } = useQuery({
    queryKey: ['groups'],
    queryFn: () => fetchMyGroups(),
    enabled: Boolean(user),
  });

  const { data: invitations = [] } = useQuery({
    queryKey: ['group-invitations'],
    queryFn: () => fetchMyGroupInvitations(),
    enabled: Boolean(user),
  });

  const { data: contacts = [] } = useQuery({
    queryKey: ['contacts'],
    queryFn: () => fetchMyContacts(user!.id),
    enabled: Boolean(user),
  });

  const selectedGroup = useMemo(() => {
    if (!groups.length) return null;
    return groups.find((g) => g.id === selectedGroupId) || groups[0];
  }, [groups, selectedGroupId]);

  const { data: members = [], isLoading: loadingMembers } = useQuery({
    queryKey: ['group-members', selectedGroup?.id],
    queryFn: () => fetchGroupMembers(selectedGroup!.id),
    enabled: Boolean(user && selectedGroup?.id),
  });

  useEffect(() => {
    if (selectedGroup && !selectedGroupId) {
      setSelectedGroupId(selectedGroup.id);
    }
  }, [selectedGroup, selectedGroupId]);

  useEffect(() => {
    return () => {
      if (createAvatarPreview) URL.revokeObjectURL(createAvatarPreview);
    };
  }, [createAvatarPreview]);

  useEffect(() => {
    return () => {
      if (editAvatarPreview) URL.revokeObjectURL(editAvatarPreview);
    };
  }, [editAvatarPreview]);

  const pendingInvitations = invitations.filter((inv) => inv.status === 'pending');

  const invitableContacts = useMemo(() => {
    const memberSet = new Set(members.map((m) => m.userId));
    return contacts.filter((c) => !memberSet.has(c.id));
  }, [contacts, members]);

  const invalidateGroupQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['groups'] });
    queryClient.invalidateQueries({ queryKey: ['group-invitations'] });
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
    if (selectedGroup?.id) {
      queryClient.invalidateQueries({ queryKey: ['group-members', selectedGroup.id] });
    }
  };

  const resetCreateForm = () => {
    if (createAvatarPreview) URL.revokeObjectURL(createAvatarPreview);
    setNewName('');
    setNewDescription('');
    setNewCategory('friends');
    setNewRequireApproval(true);
    setSelectedContactIds([]);
    setCreateAvatarFile(null);
    setCreateAvatarPreview(null);
  };

  const handleSelectAvatarFile = (
    file: File | undefined,
    target: 'create' | 'edit',
  ) => {
    if (!file) return;
    setErrorMsg(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setErrorMsg('Selecione uma imagem JPEG, PNG ou WebP.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('A fotografia do grupo deve ter no máximo 5 MB.');
      return;
    }
    const objUrl = URL.createObjectURL(file);
    if (target === 'create') {
      if (createAvatarPreview) URL.revokeObjectURL(createAvatarPreview);
      setCreateAvatarFile(file);
      setCreateAvatarPreview(objUrl);
    } else {
      if (editAvatarPreview) URL.revokeObjectURL(editAvatarPreview);
      setEditAvatarFile(file);
      setEditAvatarPreview(objUrl);
      setClearEditAvatar(false);
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || busy) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const created = await createGroup({
        name: newName,
        description: newDescription,
        category: newCategory,
        requireAdminApproval: newRequireApproval,
        memberIds: selectedContactIds,
        avatarFile: createAvatarFile,
      });
      resetCreateForm();
      setShowCreateModal(false);
      setSelectedGroupId(created.groupId);
      setSuccessMsg('Grupo privado criado com sucesso.');
      invalidateGroupQueries();
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível criar o grupo.');
    } finally {
      setBusy(false);
    }
  };

  const openEditMode = () => {
    if (!selectedGroup) return;
    setEditName(selectedGroup.name);
    setEditDescription(selectedGroup.description);
    setEditCategory(selectedGroup.category);
    setEditRequireApproval(selectedGroup.requireAdminApproval);
    setEditAvatarFile(null);
    if (editAvatarPreview) URL.revokeObjectURL(editAvatarPreview);
    setEditAvatarPreview(null);
    setClearEditAvatar(false);
    setEditingGroup(true);
  };

  const handleSaveEditGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || !editName.trim() || busy) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await updateGroup(selectedGroup.id, {
        name: editName,
        description: editDescription,
        category: editCategory,
        requireAdminApproval: editRequireApproval,
        avatarFile: editAvatarFile,
        clearAvatar: clearEditAvatar,
        previousAvatarUrl: selectedGroup.avatarUrl,
      });
      if (editAvatarPreview) URL.revokeObjectURL(editAvatarPreview);
      setEditAvatarFile(null);
      setEditAvatarPreview(null);
      setEditingGroup(false);
      setSuccessMsg('Grupo atualizado.');
      invalidateGroupQueries();
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível atualizar o grupo.');
    } finally {
      setBusy(false);
    }
  };

  const handleRespondInvitation = async (invitationId: string, accept: boolean) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await respondGroupInvitation(invitationId, accept);
      setSuccessMsg(accept ? 'Entrou no grupo privado.' : 'Convite de grupo recusado.');
      invalidateGroupQueries();
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível responder ao convite.');
    } finally {
      setBusy(false);
    }
  };

  const handleInviteContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || !inviteContactId || busy) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await inviteToGroup(selectedGroup.id, inviteContactId);
      setInviteContactId('');
      setSuccessMsg('Convite enviado ao contacto selecionado.');
      invalidateGroupQueries();
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível convidar o contacto.');
    } finally {
      setBusy(false);
    }
  };

  const handleRoleChange = async (targetUserId: string, role: 'admin' | 'member') => {
    if (!selectedGroup || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await updateGroupMemberRole(selectedGroup.id, targetUserId, role);
      invalidateGroupQueries();
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível alterar o cargo.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveMember = async (targetUserId: string) => {
    if (!selectedGroup || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await removeGroupMember(selectedGroup.id, targetUserId);
      invalidateGroupQueries();
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível remover o participante.');
    } finally {
      setBusy(false);
    }
  };

  const handleLeaveGroup = async () => {
    if (!selectedGroup || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await leaveGroup(selectedGroup.id);
      setSelectedGroupId(null);
      setSuccessMsg('Saiu do grupo.');
      invalidateGroupQueries();
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível sair do grupo.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMute = async () => {
    if (!selectedGroup || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await setGroupMuted(selectedGroup.id, !selectedGroup.isMuted);
      invalidateGroupQueries();
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível atualizar o silêncio.');
    } finally {
      setBusy(false);
    }
  };

  const isAdminOrOwner = selectedGroup?.myRole === 'owner' || selectedGroup?.myRole === 'admin';
  const isOwner = selectedGroup?.myRole === 'owner';

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Grupos Privados</h1>
          <p className="text-sm text-[#748486] mt-1">
            Família, amigos, turmas escolares e professores com acesso apenas por convite entre contactos autorizados.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setErrorMsg(null);
            setShowCreateModal(true);
          }}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          Criar grupo
        </button>
      </div>

      {errorMsg && (
        <div className="px-4 py-3 rounded-xl bg-red-500/10 border border-red-500/20 text-xs font-medium text-red-600 dark:text-red-400 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="px-4 py-3 rounded-xl bg-[#087E8B]/10 border border-[#087E8B]/20 text-xs font-medium text-[#087E8B] dark:text-[#42B8B0] flex items-center justify-between gap-3">
          <span>{successMsg}</span>
          <button type="button" onClick={() => setSuccessMsg(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Pending Group Invitations */}
      {pendingInvitations.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-base font-semibold">
            Convites para grupos ({pendingInvitations.length})
          </h2>
          <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-[#087E8B]/25 bg-white dark:bg-[#192A2C]">
            {pendingInvitations.map((inv) => (
              <div key={inv.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar name={inv.groupName} src={inv.groupAvatarUrl} size="md" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">
                      {inv.groupName}{' '}
                      <span className="text-xs font-normal text-[#748486]">
                        · {CATEGORY_LABELS[inv.groupCategory]}
                      </span>
                    </p>
                    <p className="text-xs text-[#748486] truncate">
                      Convidado por {inv.inviterName} (@{inv.inviterUsername})
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleRespondInvitation(inv.id, true)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-xs font-medium disabled:opacity-60"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Aceitar
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleRespondInvitation(inv.id, false)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-60"
                  >
                    <X className="w-3.5 h-3.5" />
                    Recusar
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Groups Workspace */}
      {loadingGroups ? (
        <p className="text-sm text-[#748486]">A carregar grupos privados...</p>
      ) : groups.length === 0 ? (
        <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] text-center space-y-3">
          <Users className="w-8 h-8 text-[#087E8B] dark:text-[#42B8B0] mx-auto" />
          <p className="text-sm font-semibold">Ainda não participa em nenhum grupo privado</p>
          <p className="text-xs text-[#748486] max-w-md mx-auto">
            Crie um grupo para a sua família, amigos ou turma escolar e convide apenas os seus contactos autorizados.
          </p>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="px-4 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium hover:bg-[#066974]"
          >
            Criar primeiro grupo
          </button>
        </div>
      ) : (
        <div className="grid lg:grid-cols-12 gap-6 items-start">
          {/* Left Groups List */}
          <div className="lg:col-span-5 divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] overflow-hidden">
            {groups.map((grp) => {
              const isSelected = grp.id === selectedGroup?.id;
              return (
                <button
                  key={grp.id}
                  type="button"
                  onClick={() => {
                    setSelectedGroupId(grp.id);
                    setEditingGroup(false);
                  }}
                  className={`w-full p-4 flex items-center gap-3 text-left transition-colors ${
                    isSelected
                      ? 'bg-[#087E8B]/10 dark:bg-[#42B8B0]/15'
                      : 'hover:bg-[#F4F7F7] dark:hover:bg-white/5'
                  }`}
                >
                  <Avatar name={grp.name} src={grp.avatarUrl} size="md" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold truncate">{grp.name}</p>
                      {grp.isMuted && <BellOff className="w-3.5 h-3.5 text-[#748486] shrink-0" />}
                    </div>
                    <p className="text-xs text-[#748486] truncate">
                      {CATEGORY_LABELS[grp.category]} · {grp.memberCount} membros · {ROLE_LABELS[grp.myRole]}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Selected Group Detail */}
          {selectedGroup && (
            <div className="lg:col-span-7 p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-6">
              {!editingGroup ? (
                <>
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div className="flex items-center gap-4 min-w-0">
                      <Avatar name={selectedGroup.name} src={selectedGroup.avatarUrl} size="lg" />
                      <div className="min-w-0">
                        <h2 className="font-display text-lg font-bold truncate">{selectedGroup.name}</h2>
                        <p className="text-xs text-[#748486]">
                          {CATEGORY_LABELS[selectedGroup.category]} · {selectedGroup.memberCount} participantes
                        </p>
                        {selectedGroup.description && (
                          <p className="text-xs text-[#748486] mt-1">{selectedGroup.description}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => navigate(`/app/chats?c=${selectedGroup.conversationId}`)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-xs font-medium"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        Abrir conversa
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleToggleMute}
                        title={selectedGroup.isMuted ? 'Ativar notificações' : 'Silenciar grupo'}
                        className="p-2 rounded-lg border border-black/10 dark:border-white/10 text-[#748486] hover:text-[#172A2C] dark:hover:text-white"
                      >
                        {selectedGroup.isMuted ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                      </button>
                      {isAdminOrOwner && (
                        <button
                          type="button"
                          onClick={openEditMode}
                          title="Editar grupo"
                          className="p-2 rounded-lg border border-black/10 dark:border-white/10 text-[#748486] hover:text-[#172A2C] dark:hover:text-white"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleLeaveGroup}
                        title="Sair do grupo"
                        className="p-2 rounded-lg border border-red-500/25 text-red-600 dark:text-red-400 hover:bg-red-500/10"
                      >
                        <LogOut className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <form onSubmit={handleSaveEditGroup} className="space-y-4 border-b border-black/8 dark:border-white/8 pb-5">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-sm font-bold">Editar grupo privado</h3>
                    <button type="button" onClick={() => setEditingGroup(false)}>
                      <X className="w-4 h-4 text-[#748486]" />
                    </button>
                  </div>

                  <div className="flex items-center gap-4">
                    <Avatar
                      name={editName || selectedGroup.name}
                      src={clearEditAvatar ? null : editAvatarPreview || selectedGroup.avatarUrl}
                      size="lg"
                    />
                    <div className="flex flex-wrap gap-2">
                      <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-[#F4F7F7] dark:hover:bg-[#101C1E]">
                        <Upload className="w-3.5 h-3.5 text-[#087E8B]" />
                        Alterar foto
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(e) => handleSelectAvatarFile(e.target.files?.[0], 'edit')}
                        />
                      </label>
                      {(selectedGroup.avatarUrl || editAvatarPreview) && !clearEditAvatar && (
                        <button
                          type="button"
                          onClick={() => {
                            if (editAvatarPreview) URL.revokeObjectURL(editAvatarPreview);
                            setEditAvatarPreview(null);
                            setEditAvatarFile(null);
                            setClearEditAvatar(true);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-500/25 text-red-600 dark:text-red-400 text-xs font-medium"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remover foto
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      placeholder="Nome do grupo"
                      className="px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
                    />
                    <select
                      value={editCategory}
                      onChange={(e) => setEditCategory(e.target.value as GroupItem['category'])}
                      className="px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
                    >
                      {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <textarea
                    rows={2}
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    placeholder="Descrição privada do grupo"
                    className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
                  />

                  <label className="flex items-center gap-2 text-xs text-[#748486]">
                    <input
                      type="checkbox"
                      checked={editRequireApproval}
                      onChange={(e) => setEditRequireApproval(e.target.checked)}
                    />
                    Exigir aprovação de administrador para novos membros
                  </label>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingGroup(false)}
                      className="px-3.5 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 py-2 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-xs font-medium disabled:opacity-60"
                    >
                      {busy ? 'A guardar...' : 'Guardar alterações'}
                    </button>
                  </div>
                </form>
              )}

              {/* Invite Contact to Group (Owner / Admin) */}
              {isAdminOrOwner && (
                <form
                  onSubmit={handleInviteContact}
                  className="p-4 rounded-xl bg-[#F4F7F7] dark:bg-[#101C1E] border border-black/6 dark:border-white/8 space-y-3"
                >
                  <p className="text-xs font-semibold flex items-center gap-1.5">
                    <UserPlus className="w-3.5 h-3.5 text-[#087E8B] dark:text-[#42B8B0]" />
                    Convidar contacto autorizado
                  </p>
                  {invitableContacts.length === 0 ? (
                    <p className="text-xs text-[#748486]">
                      Todos os seus contactos autorizados já estão neste grupo ou ainda não tem contactos disponíveis.
                    </p>
                  ) : (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <select
                        value={inviteContactId}
                        onChange={(e) => setInviteContactId(e.target.value)}
                        className="flex-1 px-3 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#192A2C] text-xs"
                      >
                        <option value="">Selecionar contacto...</option>
                        {invitableContacts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.fullName} (@{c.username})
                          </option>
                        ))}
                      </select>
                      <button
                        type="submit"
                        disabled={!inviteContactId || busy}
                        className="px-4 py-2 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-50 text-white text-xs font-medium"
                      >
                        Enviar convite
                      </button>
                    </div>
                  )}
                </form>
              )}

              {/* Members List */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#748486]">
                  Participantes ({members.length})
                </h3>
                {loadingMembers ? (
                  <p className="text-xs text-[#748486]">A carregar membros...</p>
                ) : (
                  <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8">
                    {members.map((m) => {
                      const isSelf = m.userId === user?.id;
                      const canRemove =
                        !isSelf &&
                        m.role !== 'owner' &&
                        (isOwner || (selectedGroup.myRole === 'admin' && m.role === 'member'));
                      return (
                        <div key={m.userId} className="p-3.5 flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <Avatar name={m.fullName} src={m.avatarUrl} size="sm" />
                            <div className="min-w-0">
                              <p className="text-sm font-medium truncate">
                                {m.fullName} {isSelf && <span className="text-xs text-[#748486]">(você)</span>}
                              </p>
                              <p className="text-xs text-[#748486] truncate inline-flex items-center gap-1">
                                @{m.username} · {ROLE_LABELS[m.role]}
                                {m.role === 'owner' && <Crown className="w-3 h-3 text-[#087E8B]" />}
                                {m.role === 'admin' && <Shield className="w-3 h-3 text-[#087E8B]" />}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {isOwner && !isSelf && m.role !== 'owner' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleRoleChange(m.userId, m.role === 'admin' ? 'member' : 'admin')
                                }
                                className="px-2.5 py-1 rounded-lg border border-black/10 dark:border-white/10 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
                              >
                                {m.role === 'admin' ? 'Remover admin' : 'Promover admin'}
                              </button>
                            )}
                            {canRemove && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleRemoveMember(m.userId)}
                                title="Remover membro"
                                className="p-1.5 rounded-lg text-red-600 dark:text-red-400 hover:bg-red-500/10"
                              >
                                <UserMinus className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Create Group Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleCreateGroup}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-[#192A2C] border border-black/10 dark:border-white/10 p-6 space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Criar grupo privado</h2>
              <button
                type="button"
                onClick={() => {
                  resetCreateForm();
                  setShowCreateModal(false);
                }}
              >
                <X className="w-5 h-5 text-[#748486]" />
              </button>
            </div>

            <div className="flex items-center gap-4">
              <Avatar name={newName || 'Grupo'} src={createAvatarPreview} size="lg" />
              <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-[#F4F7F7] dark:hover:bg-[#101C1E]">
                <Upload className="w-3.5 h-3.5 text-[#087E8B]" />
                Fotografia do grupo (opcional)
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => handleSelectAvatarFile(e.target.files?.[0], 'create')}
                />
              </label>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#748486] mb-1">Nome do grupo</label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex. Família Silva"
                  className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#748486] mb-1">Categoria</label>
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value as GroupItem['category'])}
                  className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
                >
                  {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#748486] mb-1">Descrição</label>
              <textarea
                rows={2}
                maxLength={400}
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Objetivo ou notas deste grupo privado..."
                className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-[#748486]">
              <input
                type="checkbox"
                checked={newRequireApproval}
                onChange={(e) => setNewRequireApproval(e.target.checked)}
              />
              Apenas administradores podem adicionar ou convidar membros
            </label>

            {contacts.length > 0 && (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[#748486]">
                  Adicionar contactos autorizados ({selectedContactIds.length} selecionados)
                </label>
                <div className="max-h-40 overflow-y-auto divide-y divide-black/6 dark:divide-white/8 rounded-lg border border-black/10 dark:border-white/10">
                  {contacts.map((c) => {
                    const checked = selectedContactIds.includes(c.id);
                    return (
                      <label
                        key={c.id}
                        className="flex items-center gap-3 px-3 py-2 text-xs cursor-pointer hover:bg-[#F4F7F7] dark:hover:bg-white/5"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedContactIds((prev) =>
                              checked ? prev.filter((id) => id !== c.id) : [...prev, c.id],
                            )
                          }
                        />
                        <Avatar name={c.fullName} src={c.avatarUrl} size="sm" />
                        <span className="font-medium truncate">{c.fullName}</span>
                        <span className="text-[#748486] truncate">@{c.username}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  resetCreateForm();
                  setShowCreateModal(false);
                }}
                className="px-4 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busy || !newName.trim()}
                className="px-4 py-2 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-60 text-white text-xs font-medium"
              >
                {busy ? 'A criar...' : 'Criar grupo privado'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
