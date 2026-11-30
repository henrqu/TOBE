import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabaseClient } from '../services/supabaseClient';
import { useAuth } from './useAuth';

export function useRealtime() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const queryClient = useQueryClient();
  const channelRef = useRef<RealtimeChannel | null>(null);
  const [connected, setConnected] = useState(false);
  const [typingByConv, setTypingByConv] = useState<Record<string, string[]>>({});
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());
  const typingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase || !userId) {
      setConnected(false);
      setOnlineUserIds(new Set());
      return;
    }

    const dbChannel = supabase
      .channel(`tobe-db-${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'messages' },
        (payload) => {
          const record = (payload.new || payload.old) as { conversation_id?: string } | null;
          const convId = record?.conversation_id;
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
          if (convId) {
            queryClient.invalidateQueries({ queryKey: ['messages', convId] });
            queryClient.invalidateQueries({ queryKey: ['conversation-files', convId] });
          } else {
            queryClient.invalidateQueries({ queryKey: ['messages'] });
          }
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'message_reactions' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['messages'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'message_receipts' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['messages'] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'conversations' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'conversation_members', filter: `user_id=eq.${userId}` },
        () => {
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
          queryClient.invalidateQueries({ queryKey: ['groups'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'contact_requests' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
          queryClient.invalidateQueries({ queryKey: ['invitations'] });
          queryClient.invalidateQueries({ queryKey: ['contacts'] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
          queryClient.invalidateQueries({ queryKey: ['notifications'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'contacts', filter: `user_id=eq.${userId}` },
        () => {
          queryClient.invalidateQueries({ queryKey: ['contacts'] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
          queryClient.invalidateQueries({ queryKey: ['statuses'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'blocked_users' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['blocked-users'] });
          queryClient.invalidateQueries({ queryKey: ['contacts'] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
          queryClient.invalidateQueries({ queryKey: ['statuses'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'groups' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['groups'] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'group_members' },
        (payload) => {
          const record = (payload.new || payload.old) as { group_id?: string } | null;
          queryClient.invalidateQueries({ queryKey: ['groups'] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
          if (record?.group_id) {
            queryClient.invalidateQueries({ queryKey: ['group-members', record.group_id] });
          } else {
            queryClient.invalidateQueries({ queryKey: ['group-members'] });
          }
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'group_invitations' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['group-invitations'] });
          queryClient.invalidateQueries({ queryKey: ['groups'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'statuses' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['statuses'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'status_views' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['statuses'] });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        () => {
          queryClient.invalidateQueries({ queryKey: ['notifications'] });
          queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
          queryClient.invalidateQueries({ queryKey: ['invitations'] });
          queryClient.invalidateQueries({ queryKey: ['contacts'] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
        },
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'profiles' },
        () => {
          queryClient.invalidateQueries({ queryKey: ['contacts'] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
          queryClient.invalidateQueries({ queryKey: ['group-members'] });
          queryClient.invalidateQueries({ queryKey: ['statuses'] });
        },
      )
      .subscribe((status) => {
        setConnected(status === 'SUBSCRIBED');
      });

    const presenceTypingChannel = supabase.channel('tobe-live-presence', {
      config: { presence: { key: userId } },
    });

    presenceTypingChannel
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        const convId = payload?.conversationId as string | undefined;
        const typingUserId = payload?.userId as string | undefined;
        const isTyping = Boolean(payload?.isTyping);
        if (!convId || !typingUserId || typingUserId === userId) return;

        const timerKey = `${convId}:${typingUserId}`;
        if (typingTimers.current[timerKey]) {
          clearTimeout(typingTimers.current[timerKey]);
        }

        setTypingByConv((prev) => {
          const current = new Set(prev[convId] || []);
          if (isTyping) current.add(typingUserId);
          else current.delete(typingUserId);
          return { ...prev, [convId]: Array.from(current) };
        });

        if (isTyping) {
          typingTimers.current[timerKey] = setTimeout(() => {
            setTypingByConv((prev) => ({
              ...prev,
              [convId]: (prev[convId] || []).filter((id) => id !== typingUserId),
            }));
          }, 4000);
        }
      })
      .on('presence', { event: 'sync' }, () => {
        const state = presenceTypingChannel.presenceState();
        setOnlineUserIds(new Set(Object.keys(state)));
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await presenceTypingChannel.track({ online_at: new Date().toISOString() }).catch(() => null);
        }
      });

    channelRef.current = presenceTypingChannel;

    return () => {
      Object.values(typingTimers.current).forEach(clearTimeout);
      typingTimers.current = {};
      supabase.removeChannel(dbChannel);
      supabase.removeChannel(presenceTypingChannel);
      channelRef.current = null;
      setConnected(false);
    };
  }, [userId, queryClient]);

  const sendTyping = useCallback(
    (conversationId: string, isTyping: boolean) => {
      if (!channelRef.current || !userId) return;
      channelRef.current
        .send({
          type: 'broadcast',
          event: 'typing',
          payload: { conversationId, userId, isTyping },
        })
        .catch(() => null);
    },
    [userId],
  );

  return { connected, typingByConv, onlineUserIds, sendTyping };
}
