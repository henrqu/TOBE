import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { ensureDeviceKeyPair } from '../services/e2ee';
import { getSupabaseClient, isSupabaseConfigured } from '../services/supabaseClient';
import {
  fetchMyProfile,
  requireSupabase,
  touchLastSeen,
  updateMyProfile,
  uploadMyAvatar,
} from '../services/supabaseData';
import type { AppConfigStatus, UserProfile } from '../types/tobe';

interface AuthContextValue {
  user: UserProfile | null;
  token: string | null;
  config: AppConfigStatus;
  isLoading: boolean;
  isPasswordRecovery: boolean;
  clearPasswordRecovery: () => void;
  themeMode: 'light' | 'dark' | 'system';
  setThemeMode: (mode: 'light' | 'dark' | 'system') => void;
  login: (email: string, password: string) => Promise<void>;
  register: (payload: {
    fullName: string;
    username: string;
    email: string;
    password: string;
    avatarDataUrl?: string;
  }) => Promise<{ emailConfirmationRequired: boolean; verificationNotice: string }>;
  resendConfirmationEmail: (email: string) => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  updatePassword: (newPassword: string) => Promise<void>;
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

function mapAuthError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err || 'Erro de autenticação.');
  const lower = message.toLowerCase();
  if (lower.includes('invalid login credentials')) {
    return new Error('Email ou palavra-passe inválidos.');
  }
  if (lower.includes('email not confirmed')) {
    return new Error('Email ainda não confirmado. Verifique a sua caixa de correio ou reenvie a confirmação.');
  }
  if (lower.includes('user already registered')) {
    return new Error('Este endereço de email já está registado.');
  }
  if (lower.includes('profiles_username_format')) {
    return new Error('O nome de utilizador deve ter entre 3 e 30 caracteres (a-z, 0-9, _).');
  }
  if (lower.includes('duplicate key') && lower.includes('username')) {
    return new Error('Este nome de utilizador já está a ser utilizado.');
  }
  return new Error(message);
}

const APP_CONFIG_STATUS: AppConfigStatus = {
  supabaseConfigured: isSupabaseConfigured,
  smtpConfigured: isSupabaseConfigured,
  oauthConfigured: false,
  webrtcTurnConfigured: false,
  stripeConfigured: false,
  webPushConfigured: false,
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setTokenState] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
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

  const syncE2EEKey = useCallback(async (profile: UserProfile) => {
    try {
      const { publicKeyB64 } = await ensureDeviceKeyPair(profile.id);
      if (profile.identityPublicKey !== publicKeyB64) {
        await updateMyProfile(profile.id, { identityPublicKey: publicKeyB64 });
      }
    } catch {
      // Non-blocking if WebCrypto is unavailable in current browser context
    }
  }, []);

  const hydrateFromSession = useCallback(
    async (session: Session | null) => {
      if (!session?.user) {
        setTokenState(null);
        setUser(null);
        return;
      }
      setTokenState(session.access_token);
      const profile = await fetchMyProfile(session.user);
      setUser(profile);
      await syncE2EEKey(profile);
      touchLastSeen(profile.id).catch(() => null);
    },
    [syncE2EEKey],
  );

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setIsLoading(false);
      return;
    }

    let mounted = true;

    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        if (!mounted) return;
        if (data.session) {
          try {
            await hydrateFromSession(data.session);
          } catch {
            if (mounted) {
              setTokenState(null);
              setUser(null);
            }
          }
        }
      })
      .finally(() => {
        if (mounted) setIsLoading(false);
      });

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      }
      if (event === 'SIGNED_OUT' || !session) {
        setTokenState(null);
        setUser(null);
        queryClient.clear();
        return;
      }
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        hydrateFromSession(session).catch(() => null);
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [hydrateFromSession, queryClient]);

  const refreshProfile = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase) return;
    const { data } = await supabase.auth.getUser();
    if (!data.user) return;
    const profile = await fetchMyProfile(data.user);
    setUser(profile);
    await syncE2EEKey(profile);
  }, [syncE2EEKey]);

  const login = useCallback(
    async (email: string, password: string) => {
      const supabase = requireSupabase();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error || !data.session) {
        throw mapAuthError(error || new Error('Não foi possível iniciar sessão.'));
      }
      try {
        await hydrateFromSession(data.session);
      } catch (err) {
        throw mapAuthError(err);
      }
    },
    [hydrateFromSession],
  );

  const register = useCallback(
    async (payload: {
      fullName: string;
      username: string;
      email: string;
      password: string;
      avatarDataUrl?: string;
    }) => {
      const supabase = requireSupabase();
      const cleanFullName = payload.fullName.trim();
      const cleanUsername = payload.username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
      const cleanEmail = payload.email.trim().toLowerCase();

      if (cleanUsername.length < 3 || cleanUsername.length > 30) {
        throw new Error('O nome de utilizador deve ter entre 3 e 30 caracteres (a-z, 0-9, _).');
      }
      if (cleanFullName.length < 1) {
        throw new Error('Indique o seu nome completo.');
      }

      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password: payload.password,
        options: {
          emailRedirectTo: `${window.location.origin}/`,
          data: {
            full_name: cleanFullName,
            username: cleanUsername,
          },
        },
      });

      if (error) {
        throw mapAuthError(error);
      }

      if (!data.session) {
        return {
          emailConfirmationRequired: true,
          verificationNotice: `Enviámos um link de confirmação para ${cleanEmail}. Confirme o seu email antes de entrar.`,
        };
      }

      if (payload.avatarDataUrl && data.user) {
        await uploadMyAvatar(data.user.id, payload.avatarDataUrl).catch(() => null);
      }

      await hydrateFromSession(data.session);
      return {
        emailConfirmationRequired: false,
        verificationNotice: 'Conta criada com sucesso.',
      };
    },
    [hydrateFromSession],
  );

  const resendConfirmationEmail = useCallback(async (email: string) => {
    const supabase = requireSupabase();
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: email.trim().toLowerCase(),
      options: {
        emailRedirectTo: `${window.location.origin}/`,
      },
    });
    if (error) throw mapAuthError(error);
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    const supabase = requireSupabase();
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
      redirectTo: `${window.location.origin}/?mode=reset`,
    });
    if (error) throw mapAuthError(error);
  }, []);

  const updatePassword = useCallback(async (newPassword: string) => {
    const supabase = requireSupabase();
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw mapAuthError(error);
    setIsPasswordRecovery(false);
  }, []);

  const logout = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut().catch(() => null);
    }
    setTokenState(null);
    setUser(null);
    setIsPasswordRecovery(false);
    queryClient.clear();
  }, [queryClient]);

  const setThemeMode = useCallback((mode: 'light' | 'dark' | 'system') => {
    setThemeModeState(mode);
  }, []);

  const clearPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        config: APP_CONFIG_STATUS,
        isLoading,
        isPasswordRecovery,
        clearPasswordRecovery,
        themeMode,
        setThemeMode,
        login,
        register,
        resendConfirmationEmail,
        sendPasswordReset,
        updatePassword,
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
