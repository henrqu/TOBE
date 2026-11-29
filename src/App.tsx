import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppShell } from './components/layout/AppShell';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { useRealtime } from './hooks/useRealtime';
import { AdminPage } from './pages/AdminPage';
import { AuthPage } from './pages/AuthPage';
import { CallsPage } from './pages/CallsPage';
import { ChatsPage } from './pages/ChatsPage';
import { ContactsPage } from './pages/ContactsPage';
import { GroupsPage } from './pages/GroupsPage';
import { HomePage } from './pages/HomePage';
import { InviteAcceptPage } from './pages/InviteAcceptPage';
import { InvitesPage } from './pages/InvitesPage';
import { SettingsPage } from './pages/SettingsPage';
import { StatusesPage } from './pages/StatusesPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
    },
  },
});

const PrivateWorkspace: React.FC = () => {
  const { user, isLoading, isPasswordRecovery } = useAuth();
  const { connected, typingByConv, onlineUserIds, sendTyping } = useRealtime();

  if (isLoading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-white dark:bg-[#101C1E] text-sm text-[#748486]">
        A iniciar TOBE...
      </div>
    );
  }

  if (!user || isPasswordRecovery) {
    return <Navigate to="/" replace />;
  }

  return (
    <Routes>
      <Route element={<AppShell realtimeConnected={connected} />}>
        <Route index element={<HomePage onlineUserIds={onlineUserIds} />} />
        <Route
          path="chats"
          element={
            <ChatsPage
              typingByConv={typingByConv}
              onlineUserIds={onlineUserIds}
              sendTyping={sendTyping}
            />
          }
        />
        <Route path="contacts" element={<ContactsPage onlineUserIds={onlineUserIds} />} />
        <Route path="groups" element={<GroupsPage />} />
        <Route path="statuses" element={<StatusesPage />} />
        <Route path="calls" element={<CallsPage />} />
        <Route path="invites" element={<InvitesPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="admin" element={<AdminPage />} />
      </Route>
    </Routes>
  );
};

const PublicGate: React.FC = () => {
  const { user, isLoading, isPasswordRecovery } = useAuth();
  const [searchParams] = useSearchParams();
  if (isLoading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-white dark:bg-[#101C1E] text-sm text-[#748486]">
        A iniciar TOBE...
      </div>
    );
  }
  if (user && !isPasswordRecovery) {
    const rawRedirect = searchParams.get('redirect');
    const target =
      rawRedirect && rawRedirect.startsWith('/') && !rawRedirect.startsWith('//')
        ? rawRedirect
        : '/app';
    return <Navigate to={target} replace />;
  }
  return <AuthPage />;
};

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<PublicGate />} />
            <Route path="/invite/:token" element={<InviteAcceptPage />} />
            <Route path="/app/*" element={<PrivateWorkspace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
