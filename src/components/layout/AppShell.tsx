import React, { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  CircleDot,
  Home,
  Link2,
  LogOut,
  MessageSquare,
  Moon,
  Phone,
  Settings,
  Shield,
  Sun,
  Users,
  UserPlus,
} from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import {
  fetchConversations,
  fetchMyContactRequests,
  fetchMyGroupInvitations,
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../../services/supabaseData';
import { TobeLogo } from '../brand/TobeLogo';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { Avatar } from '../common/PrivateMedia';
import { OfflineIndicator, PWAInstallButton } from '../common/PWAInstallButton';

interface AppShellProps {
  realtimeConnected: boolean;
}

export const AppShell: React.FC<AppShellProps> = ({ realtimeConnected }) => {
  const { user, logout, themeMode, setThemeMode } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [notifOpen, setNotifOpen] = useState(false);

  const { data: conversations = [] } = useQuery({
    queryKey: ['conversations'],
    queryFn: () => fetchConversations(user!.id),
    enabled: Boolean(user),
  });

  const { data: requests = [] } = useQuery({
    queryKey: ['contact-requests'],
    queryFn: () => fetchMyContactRequests(user!.id),
    enabled: Boolean(user),
  });

  const { data: groupInvites = [] } = useQuery({
    queryKey: ['group-invitations'],
    queryFn: () => fetchMyGroupInvitations(),
    enabled: Boolean(user),
  });

  const { data: notifications = [] } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => fetchNotifications(user!.id),
    enabled: Boolean(user),
  });

  const unreadChats = conversations.reduce(
    (acc, c) => acc + (c.isArchived ? 0 : c.unreadCount || 0),
    0,
  );
  const pendingApprovals = requests.filter(
    (r) => r.state === 'pending_initiator' && r.direction === 'outgoing',
  ).length;
  const pendingGroupInvites = groupInvites.filter((gi) => gi.status === 'pending').length;
  const unreadNotifs = notifications.filter((n) => !n.isRead).length;

  const markAllRead = async () => {
    if (!user) return;
    await markAllNotificationsRead(user.id);
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
  };

  const handleNotificationClick = async (n: (typeof notifications)[number]) => {
    setNotifOpen(false);
    if (!n.isRead) {
      await markNotificationRead(n.id).catch(() => null);
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    }
    if (n.kind === 'contact_request') {
      navigate('/app/invites');
    } else if (n.kind === 'group_invite') {
      navigate('/app/groups');
    } else if (n.kind === 'status_view') {
      navigate('/app/statuses');
    } else if (n.kind === 'message' || n.kind === 'invite_accepted' || n.kind === 'group_join') {
      navigate(n.referenceId ? `/app/chats?c=${n.referenceId}` : '/app/chats');
    }
  };

  const desktopNav = [
    { to: '/app', label: 'Início', icon: Home, end: true },
    { to: '/app/chats', label: 'Conversas', icon: MessageSquare, badge: unreadChats },
    { to: '/app/contacts', label: 'Contactos', icon: Users },
    { to: '/app/groups', label: 'Grupos', icon: UserPlus, badge: pendingGroupInvites },
    { to: '/app/statuses', label: 'Estados', icon: CircleDot },
    { to: '/app/calls', label: 'Chamadas', icon: Phone },
    { to: '/app/invites', label: 'Convites', icon: Link2, badge: pendingApprovals },
    { to: '/app/settings', label: 'Definições', icon: Settings },
  ];

  const mobileNav = [
    { to: '/app/chats', label: 'Conversas', icon: MessageSquare, badge: unreadChats },
    { to: '/app/contacts', label: 'Contactos', icon: Users },
    { to: '/app/groups', label: 'Grupos', icon: UserPlus, badge: pendingGroupInvites },
    { to: '/app/statuses', label: 'Estados', icon: CircleDot },
    { to: '/app/settings', label: 'Perfil', icon: Settings },
  ];

  return (
    <div className="h-dvh w-full flex bg-white dark:bg-[#101C1E] text-[#172A2C] dark:text-[#F4F7F7] overflow-hidden">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex flex-col w-60 shrink-0 bg-[#F4F7F7] dark:bg-[#192A2C] border-r border-black/8 dark:border-white/8">
        <div className="h-16 px-5 flex items-center justify-between border-b border-black/6 dark:border-white/8">
          <TobeLogo size={30} />
          <span
            title={realtimeConnected ? 'Sincronização em tempo real ativa' : 'A sincronizar ligação'}
            className="text-[11px] font-medium text-[#748486]"
          >
            {realtimeConnected ? 'Sincronizado' : 'A ligar'}
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {desktopNav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-[#087E8B] text-white'
                      : 'text-[#172A2C] dark:text-[#E2EAEB] hover:bg-black/5 dark:hover:bg-white/6'
                  }`
                }
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.badge ? (
                  <span className="text-xs font-mono-nums font-semibold tabular-nums opacity-90">
                    {item.badge}
                  </span>
                ) : null}
              </NavLink>
            );
          })}

          {user?.isPlatformAdmin && (
            <NavLink
              to="/app/admin"
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#087E8B] text-white'
                    : 'text-[#172A2C] dark:text-[#E2EAEB] hover:bg-black/5 dark:hover:bg-white/6'
                }`
              }
            >
              <Shield className="w-4 h-4 shrink-0" />
              <span>Administração</span>
            </NavLink>
          )}
        </nav>

        <div className="p-3 border-t border-black/6 dark:border-white/8 space-y-2">
          {user && (
            <div className="flex items-center gap-3 px-2 py-1.5">
              <Avatar name={user.fullName} src={user.avatarUrl} size="sm" online={realtimeConnected} />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold truncate">{user.fullName}</p>
                <p className="text-[11px] text-[#748486] truncate">@{user.username}</p>
              </div>
              <button
                type="button"
                onClick={logout}
                title="Terminar sessão"
                className="p-2 rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/8 transition-colors"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top Utility Header */}
        <header className="h-14 px-4 md:px-6 flex items-center justify-between gap-4 border-b border-black/8 dark:border-white/8 bg-white dark:bg-[#101C1E] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="md:hidden">
              <TobeLogo size={26} />
            </div>
            <p className="hidden md:block text-xs text-[#748486] truncate">
              Be closer. Be together. Be TOBE.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />

            <button
              type="button"
              onClick={() => setThemeMode(themeMode === 'dark' ? 'light' : 'dark')}
              aria-label="Alternar tema claro/escuro"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white hover:bg-[#F4F7F7] dark:hover:bg-[#192A2C] transition-colors"
            >
              {themeMode === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((o) => !o)}
                aria-label="Notificações"
                className="relative min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[#748486] hover:text-[#172A2C] dark:hover:text-white hover:bg-[#F4F7F7] dark:hover:bg-[#192A2C] transition-colors"
              >
                <Bell className="w-4 h-4" />
                {unreadNotifs > 0 && (
                  <span className="absolute top-1.5 right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-[#087E8B] text-white text-[10px] font-mono-nums font-semibold flex items-center justify-center">
                    {unreadNotifs}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 max-h-96 overflow-y-auto rounded-xl bg-white dark:bg-[#192A2C] border border-black/10 dark:border-white/10 shadow-xl z-50">
                  <div className="px-4 py-3 flex items-center justify-between border-b border-black/8 dark:border-white/8">
                    <span className="text-sm font-semibold">Notificações</span>
                    {unreadNotifs > 0 && (
                      <button
                        type="button"
                        onClick={markAllRead}
                        className="text-xs font-medium text-[#087E8B] dark:text-[#42B8B0] hover:underline"
                      >
                        Marcar como lidas
                      </button>
                    )}
                  </div>
                  {notifications.length === 0 ? (
                    <p className="p-6 text-center text-xs text-[#748486]">Sem notificações recentes.</p>
                  ) : (
                    <div className="divide-y divide-black/6 dark:divide-white/6">
                      {notifications.slice(0, 15).map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => handleNotificationClick(n)}
                          className={`w-full text-left px-4 py-3 hover:bg-[#F4F7F7] dark:hover:bg-white/5 transition-colors ${
                            !n.isRead ? 'bg-[#087E8B]/5 dark:bg-[#42B8B0]/8' : ''
                          }`}
                        >
                          <p className="text-xs font-semibold text-[#172A2C] dark:text-[#F4F7F7]">{n.title}</p>
                          <p className="text-xs text-[#748486] mt-0.5 line-clamp-2">{n.body}</p>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Scrollable / Workspace Outlet */}
        <main className="flex-1 min-h-0 overflow-y-auto pb-16 md:pb-0">
          <ErrorBoundary>
            <Outlet />
          </ErrorBoundary>
        </main>

        {/* Mobile Bottom Tab Bar */}
        <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-white/95 dark:bg-[#192A2C]/95 backdrop-blur-md border-t border-black/8 dark:border-white/8 grid grid-cols-5 items-center">
          {mobileNav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `relative flex flex-col items-center justify-center min-h-[44px] text-[10px] font-medium transition-colors ${
                    isActive ? 'text-[#087E8B] dark:text-[#42B8B0]' : 'text-[#748486]'
                  }`
                }
              >
                <Icon className="w-5 h-5" />
                <span className="mt-1">{item.label}</span>
                {item.badge ? (
                  <span className="absolute top-1 right-4 text-[10px] font-mono-nums font-bold text-[#087E8B] dark:text-[#42B8B0]">
                    {item.badge}
                  </span>
                ) : null}
              </NavLink>
            );
          })}
        </nav>
      </div>

      <OfflineIndicator />
    </div>
  );
};
