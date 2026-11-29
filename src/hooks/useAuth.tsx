import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiRequest, getAccessToken, setAccessToken } from '../services/apiClient';
import { ensureDeviceKeyPair } from '../services/e2ee';
import type { AppConfigStatus, UserProfile } from '../types/tobe';

interface AuthContextValue {
  user: UserProfile | null;
  token: string | null;
  config: AppConfigStatus | null;
  isLoading: boolean;
  themeMode: 'light' | 'dark' | 'system';
  setThemeMode: (mode: 'light' | 'dark' | 'system') => void;
  login: (email: string, password: string) => Promise<void>;
  register: (payload: {
    fullName: string;
    username: string;
    email: string;
    password: string;
    avatarDataUrl?: string;
  }) => Promise<{ verificationNotice: string; devVerificationToken?: string }>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function applyThemeToDocument(mode: 'light' | 'dark' | 'system') {
  const root = document.documentElement;
  if (mode === 'dark') {
    root.classList.add('dark');
  } else if (mode === 'light') {
    root.classList.remove('dark');
  } else {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.classList.toggle('dark', prefersDark);
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setTokenState] = useState<string | null>(null);
  const [config, setConfig] = useState<AppConfigStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [themeMode, setThemeModeState] = useState<'light' | 'dark' | 'system'>('light');

  useEffect(() => {
    applyThemeToDocument(themeMode);
    if (themeMode === 'system') {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      const listener = () => applyThemeToDocument('system');
      mql.addEventListener('change', listener);
      return () => mql.removeEventListener('change', listener);
    }
  }, [themeMode]);

  useEffect(() => {
    apiRequest<AppConfigStatus>('/api/auth/config')
      .then(setConfig)
      .catch(() => null)
      .finally(() => setIsLoading(false));
  }, []);

  const syncE2EEKey = useCallback(async (profile: UserProfile) => {
    try {
      const { publicKeyB64 } = await ensureDeviceKeyPair(profile.id);
      if (profile.identityPublicKey !== publicKeyB64) {
        await apiRequest('/api/profiles/me', {
          method: 'PATCH',
          body: JSON.stringify({ identityPublicKey: publicKeyB64 }),
        });
      }
    } catch {
      // Non-blocking if WebCrypto unavailable
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!getAccessToken()) return;
    const profile = await apiRequest<UserProfile>('/api/profiles/me');
    setUser(profile);
    if (profile.settings?.theme) {
      setThemeModeState(profile.settings.theme === 'system' ? 'light' : profile.settings.theme);
    }
    await syncE2EEKey(profile);
  }, [syncE2EEKey]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await apiRequest<{ accessToken: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setAccessToken(res.accessToken);
      setTokenState(res.accessToken);
      const profile = await apiRequest<UserProfile>('/api/profiles/me');
      setUser(profile);
      if (profile.settings?.theme && profile.settings.theme !== 'system') {
        setThemeModeState(profile.settings.theme);
      }
      await syncE2EEKey(profile);
    },
    [syncE2EEKey],
  );

  const register = useCallback(
    async (payload: {
      fullName: string;
      username: string;
      email: string;
      password: string;
      avatarDataUrl?: string;
    }) => {
      const res = await apiRequest<{
        accessToken: string;
        verificationNotice: string;
        devVerificationToken?: string;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setAccessToken(res.accessToken);
      setTokenState(res.accessToken);
      const profile = await apiRequest<UserProfile>('/api/profiles/me');
      setUser(profile);
      await syncE2EEKey(profile);
      return {
        verificationNotice: res.verificationNotice,
        devVerificationToken: res.devVerificationToken,
      };
    },
    [syncE2EEKey],
  );

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore network error during logout
    }
    setAccessToken(null);
    setTokenState(null);
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  const setThemeMode = useCallback(
    (mode: 'light' | 'dark' | 'system') => {
      setThemeModeState(mode);
      if (getAccessToken()) {
        apiRequest('/api/profiles/settings', {
          method: 'PATCH',
          body: JSON.stringify({ theme: mode }),
        }).catch(() => null);
      }
    },
    [],
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        config,
        isLoading,
        themeMode,
        setThemeMode,
        login,
        register,
        logout,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
