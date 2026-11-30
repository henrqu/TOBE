import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CircleDot,
  Clock,
  Eye,
  Image as ImageIcon,
  Lock,
  Plus,
  Trash2,
  Type,
  Video,
  X,
} from 'lucide-react';
import { Avatar, PrivateImage, PrivateVideo } from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import {
  cleanupExpiredStatuses,
  createStatus,
  deleteStatus,
  fetchMyContacts,
  fetchStatusesFeed,
  recordStatusView,
} from '../services/supabaseData';
import type { StatusItem } from '../types/tobe';

const TEXT_BG_COLORS = [
  '#087E8B',
  '#172A2C',
  '#2D5A27',
  '#7A3E48',
  '#4A3F78',
  '#B5651D',
];

const QUICK_REACTIONS = ['👍', '❤️', '😂', '👏', '🙏', '🔥'];

function formatTimeRemaining(expiresAt: string): string {
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (diffMs <= 0) return 'Expirado';
  const totalMins = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0) return `${hours}h ${mins}m restantes`;
  return `${mins}m restantes`;
}

export const StatusesPage: React.FC = () => {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [showComposer, setShowComposer] = useState(false);
  const [mediaType, setMediaType] = useState<'text' | 'image' | 'video'>('text');
  const [content, setContent] = useState('');
  const [backgroundColor, setBackgroundColor] = useState(TEXT_BG_COLORS[0]);
  const [file, setFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const [privacyMode, setPrivacyMode] = useState<StatusItem['privacyMode']>('all_contacts');
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeViewerStatus, setActiveViewerStatus] = useState<StatusItem | null>(null);
  const [inspectViewsStatus, setInspectViewsStatus] = useState<StatusItem | null>(null);

  useEffect(() => {
    if (!user) return;
    cleanupExpiredStatuses()
      .then((deletedCount) => {
        if (deletedCount > 0) {
          queryClient.invalidateQueries({ queryKey: ['statuses'] });
        }
      })
      .catch(() => null);
  }, [user, queryClient]);

  useEffect(() => {
    return () => {
      if (filePreview) URL.revokeObjectURL(filePreview);
    };
  }, [filePreview]);

  const { data: statuses = [], isLoading } = useQuery({
    queryKey: ['statuses'],
    queryFn: () => fetchStatusesFeed(user!.id),
    enabled: Boolean(user),
  });

  const { data: contacts = [] } = useQuery({
    queryKey: ['contacts'],
    queryFn: () => fetchMyContacts(user!.id),
    enabled: Boolean(user),
  });

  const ownStatuses = useMemo(
    () => statuses.filter((s) => s.userId === user?.id),
    [statuses, user?.id],
  );
  const contactStatuses = useMemo(
    () => statuses.filter((s) => s.userId !== user?.id),
    [statuses, user?.id],
  );

  const resetComposer = () => {
    if (filePreview) URL.revokeObjectURL(filePreview);
    setMediaType('text');
    setContent('');
    setBackgroundColor(TEXT_BG_COLORS[0]);
    setFile(null);
    setFilePreview(null);
    setPrivacyMode('all_contacts');
    setSelectedContactIds([]);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    setErrorMsg(null);
    if (mediaType === 'image' && !['image/jpeg', 'image/png', 'image/webp'].includes(picked.type)) {
      setErrorMsg('Selecione uma imagem JPEG, PNG ou WebP.');
      return;
    }
    if (mediaType === 'video' && !['video/mp4', 'video/webm'].includes(picked.type)) {
      setErrorMsg('Selecione um vídeo MP4 ou WebM.');
      return;
    }
    if (picked.size > 20 * 1024 * 1024) {
      setErrorMsg('O ficheiro de estado deve ter no máximo 20 MB.');
      return;
    }
    if (filePreview) URL.revokeObjectURL(filePreview);
    setFile(picked);
    setFilePreview(URL.createObjectURL(picked));
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (publishing) return;
    setPublishing(true);
    setErrorMsg(null);
    try {
      await createStatus({
        mediaType,
        content,
        file,
        backgroundColor,
        privacyMode,
        allowedContactIds: privacyMode === 'selected_contacts' ? selectedContactIds : [],
        excludedContactIds: privacyMode === 'exclude_contacts' ? selectedContactIds : [],
      });
      resetComposer();
      setShowComposer(false);
      queryClient.invalidateQueries({ queryKey: ['statuses'] });
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível publicar o estado.');
    } finally {
      setPublishing(false);
    }
  };

  const handleOpenStatus = async (status: StatusItem) => {
    setActiveViewerStatus(status);
    if (user && status.userId !== user.id && !status.isViewedByMe) {
      await recordStatusView(status.id).catch(() => null);
      queryClient.invalidateQueries({ queryKey: ['statuses'] });
    }
  };

  const handleReactStatus = async (status: StatusItem, emoji: string) => {
    try {
      await recordStatusView(status.id, emoji);
      setActiveViewerStatus((prev) =>
        prev && prev.id === status.id ? { ...prev, isViewedByMe: true, myReaction: emoji } : prev,
      );
      queryClient.invalidateQueries({ queryKey: ['statuses'] });
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível reagir ao estado.');
    }
  };

  const handleDeleteStatus = async (status: StatusItem) => {
    setErrorMsg(null);
    try {
      await deleteStatus(status.id, status.mediaUrl);
      if (activeViewerStatus?.id === status.id) setActiveViewerStatus(null);
      if (inspectViewsStatus?.id === status.id) setInspectViewsStatus(null);
      queryClient.invalidateQueries({ queryKey: ['statuses'] });
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || 'Não foi possível eliminar o estado.');
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Estados (24h)</h1>
          <p className="text-sm text-[#748486] mt-1">
            Momentos efémeros válidos por 24 horas e visíveis apenas pelos contactos autorizados que escolher.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setErrorMsg(null);
            setShowComposer(true);
          }}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          Publicar estado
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

      {/* Own Active Statuses */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold">Os seus estados ativos ({ownStatuses.length})</h2>
        {ownStatuses.length === 0 ? (
          <div className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <CircleDot className="w-6 h-6 text-[#087E8B] dark:text-[#42B8B0] shrink-0" />
              <div>
                <p className="text-sm font-medium">Sem estados publicados neste momento</p>
                <p className="text-xs text-[#748486]">
                  Partilhe um pensamento, foto ou vídeo curto com duração automática de 24 horas.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowComposer(true)}
              className="px-3.5 py-2 rounded-lg border border-[#087E8B] text-[#087E8B] dark:text-[#42B8B0] dark:border-[#42B8B0] text-xs font-medium hover:bg-[#087E8B] hover:text-white transition-colors shrink-0"
            >
              Criar estado
            </button>
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 gap-4">
            {ownStatuses.map((st) => (
              <div
                key={st.id}
                className="p-4 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-3"
              >
                <button
                  type="button"
                  onClick={() => handleOpenStatus(st)}
                  className="w-full text-left flex items-center gap-3"
                >
                  {st.mediaType === 'text' ? (
                    <div
                      style={{ backgroundColor: st.backgroundColor }}
                      className="w-14 h-14 rounded-xl flex items-center justify-center text-white text-xs font-medium p-2 shrink-0 overflow-hidden"
                    >
                      <span className="line-clamp-2 text-center leading-tight">{st.content}</span>
                    </div>
                  ) : st.mediaType === 'image' && st.mediaUrl ? (
                    <PrivateImage
                      src={st.mediaUrl}
                      alt="Estado"
                      className="w-14 h-14 rounded-xl object-cover shrink-0"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-xl bg-[#087E8B]/15 text-[#087E8B] flex items-center justify-center shrink-0">
                      <Video className="w-6 h-6" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold truncate">
                      {st.content || (st.mediaType === 'image' ? 'Fotografia' : 'Vídeo')}
                    </p>
                    <p className="text-xs text-[#748486] inline-flex items-center gap-1 mt-0.5">
                      <Clock className="w-3 h-3" />
                      {formatTimeRemaining(st.expiresAt)}
                    </p>
                  </div>
                </button>

                <div className="flex items-center justify-between pt-2 border-t border-black/6 dark:border-white/8 text-xs">
                  <button
                    type="button"
                    onClick={() => setInspectViewsStatus(st)}
                    className="inline-flex items-center gap-1.5 text-[#087E8B] dark:text-[#42B8B0] font-medium hover:underline"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    {st.viewsCount} visualizações
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteStatus(st)}
                    className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 hover:underline"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Eliminar
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Contacts Feed */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold">Estados dos seus contactos</h2>
        {isLoading ? (
          <p className="text-sm text-[#748486]">A carregar estados...</p>
        ) : contactStatuses.length === 0 ? (
          <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] text-center space-y-2">
            <Lock className="w-7 h-7 text-[#087E8B] dark:text-[#42B8B0] mx-auto" />
            <p className="text-sm font-medium">Sem estados recentes dos contactos</p>
            <p className="text-xs text-[#748486]">
              Apenas contactos ligados por aprovação mútua podem partilhar estados consigo.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
            {contactStatuses.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => handleOpenStatus(st)}
                className="w-full p-4 flex items-center justify-between gap-4 text-left hover:bg-[#F4F7F7] dark:hover:bg-white/5 transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`p-0.5 rounded-full ${
                      st.isViewedByMe ? 'ring-2 ring-[#748486]/30' : 'ring-2 ring-[#087E8B]'
                    }`}
                  >
                    <Avatar name={st.authorName} src={st.authorAvatar} size="md" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{st.authorName}</p>
                    <p className="text-xs text-[#748486] truncate">
                      @{st.authorUsername} · {new Date(st.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {formatTimeRemaining(st.expiresAt)}
                    </p>
                  </div>
                </div>
                <span className="text-xs font-medium text-[#087E8B] dark:text-[#42B8B0] shrink-0">
                  {st.isViewedByMe ? 'Visto' : 'Novo'}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Create Status Modal */}
      {showComposer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 overflow-y-auto">
          <form
            onSubmit={handlePublish}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-[#192A2C] border border-black/10 dark:border-white/10 p-6 space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Publicar estado (24h)</h2>
              <button
                type="button"
                onClick={() => {
                  resetComposer();
                  setShowComposer(false);
                }}
              >
                <X className="w-5 h-5 text-[#748486]" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 p-1 rounded-lg bg-[#F4F7F7] dark:bg-[#101C1E]">
              {[
                { id: 'text', label: 'Texto', icon: Type },
                { id: 'image', label: 'Foto', icon: ImageIcon },
                { id: 'video', label: 'Vídeo', icon: Video },
              ].map((t) => {
                const Icon = t.icon;
                const active = mediaType === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      if (filePreview) URL.revokeObjectURL(filePreview);
                      setFile(null);
                      setFilePreview(null);
                      setMediaType(t.id as 'text' | 'image' | 'video');
                    }}
                    className={`py-2 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                      active
                        ? 'bg-white dark:bg-[#192A2C] text-[#087E8B] dark:text-[#42B8B0] shadow-sm'
                        : 'text-[#748486]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            {mediaType === 'text' ? (
              <div className="space-y-3">
                <div
                  style={{ backgroundColor }}
                  className="p-6 rounded-xl min-h-[140px] flex items-center justify-center"
                >
                  <textarea
                    rows={3}
                    maxLength={700}
                    required
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    placeholder="Escreva o seu estado..."
                    className="w-full bg-transparent text-white placeholder-white/70 text-center text-base font-medium resize-none focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-[#748486]">Cor:</span>
                  {TEXT_BG_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setBackgroundColor(hex)}
                      style={{ backgroundColor: hex }}
                      className={`w-6 h-6 rounded-full ${
                        backgroundColor === hex ? 'ring-2 ring-offset-2 ring-[#087E8B]' : ''
                      }`}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <label className="block cursor-pointer p-4 rounded-xl border border-dashed border-black/20 dark:border-white/20 text-center text-xs text-[#748486] hover:border-[#087E8B]">
                  {file ? `Selecionado: ${file.name}` : `Clique para selecionar ${mediaType === 'image' ? 'fotografia (JPEG/PNG/WebP)' : 'vídeo (MP4/WebM)'} até 20 MB`}
                  <input
                    type="file"
                    accept={mediaType === 'image' ? 'image/jpeg,image/png,image/webp' : 'video/mp4,video/webm'}
                    className="hidden"
                    onChange={handleFileChange}
                  />
                </label>

                {filePreview && mediaType === 'image' && (
                  <img src={filePreview} alt="Pré-visualização" className="max-h-56 w-full object-contain rounded-lg bg-black/5" />
                )}
                {filePreview && mediaType === 'video' && (
                  <video src={filePreview} controls className="max-h-56 w-full rounded-lg bg-black" />
                )}

                <input
                  type="text"
                  maxLength={300}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Legenda opcional..."
                  className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
                />
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-xs font-medium text-[#748486]">Quem pode ver este estado</label>
              <select
                value={privacyMode}
                onChange={(e) => {
                  setPrivacyMode(e.target.value as StatusItem['privacyMode']);
                  setSelectedContactIds([]);
                }}
                className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
              >
                <option value="all_contacts">Todos os meus contactos autorizados</option>
                <option value="selected_contacts">Apenas contactos selecionados</option>
                <option value="exclude_contacts">Todos os contactos exceto selecionados</option>
              </select>

              {privacyMode !== 'all_contacts' && (
                <div className="max-h-36 overflow-y-auto divide-y divide-black/6 dark:divide-white/8 rounded-lg border border-black/10 dark:border-white/10">
                  {contacts.length === 0 ? (
                    <p className="p-3 text-xs text-[#748486]">Sem contactos autorizados disponíveis.</p>
                  ) : (
                    contacts.map((c) => {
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
                        </label>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  resetComposer();
                  setShowComposer(false);
                }}
                className="px-4 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={publishing || (mediaType === 'text' ? !content.trim() : !file)}
                className="px-4 py-2 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-60 text-white text-xs font-medium"
              >
                {publishing ? 'A publicar...' : 'Publicar estado (24h)'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Interactive Status Viewer Modal */}
      {activeViewerStatus && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl overflow-hidden bg-[#101C1E] text-white border border-white/10">
            <div className="p-4 flex items-center justify-between gap-3 border-b border-white/10">
              <div className="flex items-center gap-3 min-w-0">
                <Avatar name={activeViewerStatus.authorName} src={activeViewerStatus.authorAvatar} size="sm" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{activeViewerStatus.authorName}</p>
                  <p className="text-[11px] text-white/65 truncate">
                    {formatTimeRemaining(activeViewerStatus.expiresAt)}
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setActiveViewerStatus(null)}>
                <X className="w-5 h-5 text-white/75" />
              </button>
            </div>

            <div className="p-4">
              {activeViewerStatus.mediaType === 'text' ? (
                <div
                  style={{ backgroundColor: activeViewerStatus.backgroundColor }}
                  className="min-h-[260px] rounded-xl p-6 flex items-center justify-center text-center"
                >
                  <p className="text-lg font-medium whitespace-pre-wrap">{activeViewerStatus.content}</p>
                </div>
              ) : activeViewerStatus.mediaType === 'image' && activeViewerStatus.mediaUrl ? (
                <div className="space-y-3">
                  <PrivateImage
                    src={activeViewerStatus.mediaUrl}
                    alt="Estado"
                    className="max-h-[420px] w-full object-contain rounded-xl bg-black"
                  />
                  {activeViewerStatus.content && (
                    <p className="text-sm text-center text-white/90">{activeViewerStatus.content}</p>
                  )}
                </div>
              ) : activeViewerStatus.mediaType === 'video' && activeViewerStatus.mediaUrl ? (
                <div className="space-y-3">
                  <PrivateVideo
                    src={activeViewerStatus.mediaUrl}
                    className="max-h-[420px] w-full rounded-xl bg-black"
                  />
                  {activeViewerStatus.content && (
                    <p className="text-sm text-center text-white/90">{activeViewerStatus.content}</p>
                  )}
                </div>
              ) : null}
            </div>

            {activeViewerStatus.userId !== user?.id && (
              <div className="px-4 pb-4 flex items-center justify-between gap-2">
                <span className="text-xs text-white/65">Reagir:</span>
                <div className="flex gap-1.5">
                  {QUICK_REACTIONS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => handleReactStatus(activeViewerStatus, emoji)}
                      className={`px-2 py-1 rounded-lg text-base transition-colors ${
                        activeViewerStatus.myReaction === emoji
                          ? 'bg-[#087E8B] ring-1 ring-white/40'
                          : 'bg-white/10 hover:bg-white/20'
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Views Inspector Modal (Author Only) */}
      {inspectViewsStatus && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-xl bg-white dark:bg-[#192A2C] border border-black/10 dark:border-white/10 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold">
                Visualizações ({inspectViewsStatus.viewsCount})
              </h3>
              <button type="button" onClick={() => setInspectViewsStatus(null)}>
                <X className="w-4 h-4 text-[#748486]" />
              </button>
            </div>
            {inspectViewsStatus.views.length === 0 ? (
              <p className="text-xs text-[#748486]">Ainda ninguém visualizou este estado.</p>
            ) : (
              <div className="max-h-72 overflow-y-auto divide-y divide-black/6 dark:divide-white/8">
                {inspectViewsStatus.views.map((v) => (
                  <div key={v.viewerId} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar name={v.fullName} src={v.avatarUrl} size="sm" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold truncate">{v.fullName}</p>
                        <p className="text-[11px] text-[#748486] truncate">
                          {new Date(v.viewedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                    </div>
                    {v.reaction && <span className="text-base">{v.reaction}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
