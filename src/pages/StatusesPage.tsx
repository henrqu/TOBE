import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleDot, Eye, Image as ImageIcon, Plus, Trash2 } from 'lucide-react';
import { Avatar, PrivateImage, PrivateVideo } from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import { apiRequest } from '../services/apiClient';
import type { Contact, StatusItem } from '../types/tobe';

const COLORS = ['#087E8B', '#42B8B0', '#172A2C', '#2B5B6C'];

export const StatusesPage: React.FC = () => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [content, setContent] = useState('');
  const [bgColor, setBgColor] = useState(COLORS[0]);
  const [privacyMode, setPrivacyMode] = useState<StatusItem['privacyMode']>('all_contacts');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mediaDataUrl, setMediaDataUrl] = useState<string | null>(null);
  const [mediaType, setMediaType] = useState<'text' | 'image' | 'video'>('text');
  const [activeStatus, setActiveStatus] = useState<StatusItem | null>(null);

  const { data: statuses = [] } = useQuery({
    queryKey: ['statuses'],
    queryFn: () => apiRequest<StatusItem[]>('/api/statuses'),
  });

  const { data: contacts = [] } = useQuery({
    queryKey: ['contacts'],
    queryFn: () => apiRequest<Contact[]>('/api/contacts'),
  });

  const handleMediaPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setMediaDataUrl(reader.result as string);
      setMediaType(file.type.startsWith('video/') ? 'video' : 'image');
    };
    reader.readAsDataURL(file);
  };

  const publishStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/statuses', {
      method: 'POST',
      body: JSON.stringify({
        mediaType,
        content,
        mediaDataUrl,
        backgroundColor: bgColor,
        privacyMode,
        allowedContactIds: privacyMode === 'selected_contacts' ? selectedIds : [],
        excludedContactIds: privacyMode === 'exclude_contacts' ? selectedIds : [],
      }),
    });
    setContent('');
    setMediaDataUrl(null);
    setMediaType('text');
    setSelectedIds([]);
    queryClient.invalidateQueries({ queryKey: ['statuses'] });
  };

  const viewStatus = async (status: StatusItem, reaction?: string) => {
    setActiveStatus(status);
    await apiRequest(`/api/statuses/${status.id}/view`, {
      method: 'POST',
      body: JSON.stringify({ reaction }),
    });
    queryClient.invalidateQueries({ queryKey: ['statuses'] });
  };

  const deleteStatus = async (id: string) => {
    await apiRequest(`/api/statuses/${id}`, { method: 'DELETE' });
    setActiveStatus(null);
    queryClient.invalidateQueries({ queryKey: ['statuses'] });
  };

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-8">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Estados (24h)</h1>
        <p className="text-sm text-[#748486] mt-1">
          Partilhe momentos por 24 horas com controlo rigoroso de audiência entre contactos autorizados.
        </p>
      </div>

      {/* Create Status */}
      <form
        onSubmit={publishStatus}
        className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold">Publicar novo estado</h2>
          <div className="flex items-center gap-2">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setBgColor(c)}
                aria-label={`Cor ${c}`}
                style={{ backgroundColor: c }}
                className={`w-6 h-6 rounded-full ${bgColor === c ? 'ring-2 ring-offset-2 ring-[#087E8B]' : ''}`}
              />
            ))}
          </div>
        </div>

        <textarea
          rows={3}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Escreva uma atualização rápida para os seus contactos..."
          className="w-full px-3.5 py-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-[#F4F7F7] dark:bg-[#101C1E] text-sm focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
        />

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5">
              <ImageIcon className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />
              <span>{mediaDataUrl ? 'Média anexada' : 'Foto / Vídeo'}</span>
              <input type="file" accept="image/*,video/*" className="hidden" onChange={handleMediaPick} />
            </label>

            <select
              value={privacyMode}
              onChange={(e) => {
                setPrivacyMode(e.target.value as StatusItem['privacyMode']);
                setSelectedIds([]);
              }}
              className="px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-[#101C1E] text-xs"
            >
              <option value="all_contacts">Todos os meus contactos</option>
              <option value="selected_contacts">Apenas contactos selecionados</option>
              <option value="exclude_contacts">Excluir contactos específicos</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={!content.trim() && !mediaDataUrl}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-50 text-white text-sm font-medium"
          >
            <Plus className="w-4 h-4" /> Publicar
          </button>
        </div>

        {privacyMode !== 'all_contacts' && contacts.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-2">
            {contacts.map((c) => {
              const active = selectedIds.includes(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() =>
                    setSelectedIds((prev) => (active ? prev.filter((id) => id !== c.id) : [...prev, c.id]))
                  }
                  className={`px-2.5 py-1 rounded-lg text-xs border ${
                    active ? 'bg-[#087E8B] text-white border-[#087E8B]' : 'border-black/10 dark:border-white/10'
                  }`}
                >
                  {c.fullName}
                </button>
              );
            })}
          </div>
        )}
      </form>

      {/* Statuses Feed */}
      {statuses.length === 0 ? (
        <div className="p-8 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] text-center space-y-2">
          <CircleDot className="w-8 h-8 text-[#087E8B] dark:text-[#42B8B0] mx-auto" />
          <p className="text-sm font-semibold">Sem estados ativos nas últimas 24 horas</p>
        </div>
      ) : (
        <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-4">
          {statuses.map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={() => viewStatus(st)}
              className="text-left rounded-xl border border-black/10 dark:border-white/10 overflow-hidden bg-white dark:bg-[#192A2C] hover:border-[#087E8B] transition-colors flex flex-col"
            >
              <div
                style={{ backgroundColor: st.mediaUrl ? undefined : st.backgroundColor }}
                className="h-40 flex items-center justify-center p-4 text-white text-center text-sm font-medium overflow-hidden"
              >
                {st.mediaUrl ? (
                  st.mediaType === 'video' ? (
                    <PrivateVideo src={st.mediaUrl} className="w-full h-full object-cover" />
                  ) : (
                    <PrivateImage src={st.mediaUrl} alt={st.authorName} className="w-full h-full object-cover" />
                  )
                ) : (
                  <p className="line-clamp-4">{st.content}</p>
                )}
              </div>
              <div className="p-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Avatar name={st.authorName} src={st.authorAvatar} size="sm" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold truncate">{st.authorName}</p>
                    <p className="text-[11px] text-[#748486] tabular-nums">
                      {new Date(st.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>
                </div>
                {st.userId === user?.id && (
                  <span className="text-[11px] text-[#748486] inline-flex items-center gap-1 tabular-nums">
                    <Eye className="w-3.5 h-3.5" /> {st.viewsCount}
                  </span>
                )}
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Status Modal Viewer */}
      {activeStatus && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#192A2C] overflow-hidden shadow-2xl">
            <div className="p-4 flex items-center justify-between border-b border-black/8 dark:border-white/8">
              <div className="flex items-center gap-2.5">
                <Avatar name={activeStatus.authorName} src={activeStatus.authorAvatar} size="sm" />
                <div>
                  <p className="text-sm font-semibold">{activeStatus.authorName}</p>
                  <p className="text-[11px] text-[#748486]">Expira em 24h</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {activeStatus.userId === user?.id && (
                  <button
                    type="button"
                    onClick={() => deleteStatus(activeStatus.id)}
                    className="p-1.5 rounded-lg text-red-600 hover:bg-red-500/10"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveStatus(null)}
                  className="px-3 py-1 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/10"
                >
                  Fechar
                </button>
              </div>
            </div>

            <div
              style={{ backgroundColor: activeStatus.mediaUrl ? undefined : activeStatus.backgroundColor }}
              className="min-h-64 flex flex-col items-center justify-center p-6 text-white text-center"
            >
              {activeStatus.mediaUrl &&
                (activeStatus.mediaType === 'video' ? (
                  <PrivateVideo src={activeStatus.mediaUrl} className="max-h-72 rounded-lg" />
                ) : (
                  <PrivateImage src={activeStatus.mediaUrl} alt={activeStatus.authorName} className="max-h-72 rounded-lg" />
                ))}
              {activeStatus.content && <p className="mt-3 text-base font-medium">{activeStatus.content}</p>}
            </div>

            <div className="p-4 flex items-center justify-between">
              <div className="flex gap-2">
                {['❤️', '👏', '😂', '🔥'].map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => viewStatus(activeStatus, emoji)}
                    className="px-2.5 py-1 rounded-lg bg-[#F4F7F7] dark:bg-[#101C1E] text-sm hover:scale-105 transition-transform"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
              {activeStatus.userId === user?.id && (
                <span className="text-xs text-[#748486] tabular-nums">{activeStatus.viewsCount} visualizações</span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
