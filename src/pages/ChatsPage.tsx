import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Edit3,
  FileUp,
  Forward,
  Info,
  Lock,
  Mic,
  Paperclip,
  Pin,
  Reply,
  Search,
  Send,
  Smile,
  Square,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  Avatar,
  PrivateAudio,
  PrivateFileDownload,
  PrivateImage,
  PrivateVideo,
} from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import { decryptFromPeer, encryptForPeer, getKeyFingerprint } from '../services/e2ee';
import {
  blockUser,
  editMessage,
  fetchConversationFiles,
  fetchConversationMessages,
  fetchConversations,
  markConversationRead,
  searchConversationMessages,
  sendMessage,
  setConversationArchived,
  setConversationMuted,
  softDeleteMessage,
  toggleMessageReaction,
  togglePinMessage,
} from '../services/supabaseData';
import type { Message } from '../types/tobe';

interface ChatsPageProps {
  typingByConv: Record<string, string[]>;
  onlineUserIds?: Set<string>;
  sendTyping: (conversationId: string, isTyping: boolean) => void;
}

const QUICK_EMOJIS = ['👍', '❤️', '😂', '👏', '🙏', '🔥'];

export const ChatsPage: React.FC<ChatsPageProps> = ({
  typingByConv,
  onlineUserIds,
  sendTyping,
}) => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get('c');

  const [listFilter, setListFilter] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [showInChatSearch, setShowInChatSearch] = useState(false);
  const [inChatQuery, setInChatQuery] = useState('');
  const [composerText, setComposerText] = useState('');
  const [useE2EE, setUseE2EE] = useState(true);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editingMsg, setEditingMsg] = useState<Message | null>(null);
  const [forwardingMsg, setForwardingMsg] = useState<Message | null>(null);
  const [reactingMsgId, setReactingMsgId] = useState<string | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [decryptedMap, setDecryptedMap] = useState<Record<string, string>>({});
  const decryptedIdsRef = useRef<Set<string>>(new Set());
  const [peerFingerprint, setPeerFingerprint] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const { data: conversations = [] } = useQuery({
    queryKey: ['conversations'],
    queryFn: () => fetchConversations(user!.id, onlineUserIds),
    enabled: Boolean(user),
  });

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === selectedId) || null,
    [conversations, selectedId],
  );

  const { data: messagesData } = useQuery({
    queryKey: ['messages', selectedId],
    queryFn: () => fetchConversationMessages(selectedId!, 50),
    enabled: Boolean(selectedId && user),
  });

  const { data: sharedFiles = [] } = useQuery({
    queryKey: ['conversation-files', selectedId],
    queryFn: () => fetchConversationFiles(selectedId!),
    enabled: Boolean(selectedId && showInfo && user),
  });

  const { data: searchResults = [] } = useQuery({
    queryKey: ['messages-search', selectedId, inChatQuery],
    queryFn: () => searchConversationMessages(selectedId!, inChatQuery),
    enabled: Boolean(selectedId && showInChatSearch && inChatQuery.trim().length > 0 && user),
  });

  const messages = messagesData?.messages || [];

  // Mark read on open / new messages
  useEffect(() => {
    if (!selectedId || !user) return;
    markConversationRead(selectedId, user.id)
      .then(() => queryClient.invalidateQueries({ queryKey: ['conversations'] }))
      .catch(() => null);
  }, [selectedId, messages.length, user, queryClient]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, selectedId]);

  // Compute peer fingerprint & decrypt E2EE messages without re-triggering on decryptedMap state
  useEffect(() => {
    if (!user || !activeConv?.peer?.identityPublicKey) {
      setPeerFingerprint(null);
      return;
    }
    const peerPub = activeConv.peer.identityPublicKey;
    getKeyFingerprint(peerPub).then(setPeerFingerprint).catch(() => null);

    let active = true;
    (async () => {
      const updates: Record<string, string> = {};
      for (const m of messages) {
        if (m.encryptedPayload && !decryptedIdsRef.current.has(m.id)) {
          decryptedIdsRef.current.add(m.id);
          const plain = await decryptFromPeer(user.id, peerPub, m.encryptedPayload);
          if (plain) updates[m.id] = plain;
        }
      }
      if (active && Object.keys(updates).length > 0) {
        setDecryptedMap((prev) => ({ ...prev, ...updates }));
      }
    })();
    return () => {
      active = false;
    };
  }, [user, activeConv?.peer?.identityPublicKey, messages]);

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !user || !composerText.trim()) return;
    setErrorBanner(null);
    setSending(true);
    try {
      if (editingMsg) {
        await editMessage(editingMsg.id, user.id, composerText.trim());
        setEditingMsg(null);
      } else {
        let bodyToSend = composerText.trim();
        let encryptedPayload: string | null = null;
        if (useE2EE && activeConv?.kind === 'direct' && activeConv.peer?.identityPublicKey) {
          const cipher = await encryptForPeer(user.id, activeConv.peer.identityPublicKey, bodyToSend);
          if (cipher) {
            encryptedPayload = cipher;
            bodyToSend = '';
          }
        }
        await sendMessage({
          conversationId: selectedId,
          senderId: user.id,
          messageType: 'text',
          body: bodyToSend,
          encryptedPayload,
          replyToMessageId: replyTo?.id || null,
        });
        setReplyTo(null);
      }
      setComposerText('');
      sendTyping(selectedId, false);
      queryClient.invalidateQueries({ queryKey: ['messages', selectedId] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err: unknown) {
      setErrorBanner((err as Error).message || 'Falha ao enviar mensagem.');
    } finally {
      setSending(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedId || !user) return;
    if (file.size > 50 * 1024 * 1024) {
      setErrorBanner('O ficheiro excede o limite de 50 MB.');
      return;
    }
    setSending(true);
    setErrorBanner(null);
    try {
      const messageType = file.type.startsWith('image/')
        ? 'image'
        : file.type.startsWith('video/')
          ? 'video'
          : file.type.startsWith('audio/')
            ? 'audio'
            : 'document';

      await sendMessage({
        conversationId: selectedId,
        senderId: user.id,
        messageType,
        body: '',
        attachment: {
          blob: file,
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
        },
      });
      queryClient.invalidateQueries({ queryKey: ['messages', selectedId] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['conversation-files', selectedId] });
    } catch (err: unknown) {
      setErrorBanner((err as Error).message || 'Não foi possível enviar o ficheiro.');
    } finally {
      setSending(false);
    }
  };

  const toggleVoiceRecording = async () => {
    if (!selectedId || !user) return;
    if (recording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setRecording(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        try {
          await sendMessage({
            conversationId: selectedId,
            senderId: user.id,
            messageType: 'voice',
            body: '',
            attachment: {
              blob,
              fileName: `voz-${Date.now()}.webm`,
              mimeType: 'audio/webm',
            },
          });
          queryClient.invalidateQueries({ queryKey: ['messages', selectedId] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
        } catch (err: unknown) {
          setErrorBanner((err as Error).message || 'Não foi possível enviar a nota de voz.');
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      setErrorBanner('Permissão de microfone recusada ou indisponível neste dispositivo.');
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    if (!user) return;
    await softDeleteMessage(messageId, user.id);
    queryClient.invalidateQueries({ queryKey: ['messages', selectedId] });
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
  };

  const handlePinMessage = async (msg: Message) => {
    if (!user) return;
    await togglePinMessage(msg.id, user.id, msg.isPinned);
    queryClient.invalidateQueries({ queryKey: ['messages', selectedId] });
  };

  const forwardToConversation = async (targetConvId: string) => {
    if (!forwardingMsg || !user) return;
    const text = decryptedMap[forwardingMsg.id] || forwardingMsg.body || 'Mensagem reencaminhada';
    await sendMessage({
      conversationId: targetConvId,
      senderId: user.id,
      messageType: 'text',
      body: text,
      forwardedFromMessageId: forwardingMsg.id,
    });
    setForwardingMsg(null);
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
    if (targetConvId === selectedId) {
      queryClient.invalidateQueries({ queryKey: ['messages', selectedId] });
    }
  };

  const blockPeer = async () => {
    if (!activeConv?.peer) return;
    await blockUser(activeConv.peer.id);
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
    queryClient.invalidateQueries({ queryKey: ['contacts'] });
    queryClient.invalidateQueries({ queryKey: ['blocked-users'] });
  };

  const handleToggleReaction = async (messageId: string, emoji: string) => {
    setReactingMsgId(null);
    try {
      await toggleMessageReaction(messageId, emoji);
      queryClient.invalidateQueries({ queryKey: ['messages', selectedId] });
    } catch (err: unknown) {
      setErrorBanner((err as Error).message || 'Não foi possível reagir à mensagem.');
    }
  };

  const handleToggleMuteConv = async () => {
    if (!activeConv) return;
    try {
      await setConversationMuted(activeConv.id, !activeConv.isMuted);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err: unknown) {
      setErrorBanner((err as Error).message || 'Não foi possível atualizar o silêncio da conversa.');
    }
  };

  const handleToggleArchiveConv = async () => {
    if (!activeConv) return;
    try {
      const nextArchived = !activeConv.isArchived;
      await setConversationArchived(activeConv.id, nextArchived);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      if (nextArchived) {
        setSearchParams({});
      }
    } catch (err: unknown) {
      setErrorBanner((err as Error).message || 'Não foi possível arquivar a conversa.');
    }
  };

  const archivedCount = conversations.filter((c) => c.isArchived).length;
  const filteredConversations = conversations.filter((c) => {
    if (Boolean(c.isArchived) !== showArchived) return false;
    const label = c.kind === 'group' ? c.group?.name || '' : c.peer?.fullName || '';
    return label.toLowerCase().includes(listFilter.toLowerCase());
  });

  const pinnedMessages = messages.filter((m) => m.isPinned && !m.deletedAt);
  const typingUsers = selectedId ? typingByConv[selectedId] || [] : [];

  return (
    <div className="h-full flex bg-white dark:bg-[#101C1E] overflow-hidden">
      {/* Left Conversation List */}
      <section
        className={`${
          selectedId ? 'hidden md:flex' : 'flex'
        } flex-col w-full md:w-80 lg:w-88 shrink-0 border-r border-black/8 dark:border-white/8 bg-[#F4F7F7]/50 dark:bg-[#192A2C]/40`}
      >
        <div className="p-4 border-b border-black/6 dark:border-white/8 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-lg font-bold">Conversas</h1>
            {(archivedCount > 0 || showArchived) && (
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                  showArchived
                    ? 'bg-[#087E8B] text-white'
                    : 'bg-black/5 dark:bg-white/8 text-[#748486] hover:text-[#172A2C] dark:hover:text-white'
                }`}
              >
                <Archive className="w-3 h-3" />
                {showArchived ? 'Ver ativas' : `Arquivadas (${archivedCount})`}
              </button>
            )}
          </div>
          <div className="relative">
            <Search className="w-4 h-4 text-[#748486] absolute left-3 top-2.5" />
            <input
              type="search"
              value={listFilter}
              onChange={(e) => setListFilter(e.target.value)}
              placeholder="Pesquisar conversas..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-[#101C1E] text-xs focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-black/5 dark:divide-white/6">
          {filteredConversations.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#748486] space-y-2">
              <p>Sem conversas disponíveis.</p>
              <p>Convide um contacto na secção Convites para começar.</p>
            </div>
          ) : (
            filteredConversations.map((conv) => {
              const title = conv.kind === 'group' ? conv.group?.name || 'Grupo' : conv.peer?.fullName || 'Contacto';
              const avatar = conv.kind === 'group' ? conv.group?.avatarUrl : conv.peer?.avatarUrl;
              const isSelected = conv.id === selectedId;
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => setSearchParams({ c: conv.id })}
                  className={`w-full px-4 py-3.5 flex items-center gap-3 text-left transition-colors ${
                    isSelected
                      ? 'bg-[#087E8B]/12 dark:bg-[#42B8B0]/15'
                      : 'hover:bg-black/4 dark:hover:bg-white/4'
                  }`}
                >
                  <Avatar name={title} src={avatar} size="md" online={conv.peer?.online} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold truncate">{title}</p>
                      {conv.lastMessageAt && (
                        <span className="text-[11px] text-[#748486] font-mono-nums tabular-nums shrink-0">
                          {new Date(conv.lastMessageAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-0.5">
                      <p className="text-xs text-[#748486] truncate">
                        {typingByConv[conv.id]?.length
                          ? 'A escrever...'
                          : conv.lastMessage?.body || 'Sem mensagens'}
                      </p>
                      {conv.unreadCount > 0 && (
                        <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#087E8B] text-white text-[10px] font-mono-nums font-bold flex items-center justify-center shrink-0">
                          {conv.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Center Message Thread */}
      {activeConv ? (
        <section className="flex-1 flex flex-col min-w-0 h-full">
          {/* Chat Header */}
          <header className="h-16 px-4 flex items-center justify-between gap-3 border-b border-black/8 dark:border-white/8 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setSearchParams({})}
                className="md:hidden p-2 -ml-2 rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <Avatar
                name={activeConv.kind === 'group' ? activeConv.group?.name || 'Grupo' : activeConv.peer?.fullName || 'Contacto'}
                src={activeConv.kind === 'group' ? activeConv.group?.avatarUrl : activeConv.peer?.avatarUrl}
                size="md"
                online={activeConv.peer?.online}
              />
              <div className="min-w-0">
                <h2 className="font-display text-sm font-bold truncate">
                  {activeConv.kind === 'group' ? activeConv.group?.name : activeConv.peer?.fullName}
                </h2>
                <p className="text-xs text-[#748486] truncate">
                  {typingUsers.length > 0
                    ? 'A escrever...'
                    : activeConv.kind === 'group'
                      ? `${activeConv.memberCount} participantes`
                      : activeConv.peer?.online
                        ? 'Online agora'
                        : activeConv.peer?.lastSeenAt
                          ? `Visto ${new Date(activeConv.peer.lastSeenAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                          : 'Conversa privada'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {activeConv.kind === 'direct' && activeConv.peer?.identityPublicKey && (
                <button
                  type="button"
                  onClick={() => setUseE2EE((v) => !v)}
                  title={useE2EE ? 'Cifragem E2EE ativa (texto 1:1)' : 'Cifragem E2EE desativada'}
                  className={`p-2 rounded-lg text-xs inline-flex items-center gap-1 transition-colors ${
                    useE2EE
                      ? 'text-[#087E8B] dark:text-[#42B8B0] bg-[#087E8B]/10'
                      : 'text-[#748486] hover:bg-black/5 dark:hover:bg-white/5'
                  }`}
                >
                  <Lock className="w-4 h-4" />
                  <span className="hidden lg:inline">E2EE</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleToggleMuteConv}
                title={activeConv.isMuted ? 'Ativar notificações' : 'Silenciar conversa'}
                className="p-2 rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5"
              >
                {activeConv.isMuted ? <BellOff className="w-4 h-4 text-[#087E8B]" /> : <Bell className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={handleToggleArchiveConv}
                title={activeConv.isArchived ? 'Desarquivar conversa' : 'Arquivar conversa'}
                className="p-2 rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5"
              >
                {activeConv.isArchived ? <ArchiveRestore className="w-4 h-4 text-[#087E8B]" /> : <Archive className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => setShowInChatSearch((s) => !s)}
                aria-label="Pesquisar na conversa"
                className="p-2 rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5"
              >
                <Search className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setShowInfo((s) => !s)}
                aria-label="Detalhes da conversa"
                className="p-2 rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5"
              >
                <Info className="w-4 h-4" />
              </button>
            </div>
          </header>

          {/* In-chat Search Bar */}
          {showInChatSearch && (
            <div className="px-4 py-2.5 border-b border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] flex items-center gap-2">
              <Search className="w-4 h-4 text-[#748486]" />
              <input
                type="search"
                value={inChatQuery}
                onChange={(e) => setInChatQuery(e.target.value)}
                placeholder="Pesquisar mensagens nesta conversa..."
                className="flex-1 bg-transparent text-xs focus:outline-none"
              />
              {inChatQuery && (
                <span className="text-xs text-[#748486] tabular-nums">{searchResults.length} resultados</span>
              )}
              <button type="button" onClick={() => setShowInChatSearch(false)}>
                <X className="w-4 h-4 text-[#748486]" />
              </button>
            </div>
          )}

          {/* Pinned Messages Banner */}
          {pinnedMessages.length > 0 && (
            <div className="px-4 py-2 border-b border-black/6 dark:border-white/8 bg-[#087E8B]/6 text-xs flex items-center gap-2">
              <Pin className="w-3.5 h-3.5 text-[#087E8B] dark:text-[#42B8B0] shrink-0" />
              <span className="truncate font-medium">
                Fixada: {decryptedMap[pinnedMessages[0].id] || pinnedMessages[0].body || 'Anexo'}
              </span>
            </div>
          )}

          {/* Messages Scroll Area */}
          <div className="flex-1 overflow-y-auto px-4 py-5 space-y-3 bg-[#F4F7F7]/40 dark:bg-[#101C1E]">
            {(showInChatSearch && inChatQuery.trim() ? searchResults : messages).map((m) => {
              if (m.messageType === 'system') {
                return (
                  <div key={m.id} className="text-center text-[11px] text-[#748486] py-1">
                    {m.body}
                  </div>
                );
              }
              const isOwn = m.senderId === user?.id;
              const displayBody = m.deletedAt
                ? 'Mensagem eliminada'
                : m.encryptedPayload
                  ? decryptedMap[m.id] || 'Mensagem cifrada (chave do dispositivo indisponível)'
                  : m.body;

              const repliedMsg = m.replyToMessageId ? messages.find((x) => x.id === m.replyToMessageId) : null;

              return (
                <div key={m.id} className={`flex ${isOwn ? 'justify-end' : 'justify-start'} group`}>
                  <div
                    className={`max-w-[82%] sm:max-w-[70%] rounded-xl px-3.5 py-2.5 space-y-1.5 ${
                      isOwn
                        ? 'bg-[#087E8B] text-white'
                        : 'bg-white dark:bg-[#192A2C] border border-black/8 dark:border-white/8 text-[#172A2C] dark:text-[#F4F7F7]'
                    }`}
                  >
                    {activeConv.kind === 'group' && !isOwn && (
                      <p className="text-[11px] font-semibold text-[#087E8B] dark:text-[#42B8B0]">{m.senderName}</p>
                    )}

                    {m.forwardedFromMessageId && (
                      <p className={`text-[10px] italic ${isOwn ? 'text-white/75' : 'text-[#748486]'}`}>
                        Reencaminhada
                      </p>
                    )}

                    {repliedMsg && (
                      <div
                        className={`px-2.5 py-1.5 rounded-lg text-xs ${
                          isOwn ? 'bg-black/15 text-white/90' : 'bg-[#F4F7F7] dark:bg-[#101C1E] text-[#748486]'
                        }`}
                      >
                        <p className="font-semibold text-[11px]">{repliedMsg.senderName}</p>
                        <p className="truncate">{decryptedMap[repliedMsg.id] || repliedMsg.body || 'Anexo'}</p>
                      </div>
                    )}

                    {m.attachments.map((att) => (
                      <div key={att.id} className="pt-0.5">
                        {att.mimeType.startsWith('image/') ? (
                          <PrivateImage src={att.url} alt={att.fileName} className="rounded-lg max-h-72 object-cover" />
                        ) : att.mimeType.startsWith('video/') ? (
                          <PrivateVideo src={att.url} className="rounded-lg max-h-72 w-full" />
                        ) : att.mimeType.startsWith('audio/') ? (
                          <PrivateAudio src={att.url} className="max-w-full" />
                        ) : (
                          <PrivateFileDownload src={att.url} fileName={att.fileName} fileSizeBytes={att.fileSizeBytes} />
                        )}
                      </div>
                    ))}

                    {displayBody && (
                      <p className={`text-sm whitespace-pre-wrap break-words ${m.deletedAt ? 'italic opacity-75' : ''}`}>
                        {displayBody}
                      </p>
                    )}

                    {/* Message Reactions Summary */}
                    {m.reactions && m.reactions.length > 0 && !m.deletedAt && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {Object.entries(
                          m.reactions.reduce<Record<string, { count: number; mine: boolean }>>((acc, r) => {
                            const entry = acc[r.emoji] || { count: 0, mine: false };
                            entry.count += 1;
                            if (r.user_id === user?.id) entry.mine = true;
                            acc[r.emoji] = entry;
                            return acc;
                          }, {}),
                        ).map(([emoji, info]) => (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => handleToggleReaction(m.id, emoji)}
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] transition-colors ${
                              isOwn
                                ? info.mine
                                  ? 'bg-white/25 text-white'
                                  : 'bg-black/15 text-white/90'
                                : info.mine
                                  ? 'bg-[#087E8B]/15 text-[#087E8B] dark:text-[#42B8B0]'
                                  : 'bg-[#F4F7F7] dark:bg-[#101C1E]'
                            }`}
                          >
                            <span>{emoji}</span>
                            <span className="tabular-nums">{info.count}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className={`flex items-center justify-between gap-3 pt-0.5 text-[10px] relative ${isOwn ? 'text-white/75' : 'text-[#748486]'}`}>
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        {m.encryptedPayload && <Lock className="w-2.5 h-2.5" />}
                        {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        {m.editedAt && ' · editada'}
                      </span>

                      <div className="flex items-center gap-1">
                        {!m.deletedAt && (
                          <div className="hidden group-hover:flex items-center gap-1 mr-1">
                            <button
                              type="button"
                              onClick={() => setReactingMsgId((cur) => (cur === m.id ? null : m.id))}
                              title="Reagir"
                            >
                              <Smile className="w-3 h-3" />
                            </button>
                            <button type="button" onClick={() => setReplyTo(m)} title="Responder">
                              <Reply className="w-3 h-3" />
                            </button>
                            <button type="button" onClick={() => setForwardingMsg(m)} title="Reencaminhar">
                              <Forward className="w-3 h-3" />
                            </button>
                            {isOwn && (
                              <button type="button" onClick={() => handlePinMessage(m)} title="Fixar">
                                <Pin className="w-3 h-3" />
                              </button>
                            )}
                            {isOwn && !m.encryptedPayload && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMsg(m);
                                  setComposerText(m.body);
                                }}
                                title="Editar"
                              >
                                <Edit3 className="w-3 h-3" />
                              </button>
                            )}
                            {isOwn && (
                              <button type="button" onClick={() => handleDeleteMessage(m.id)} title="Eliminar">
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        )}
                        {isOwn &&
                          (m.receipts?.some((r) => r.user_id !== user?.id && r.status === 'read') ? (
                            <span title="Lida">
                              <CheckCheck className="w-3.5 h-3.5 text-white" />
                            </span>
                          ) : (
                            <span title="Enviada">
                              <Check className="w-3.5 h-3.5 opacity-80" />
                            </span>
                          ))}
                      </div>

                      {reactingMsgId === m.id && (
                        <div className="absolute bottom-6 right-0 p-1.5 rounded-lg bg-white dark:bg-[#192A2C] border border-black/10 dark:border-white/10 shadow-lg flex gap-1 z-20 text-[#172A2C] dark:text-white">
                          {QUICK_EMOJIS.map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => handleToggleReaction(m.id, emoji)}
                              className="px-1.5 py-0.5 text-sm hover:bg-black/5 dark:hover:bg-white/10 rounded"
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={messagesEndRef} />
          </div>

          {errorBanner && (
            <div className="px-4 py-2 bg-red-500/10 text-red-600 dark:text-red-400 text-xs flex items-center justify-between">
              <span>{errorBanner}</span>
              <button type="button" onClick={() => setErrorBanner(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Reply / Edit Context Bar */}
          {(replyTo || editingMsg) && (
            <div className="px-4 py-2 border-t border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] flex items-center justify-between text-xs">
              <span className="truncate">
                {editingMsg
                  ? `A editar: ${editingMsg.body}`
                  : `Em resposta a ${replyTo?.senderName}: ${decryptedMap[replyTo!.id] || replyTo?.body || 'Anexo'}`}
              </span>
              <button
                type="button"
                onClick={() => {
                  setReplyTo(null);
                  setEditingMsg(null);
                  setComposerText('');
                }}
              >
                <X className="w-4 h-4 text-[#748486]" />
              </button>
            </div>
          )}

          {/* Message Composer */}
          {activeConv.isBlocked ? (
            <div className="p-4 border-t border-black/8 dark:border-white/8 text-center text-xs text-[#748486]">
              Não é possível enviar mensagens porque existe um bloqueio entre os utilizadores.
            </div>
          ) : (
            <form
              onSubmit={handleSendText}
              className="p-3 border-t border-black/8 dark:border-white/8 bg-white dark:bg-[#101C1E] flex items-center gap-2 relative"
            >
              {showEmojiPicker && (
                <div className="absolute bottom-16 left-3 p-2 rounded-xl bg-white dark:bg-[#192A2C] border border-black/10 dark:border-white/10 shadow-lg flex gap-1.5 z-20">
                  {QUICK_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => {
                        setComposerText((t) => `${t}${emoji}`);
                        setShowEmojiPicker(false);
                      }}
                      className="p-1.5 text-lg hover:bg-black/5 dark:hover:bg-white/5 rounded-lg"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowEmojiPicker((s) => !s)}
                aria-label="Emojis"
                className="p-2.5 rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white"
              >
                <Smile className="w-5 h-5" />
              </button>

              <label className="cursor-pointer p-2.5 rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white" title="Anexar fotografia, vídeo, áudio ou documento">
                <Paperclip className="w-5 h-5" />
                <input
                  type="file"
                  accept="image/*,video/*,audio/*,.pdf,.txt"
                  className="hidden"
                  onChange={handleFileUpload}
                />
              </label>

              <button
                type="button"
                onClick={toggleVoiceRecording}
                title={recording ? 'Parar gravação' : 'Mensagem de voz'}
                className={`p-2.5 rounded-lg transition-colors ${
                  recording ? 'bg-red-500 text-white' : 'text-[#748486] hover:text-[#172A2C] dark:hover:text-white'
                }`}
              >
                {recording ? <Square className="w-4 h-4" /> : <Mic className="w-5 h-5" />}
              </button>

              <input
                type="text"
                value={composerText}
                onChange={(e) => {
                  setComposerText(e.target.value);
                  if (selectedId) sendTyping(selectedId, e.target.value.length > 0);
                }}
                placeholder="Escreva uma mensagem privada..."
                className="flex-1 px-3.5 py-2.5 rounded-lg border border-black/10 dark:border-white/10 bg-[#F4F7F7] dark:bg-[#192A2C] text-sm focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
              />

              <button
                type="submit"
                disabled={sending || !composerText.trim()}
                aria-label="Enviar mensagem"
                className="p-2.5 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-50 text-white transition-colors"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          )}
        </section>
      ) : (
        <section className="hidden md:flex flex-1 items-center justify-center p-8 text-center">
          <div className="max-w-sm space-y-2">
            <Lock className="w-8 h-8 text-[#087E8B] dark:text-[#42B8B0] mx-auto" />
            <h2 className="font-display text-lg font-semibold">Selecione uma conversa</h2>
            <p className="text-xs text-[#748486]">
              Todas as mensagens são trocadas exclusivamente entre contactos autorizados.
            </p>
          </div>
        </section>
      )}

      {/* Optional Right Conversation Info Drawer */}
      {showInfo && activeConv && (
        <aside className="hidden lg:flex flex-col w-72 shrink-0 border-l border-black/8 dark:border-white/8 bg-[#F4F7F7]/60 dark:bg-[#192A2C]/50 p-5 overflow-y-auto space-y-6">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-bold">Informações</h3>
            <button type="button" onClick={() => setShowInfo(false)}>
              <X className="w-4 h-4 text-[#748486]" />
            </button>
          </div>

          {activeConv.peer && (
            <div className="space-y-3">
              <Avatar name={activeConv.peer.fullName} src={activeConv.peer.avatarUrl} size="xl" />
              <div>
                <p className="font-semibold text-sm">{activeConv.peer.fullName}</p>
                <p className="text-xs text-[#748486]">@{activeConv.peer.username}</p>
              </div>
              {peerFingerprint && (
                <div className="p-3 rounded-lg bg-white dark:bg-[#101C1E] border border-black/8 dark:border-white/8 space-y-1">
                  <p className="text-[11px] font-medium text-[#087E8B] dark:text-[#42B8B0]">Impressão E2EE (texto 1:1)</p>
                  <p className="font-mono-nums text-[11px]">{peerFingerprint}</p>
                </div>
              )}
              <button
                type="button"
                onClick={blockPeer}
                className="w-full py-2 px-3 rounded-lg border border-red-500/30 text-red-600 dark:text-red-400 text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:bg-red-500/10"
              >
                <Ban className="w-3.5 h-3.5" />
                Bloquear contacto
              </button>
            </div>
          )}

          {activeConv.kind === 'group' && activeConv.group && (
            <div className="space-y-3">
              <Avatar name={activeConv.group.name} src={activeConv.group.avatarUrl} size="xl" />
              <div>
                <p className="font-semibold text-sm">{activeConv.group.name}</p>
                <p className="text-xs text-[#748486]">{activeConv.memberCount} participantes</p>
                {activeConv.group.description && (
                  <p className="text-xs text-[#748486] mt-1">{activeConv.group.description}</p>
                )}
              </div>
              <div className="p-3 rounded-lg bg-white dark:bg-[#101C1E] border border-black/8 dark:border-white/8 text-[11px] text-[#748486]">
                Mensagens de grupo e anexos são protegidos em trânsito (TLS), por controlo RLS e URLs privados temporários.
              </div>
              <button
                type="button"
                onClick={() => navigate('/app/groups')}
                className="w-full py-2 px-3 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:bg-black/5 dark:hover:bg-white/5"
              >
                <Users className="w-3.5 h-3.5 text-[#087E8B]" />
                Gerir membros do grupo
              </button>
            </div>
          )}

          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-[#748486]">Ficheiros partilhados ({sharedFiles.length})</h4>
            {sharedFiles.length === 0 ? (
              <p className="text-xs text-[#748486]">Sem ficheiros partilhados.</p>
            ) : (
              <div className="space-y-2">
                {sharedFiles.slice(0, 10).map((f) => (
                  <PrivateFileDownload
                    key={f.id}
                    src={f.url}
                    fileName={f.fileName}
                    fileSizeBytes={f.fileSizeBytes}
                  />
                ))}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Forward Modal */}
      {forwardingMsg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-xl bg-white dark:bg-[#192A2C] border border-black/10 dark:border-white/10 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold">Reencaminhar mensagem</h3>
              <button type="button" onClick={() => setForwardingMsg(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-60 overflow-y-auto divide-y divide-black/6 dark:divide-white/8">
              {conversations.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => forwardToConversation(c.id)}
                  className="w-full py-2.5 px-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5 rounded-lg flex items-center justify-between"
                >
                  <span>{c.kind === 'group' ? c.group?.name : c.peer?.fullName}</span>
                  <FileUp className="w-4 h-4 text-[#087E8B]" />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
