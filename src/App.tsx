import React, { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TobeLogo } from './components/brand/TobeLogo';
import { ErrorBoundary } from './components/common/ErrorBoundary';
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

const StartupLoadingScreen: React.FC = () => {
  const { retrySession, logout, authError } = useAuth();
  const [showRecovery, setShowRecovery] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setShowRecovery(true), 3500);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="min-h-dvh w-full flex flex-col items-center justify-center bg-white dark:bg-[#101C1E] text-[#172A2C] dark:text-[#F4F7F7] px-6 text-center">
      <TobeLogo size={36} />
      <p className="mt-5 text-sm font-medium text-[#748486]">A iniciar TOBE...</p>
      {authError && (
        <p className="mt-3 max-w-sm text-xs text-red-600 dark:text-red-400">{authError}</p>
      )}
      {showRecovery && (
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => void retrySession()}
            className="px-4 py-2 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-xs font-medium transition-colors"
          >
            Tentar novamente
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            className="px-4 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          >
            Ir para o login
          </button>
        </div>
      )}
    </div>
  );
};

const AuthenticatedWorkspace: React.FC = () => {
  const { connected, typingByConv, onlineUserIds, sendTyping } = useRealtime();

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
        <Route path="*" element={<Navigate to="/app" replace />} />
      </Route>
    </Routes>
  );
};

const PrivateWorkspace: React.FC = () => {
  const { user, isLoading, isPasswordRecovery } = useAuth();

  if (isLoading) {
    return <StartupLoadingScreen />;
  }

  if (!user || isPasswordRecovery) {
    return <Navigate to="/" replace />;
  }

  return <AuthenticatedWorkspace />;
};

const PublicGate: React.FC = () => {
  const { user, isLoading, isPasswordRecovery } = useAuth();
  const [searchParams] = useSearchParams();

  if (isLoading) {
    return <StartupLoadingScreen />;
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
    <ErrorBoundary>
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
    </ErrorBoundary>
  );
}
