import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from './useAuth';

export function useRealtime() {
  const { token, user } = useAuth();
  const queryClient = useQueryClient();
  const wsRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [typingByConv, setTypingByConv] = useState<Record<string, string[]>>({});
  const typingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    if (!token || !user) {
      setConnected(false);
      return;
    }

    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (cancelled) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        ws.send(JSON.stringify({ event: 'auth', token }));
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as { event: string; payload?: Record<string, unknown> };
          switch (msg.event) {
            case 'auth:ok':
              setConnected(true);
              break;
            case 'message:new':
            case 'message:updated':
            case 'message:deleted':
            case 'message:reaction':
            case 'message:receipt': {
              const convId = msg.payload?.conversationId as string | undefined;
              queryClient.invalidateQueries({ queryKey: ['conversations'] });
              if (convId) {
                queryClient.invalidateQueries({ queryKey: ['messages', convId] });
              }
              queryClient.invalidateQueries({ queryKey: ['notifications'] });
              break;
            }
            case 'invite:updated':
              queryClient.invalidateQueries({ queryKey: ['contact-requests'] });
              queryClient.invalidateQueries({ queryKey: ['contacts'] });
              queryClient.invalidateQueries({ queryKey: ['conversations'] });
              queryClient.invalidateQueries({ queryKey: ['notifications'] });
              break;
            case 'contact:blocked':
              queryClient.invalidateQueries({ queryKey: ['contacts'] });
              queryClient.invalidateQueries({ queryKey: ['conversations'] });
              break;
            case 'group:updated':
              queryClient.invalidateQueries({ queryKey: ['groups'] });
              queryClient.invalidateQueries({ queryKey: ['conversations'] });
              break;
            case 'notification:new':
              queryClient.invalidateQueries({ queryKey: ['notifications'] });
              break;
            case 'presence:update':
              queryClient.invalidateQueries({ queryKey: ['contacts'] });
              queryClient.invalidateQueries({ queryKey: ['conversations'] });
              break;
            case 'typing': {
              const convId = msg.payload?.conversationId as string | undefined;
              const typingUserId = msg.payload?.userId as string | undefined;
              const isTyping = Boolean(msg.payload?.isTyping);
              if (!convId || !typingUserId || typingUserId === user.id) break;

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
              break;
            }
          }
        } catch {
          // ignore malformed event
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (!cancelled) {
          const delay = Math.min(1000 * Math.pow(2, attempt), 15000);
          attempt += 1;
          reconnectTimer = setTimeout(connect, delay);
        }
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      Object.values(typingTimers.current).forEach(clearTimeout);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [token, user, queryClient]);

  const sendTyping = useCallback((conversationId: string, isTyping: boolean) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ event: 'typing', payload: { conversationId, isTyping } }));
    }
  }, []);

  return { connected, typingByConv, sendTyping };
}
