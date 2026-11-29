import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session, User } from '@supabase/supabase-js';
import { ensureDeviceKeyPair } from '../services/e2ee';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  supabaseConfigError,
  supabaseInitError,
} from '../services/supabaseClient';
import {
  fetchMyProfile,
  requireSupabase,
  touchLastSeen,
  updateMyProfile,
  uploadMyAvatar,
} from '../services/supabaseData';
import type { AppConfigStatus, UserProfile } from '../types/tobe';

const AUTH_INIT_TIMEOUT_MS = 8000;

interface AuthContextValue {
  user: UserProfile | null;
  token: string | null;
  config: AppConfigStatus;
  configError: string | null;
  authError: string | null;
  clearAuthError: () => void;
  isLoading: boolean;
  loadingTimedOut: boolean;
  retrySession: () => Promise<void>;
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

export function mapAuthError(err: unknown): Error {
  const rawMessage =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message || '')
      : String(err || '');
  const rawCode =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const status =
    err && typeof err === 'object' && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : undefined;

  const message = rawMessage.trim() || 'Erro de autenticação.';
  const lower = `${message} ${rawCode}`.toLowerCase();

  if (lower.includes('invalid login credentials') || lower.includes('invalid_credentials')) {
    return new Error('Email ou palavra-passe inválidos.');
  }
  if (lower.includes('email not confirmed') || lower.includes('email_not_confirmed')) {
    return new Error(
      'Email ainda não confirmado. Verifique a sua caixa de correio ou reenvie o link de confirmação.',
    );
  }
  if (
    lower.includes('user already registered') ||
    lower.includes('already been registered') ||
    lower.includes('email_exists')
  ) {
    return new Error(
      'Este endereço de email já está registado. Tente iniciar sessão ou recuperar a palavra-passe.',
    );
  }
  if (lower.includes('signup_disabled') || lower.includes('signups not allowed')) {
    return new Error('O registo de novas contas está desativado nas definições do Supabase Auth.');
  }
  if (
    lower.includes('over_email_send_rate_limit') ||
    lower.includes('email rate limit') ||
    lower.includes('rate limit') ||
    status === 429
  ) {
    return new Error(
      'Foram efetuadas demasiadas tentativas num curto período. Aguarde alguns minutos e tente novamente.',
    );
  }
  if (lower.includes('weak_password') || lower.includes('password should be at least')) {
    return new Error('A palavra-passe é demasiado fraca. Utilize pelo menos 8 caracteres.');
  }
  if (lower.includes('same_password') || lower.includes('new password should be different')) {
    return new Error('A nova palavra-passe deve ser diferente da palavra-passe atual.');
  }
  if (
    lower.includes('otp_expired') ||
    lower.includes('token has expired') ||
    lower.includes('email link is invalid or has expired') ||
    lower.includes('invalid flow state')
  ) {
    return new Error(
      'O link de confirmação ou recuperação expirou ou já foi utilizado. Solicite um novo link.',
    );
  }
  if (lower.includes('database error saving new user')) {
    return new Error(
      'Erro na base de dados ao criar o perfil do utilizador. Confirme que a tabela public.profiles e o trigger de criação automática em auth.users estão ativos no Supabase.',
    );
  }
  if (lower.includes('profiles_id_fkey') || lower.includes('foreign key constraint')) {
    return new Error(
      'A sessão atual não corresponde a um utilizador válido em auth.users. Termine sessão e volte a entrar.',
    );
  }
  if (
    lower.includes('could not find the table') ||
    lower.includes('pgrst205') ||
    lower.includes('42p01') ||
    (lower.includes('relation') && lower.includes('profiles') && lower.includes('does not exist'))
  ) {
    return new Error(
      'A tabela public.profiles ainda não existe no Supabase. Execute a migração SQL no Supabase SQL Editor antes de autenticar utilizadores.',
    );
  }
  if (status === 404 || lower.includes('404') || lower.includes('not found')) {
    return new Error(
      'Serviço de autenticação não encontrado (404). Verifique se VITE_SUPABASE_URL aponta para o projeto Supabase correto e faça redeploy.',
    );
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('load failed') ||
    lower.includes('fetch')
  ) {
    return new Error(
      'Não foi possível contactar o servidor Supabase. Verifique a sua ligação à internet e o valor de VITE_SUPABASE_URL.',
    );
  }
  if (lower.includes('profiles_username_format')) {
    return new Error('O nome de utilizador deve ter entre 3 e 30 caracteres (a-z, 0-9, _).');
  }
  if (lower.includes('duplicate key') && lower.includes('username')) {
    return new Error('Este nome de utilizador já está a ser utilizado.');
  }
  if (lower.includes('user_banned') || lower.includes('conta encontra-se suspensa')) {
    return new Error('Esta conta encontra-se suspensa.');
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

function readUrlAuthState(): { errorMessage: string | null; isRecoveryLink: boolean } {
  if (typeof window === 'undefined') {
    return { errorMessage: null, isRecoveryLink: false };
  }

  const searchParams = new URLSearchParams(window.location.search);
  const hashRaw = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
  const hashParams = new URLSearchParams(hashRaw);

  const errDesc =
    searchParams.get('error_description') ||
    hashParams.get('error_description') ||
    searchParams.get('error') ||
    hashParams.get('error');

  const type = searchParams.get('type') || hashParams.get('type') || searchParams.get('mode');
  const isRecoveryLink = type === 'recovery' || type === 'reset';

  if (errDesc) {
    // Clean stale error parameters so page reloads do not show an old error again.
    searchParams.delete('error');
    searchParams.delete('error_code');
    searchParams.delete('error_description');
    const cleanSearch = searchParams.toString();
    const nextUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}`;
    window.history.replaceState(null, '', nextUrl);
    return { errorMessage: mapAuthError(errDesc).message, isRecoveryLink };
  }

  return { errorMessage: null, isRecoveryLink };
}

function clearRecoveryUrlParams() {
  if (typeof window === 'undefined') return;
  const searchParams = new URLSearchParams(window.location.search);
  let changed = false;
  for (const key of ['mode', 'type', 'code', 'token_hash']) {
    if (searchParams.has(key)) {
      searchParams.delete(key);
      changed = true;
    }
  }
  const cleanHash = window.location.hash.includes('type=recovery') ? '' : window.location.hash;
  if (changed || cleanHash !== window.location.hash) {
    const cleanSearch = searchParams.toString();
    const nextUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${cleanHash}`;
    window.history.replaceState(null, '', nextUrl);
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setTokenState] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadingTimedOut, setLoadingTimedOut] = useState(false);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [themeMode, setThemeModeState] = useState<'light' | 'dark' | 'system'>('light');

  const hydratedUserIdRef = useRef<string | null>(null);
  const inflightHydrationRef = useRef<{
    key: string;
    promise: Promise<UserProfile>;
  } | null>(null);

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
      // Non-blocking if WebCrypto or IndexedDB is unavailable in current browser context
    }
  }, []);

  const hydrateFromSession = useCallback(
    async (
      session: Session | null,
      options?: { authUser?: User; forceRefresh?: boolean },
    ) => {
      const targetUser = options?.authUser ?? session?.user;
      if (!session || !targetUser?.id) {
        hydratedUserIdRef.current = null;
        setTokenState(null);
        setUser(null);
        return null;
      }

      const key = `${targetUser.id}:${session.access_token.slice(-16)}`;
      if (!options?.forceRefresh && inflightHydrationRef.current?.key === key) {
        return inflightHydrationRef.current.promise;
      }

      const promise = (async () => {
        setTokenState(session.access_token);
        const profile = await fetchMyProfile(targetUser);
        hydratedUserIdRef.current = profile.id;
        setUser(profile);
        setAuthError(null);
        // Run background syncs asynchronously so storage/network never blocks rendering or login
        void syncE2EEKey(profile);
        void touchLastSeen(profile.id).catch(() => null);
        return profile;
      })().finally(() => {
        if (inflightHydrationRef.current?.key === key) {
          inflightHydrationRef.current = null;
        }
      });

      inflightHydrationRef.current = { key, promise };
      return promise;
    },
    [syncE2EEKey],
  );

  const resolveInitialSession = useCallback(
    async (isCancelled: () => boolean) => {
      const supabase = getSupabaseClient();
      if (!supabase) {
        if (!isCancelled()) {
          if (supabaseInitError) setAuthError(supabaseInitError);
          setIsLoading(false);
        }
        return;
      }

      setLoadingTimedOut(false);
      let timeoutTriggered = false;
      const timer = setTimeout(() => {
        if (!isCancelled()) {
          timeoutTriggered = true;
          setLoadingTimedOut(true);
          setAuthError(
            'A inicialização da sessão demorou demasiado tempo. Verifique a sua ligação ou inicie sessão novamente.',
          );
          setIsLoading(false);
        }
      }, AUTH_INIT_TIMEOUT_MS);

      try {
        const { data, error } = await supabase.auth.getSession();
        if (isCancelled() || timeoutTriggered) return;

        if (error) {
          setAuthError(mapAuthError(error).message);
          return;
        }

        if (data.session) {
          const { data: userData, error: userError } = await supabase.auth.getUser();
          if (isCancelled() || timeoutTriggered) return;

          if (userError || !userData.user?.id) {
            const errStatus = (userError as { status?: number } | null)?.status;
            const errMsg = (userError?.message || '').toLowerCase();
            const isInvalidSession =
              errStatus === 401 ||
              errStatus === 403 ||
              errStatus === 404 ||
              errMsg.includes('user from sub claim') ||
              errMsg.includes('invalid jwt') ||
              errMsg.includes('session') ||
              errMsg.includes('not found');

            if (isInvalidSession || !userError) {
              await supabase.auth.signOut({ scope: 'local' }).catch(() => null);
              if (!isCancelled()) {
                hydratedUserIdRef.current = null;
                setTokenState(null);
                setUser(null);
              }
              return;
            }
          }

          try {
            await hydrateFromSession(data.session, {
              authUser: userData.user ?? data.session.user,
            });
          } catch (err) {
            if (!isCancelled()) {
              hydratedUserIdRef.current = null;
              setTokenState(null);
              setUser(null);
              setAuthError(mapAuthError(err).message);
            }
          }
        }
      } catch (err) {
        if (!isCancelled() && !timeoutTriggered) {
          setAuthError(mapAuthError(err).message);
        }
      } finally {
        clearTimeout(timer);
        if (!isCancelled()) setIsLoading(false);
      }
    },
    [hydrateFromSession],
  );

  useEffect(() => {
    const { errorMessage, isRecoveryLink } = readUrlAuthState();
    if (errorMessage) {
      setAuthError(errorMessage);
    }
    if (isRecoveryLink) {
      setIsPasswordRecovery(true);
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      if (supabaseInitError) setAuthError(supabaseInitError);
      setIsLoading(false);
      return;
    }

    let mounted = true;
    void resolveInitialSession(() => !mounted);

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      if (event === 'INITIAL_SESSION') {
        return;
      }
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      }
      if (event === 'SIGNED_OUT' || !session) {
        hydratedUserIdRef.current = null;
        setTokenState(null);
        setUser(null);
        queryClient.clear();
        return;
      }
      if (event === 'TOKEN_REFRESHED') {
        setTokenState(session.access_token);
        if (hydratedUserIdRef.current === session.user.id) {
          return;
        }
      }
      if (event === 'SIGNED_IN' && hydratedUserIdRef.current === session.user.id) {
        setTokenState(session.access_token);
        return;
      }
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        hydrateFromSession(session, { forceRefresh: event === 'USER_UPDATED' }).catch((err) => {
          if (mounted) {
            hydratedUserIdRef.current = null;
            setTokenState(null);
            setUser(null);
            setAuthError(mapAuthError(err).message);
          }
        });
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [hydrateFromSession, queryClient, resolveInitialSession]);

  const retrySession = useCallback(async () => {
    setAuthError(null);
    setIsLoading(true);
    await resolveInitialSession(() => false);
  }, [resolveInitialSession]);

  const refreshProfile = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase) return;
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user?.id) return;
    const profile = await fetchMyProfile(data.user);
    hydratedUserIdRef.current = profile.id;
    setUser(profile);
    void syncE2EEKey(profile);
  }, [syncE2EEKey]);

  const login = useCallback(
    async (email: string, password: string) => {
      setAuthError(null);
      const supabase = requireSupabase();
      const cleanEmail = email.trim().toLowerCase();
      if (!cleanEmail || !password) {
        throw new Error('Indique o email e a palavra-passe.');
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (error || !data.session || !data.user?.id) {
        throw mapAuthError(error || new Error('Não foi possível iniciar sessão.'));
      }
      try {
        await hydrateFromSession(data.session, { authUser: data.user });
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
      setAuthError(null);
      const supabase = requireSupabase();
      const cleanFullName = payload.fullName.trim();
      const cleanUsername = payload.username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
      const cleanEmail = payload.email.trim().toLowerCase();

      if (cleanUsername.length < 3 || cleanUsername.length > 30) {
        throw new Error('O nome de utilizador deve ter entre 3 e 30 caracteres (a-z, 0-9, _).');
      }
      if (cleanFullName.length < 1 || cleanFullName.length > 80) {
        throw new Error('Indique o seu nome completo (até 80 caracteres).');
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        throw new Error('Indique um endereço de email válido.');
      }
      if (payload.password.length < 8) {
        throw new Error('A palavra-passe deve ter pelo menos 8 caracteres.');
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

      if (!data.user?.id) {
        throw new Error('Não foi possível obter o identificador do utilizador após o registo.');
      }

      // When email confirmation is enabled and the email is already registered,
      // Supabase returns user with identities: [] and session: null instead of an error.
      if (
        !data.session &&
        Array.isArray(data.user.identities) &&
        data.user.identities.length === 0
      ) {
        throw new Error(
          'Este endereço de email já está registado. Tente iniciar sessão ou recuperar a palavra-passe.',
        );
      }

      if (!data.session) {
        return {
          emailConfirmationRequired: true,
          verificationNotice: `Enviámos um link de confirmação para ${cleanEmail}. Confirme o seu email antes de entrar.`,
        };
      }

      // Always reference the authenticated user ID returned by supabase.auth.signUp().
      const signedUpUserId = data.user.id;

      if (payload.avatarDataUrl) {
        await uploadMyAvatar(signedUpUserId, payload.avatarDataUrl).catch(() => null);
      }

      try {
        await hydrateFromSession(data.session, {
          authUser: data.user,
          forceRefresh: Boolean(payload.avatarDataUrl),
        });
      } catch (err) {
        throw mapAuthError(err);
      }

      return {
        emailConfirmationRequired: false,
        verificationNotice: 'Conta criada com sucesso.',
      };
    },
    [hydrateFromSession],
  );

  const resendConfirmationEmail = useCallback(async (email: string) => {
    setAuthError(null);
    const supabase = requireSupabase();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      throw new Error('Indique o endereço de email para reenviar a confirmação.');
    }
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: cleanEmail,
      options: {
        emailRedirectTo: `${window.location.origin}/`,
      },
    });
    if (error) throw mapAuthError(error);
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    setAuthError(null);
    const supabase = requireSupabase();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      throw new Error('Indique o seu endereço de email.');
    }
    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: `${window.location.origin}/?mode=reset`,
    });
    if (error) throw mapAuthError(error);
  }, []);

  const updatePassword = useCallback(async (newPassword: string) => {
    setAuthError(null);
    const supabase = requireSupabase();
    if (newPassword.length < 8) {
      throw new Error('A nova palavra-passe deve ter pelo menos 8 caracteres.');
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw mapAuthError(error);
    clearRecoveryUrlParams();
    setIsPasswordRecovery(false);
  }, []);

  const logout = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut().catch(() => null);
    }
    hydratedUserIdRef.current = null;
    setTokenState(null);
    setUser(null);
    setAuthError(null);
    setIsPasswordRecovery(false);
    clearRecoveryUrlParams();
    queryClient.clear();
  }, [queryClient]);

  const setThemeMode = useCallback((mode: 'light' | 'dark' | 'system') => {
    setThemeModeState(mode);
  }, []);

  const clearPasswordRecovery = useCallback(() => {
    clearRecoveryUrlParams();
    setIsPasswordRecovery(false);
  }, []);

  const clearAuthError = useCallback(() => {
    setAuthError(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        config: APP_CONFIG_STATUS,
        configError: supabaseConfigError || supabaseInitError,
        authError,
        clearAuthError,
        isLoading,
        loadingTimedOut,
        retrySession,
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
