import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Eye, EyeOff, KeyRound, Lock, Mail, RefreshCw, Upload, UserCheck } from 'lucide-react';
import { TobeLogo } from '../components/brand/TobeLogo';
import { useAuth } from '../hooks/useAuth';

export const AuthPage: React.FC = () => {
  const {
    login,
    register,
    resendConfirmationEmail,
    sendPasswordReset,
    updatePassword,
    isPasswordRecovery,
    clearPasswordRecovery,
    config,
    configError,
    authError,
    clearAuthError,
  } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawRedirect = searchParams.get('redirect');
  const redirectTarget =
    rawRedirect && rawRedirect.startsWith('/') && !rawRedirect.startsWith('//')
      ? rawRedirect
      : '/app';

  const initialMode =
    isPasswordRecovery || searchParams.get('mode') === 'reset'
      ? 'reset'
      : searchParams.get('mode') === 'register'
        ? 'register'
        : 'login';

  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset'>(initialMode);
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | undefined>();
  const [pendingConfirmEmail, setPendingConfirmEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const displayedError = error || authError;

  useEffect(() => {
    if (isPasswordRecovery) {
      setMode('reset');
    }
  }, [isPasswordRecovery]);

  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Selecione uma imagem JPEG, PNG ou WebP.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('A fotografia deve ter no máximo 5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAvatarDataUrl(reader.result);
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleResendConfirmation = async () => {
    const targetEmail = pendingConfirmEmail || email;
    if (!targetEmail) return;
    setError(null);
    clearAuthError();
    setInfo(null);
    setSubmitting(true);
    try {
      await resendConfirmationEmail(targetEmail);
      setInfo(`Reenviámos o email de confirmação para ${targetEmail}. Verifique a caixa de entrada e o spam.`);
    } catch (err: unknown) {
      setError((err as Error).message || 'Não foi possível reenviar o email de confirmação.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    clearAuthError();
    setInfo(null);
    setSubmitting(true);

    try {
      if (mode === 'login') {
        await login(email, password);
        navigate(redirectTarget, { replace: true });
      } else if (mode === 'register') {
        const result = await register({ fullName, username, email, password, avatarDataUrl });
        if (result.emailConfirmationRequired) {
          setPendingConfirmEmail(email.trim().toLowerCase());
          setInfo(result.verificationNotice);
        } else {
          navigate(redirectTarget, { replace: true });
        }
      } else if (mode === 'forgot') {
        await sendPasswordReset(email);
        setInfo('Se o endereço existir, receberá um email com instruções para redefinir a palavra-passe.');
      } else if (mode === 'reset') {
        if (password.length < 8) {
          throw new Error('A nova palavra-passe deve ter pelo menos 8 caracteres.');
        }
        if (password !== confirmPassword) {
          throw new Error('As palavras-passe não coincidem.');
        }
        await updatePassword(password);
        setInfo('Palavra-passe atualizada com sucesso.');
        navigate(redirectTarget, { replace: true });
      }
    } catch (err: unknown) {
      const msg = (err as Error).message || 'Ocorreu um erro inesperado.';
      setError(msg);
      if (msg.toLowerCase().includes('não confirmado') && email.trim()) {
        setPendingConfirmEmail(email.trim().toLowerCase());
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh w-full grid lg:grid-cols-12 bg-white dark:bg-[#101C1E] text-[#172A2C] dark:text-[#F4F7F7]">
      {/* Left Brand Column */}
      <div className="lg:col-span-5 bg-[#F4F7F7] dark:bg-[#192A2C] px-8 py-12 lg:px-14 lg:py-16 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-black/6 dark:border-white/8">
        <div>
          <TobeLogo size={36} />
          <h1 className="mt-10 font-display text-3xl lg:text-4xl font-bold tracking-tight text-balance leading-tight">
            Comunicação privada, simples e humana.
          </h1>
          <p className="mt-4 text-base text-[#748486] dark:text-[#A3B3B5] leading-relaxed max-w-md">
            Na TOBE, não existe diretório público nem pesquisa de desconhecidos. Cada ligação nasce apenas de um convite privado com aprovação mútua.
          </p>
        </div>

        <div className="mt-10 space-y-5">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-[#087E8B] dark:text-[#42B8B0] mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-semibold">Criptografia ponta a ponta no dispositivo</p>
              <p className="text-xs text-[#748486] mt-0.5">Chaves criptográficas geradas localmente para proteger as suas conversas diretas.</p>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <UserCheck className="w-5 h-5 text-[#087E8B] dark:text-[#42B8B0] mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-semibold">Aprovação mútua obrigatória</p>
              <p className="text-xs text-[#748486] mt-0.5">O destinatário aceita o convite e o remetente confirma antes da conversa abrir.</p>
            </div>
          </div>
          <p className="pt-4 text-xs font-medium text-[#087E8B] dark:text-[#42B8B0]">
            Be closer. Be together. Be TOBE.
          </p>
        </div>
      </div>

      {/* Right Auth Form Column */}
      <div className="lg:col-span-7 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-md">
          {!config.supabaseConfigured && (
            <div role="alert" className="mb-6 p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-300">
              {configError || (
                <>
                  Variáveis <span className="font-mono-nums">VITE_SUPABASE_URL</span> e{' '}
                  <span className="font-mono-nums">VITE_SUPABASE_ANON_KEY</span> não configuradas neste ambiente.
                </>
              )}
            </div>
          )}

          {pendingConfirmEmail ? (
            <div className="rounded-xl border border-black/10 dark:border-white/10 bg-[#F4F7F7] dark:bg-[#192A2C] p-6 space-y-4">
              <div className="flex items-center gap-2.5 text-[#087E8B] dark:text-[#42B8B0]">
                <CheckCircle2 className="w-5 h-5" />
                <h2 className="font-display text-lg font-semibold">Confirme o seu email</h2>
              </div>
              <p className="text-sm text-[#748486] dark:text-[#B4C2C4]">
                {info || `Enviámos um email de verificação para ${pendingConfirmEmail}. Abra o link recebido para ativar a sua conta TOBE.`}
              </p>
              {displayedError && (
                <p className="text-xs font-medium text-red-600 dark:text-red-400">{displayedError}</p>
              )}
              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleResendConfirmation}
                  className="flex-1 py-2.5 px-4 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <RefreshCw className="w-4 h-4" />
                  Reenviar confirmação
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingConfirmEmail(null);
                    setMode('login');
                    setError(null);
                    clearAuthError();
                    setInfo(null);
                  }}
                  className="py-2.5 px-4 rounded-lg border border-black/10 dark:border-white/10 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                >
                  Voltar ao login
                </button>
              </div>
            </div>
          ) : (
            <>
              {mode !== 'reset' && (
                <div className="flex items-center gap-1 p-1 rounded-lg bg-[#F4F7F7] dark:bg-[#192A2C] mb-8">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setError(null);
                      clearAuthError();
                      setInfo(null);
                    }}
                    className={`flex-1 py-2 text-sm font-medium rounded-md transition-colors ${
                      mode === 'login'
                        ? 'bg-white dark:bg-[#101C1E] text-[#172A2C] dark:text-[#F4F7F7] shadow-sm'
                        : 'text-[#748486] hover:text-[#172A2C] dark:hover:text-white'
                    }`}
                  >
                    Entrar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('register');
                      setError(null);
                      clearAuthError();
                      setInfo(null);
                    }}
                    className={`flex-1 py-2 text-sm font-medium rounded-md transition-colors ${
                      mode === 'register'
                        ? 'bg-white dark:bg-[#101C1E] text-[#172A2C] dark:text-[#F4F7F7] shadow-sm'
                        : 'text-[#748486] hover:text-[#172A2C] dark:hover:text-white'
                    }`}
                  >
                    Criar conta
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('forgot');
                      setError(null);
                      clearAuthError();
                      setInfo(null);
                    }}
                    className={`flex-1 py-2 text-sm font-medium rounded-md transition-colors ${
                      mode === 'forgot'
                        ? 'bg-white dark:bg-[#101C1E] text-[#172A2C] dark:text-[#F4F7F7] shadow-sm'
                        : 'text-[#748486] hover:text-[#172A2C] dark:hover:text-white'
                    }`}
                  >
                    Recuperar
                  </button>
                </div>
              )}

              <h2 className="font-display text-2xl font-bold tracking-tight">
                {mode === 'login' && 'Bem-vindo de volta'}
                {mode === 'register' && 'Criar conta privada TOBE'}
                {mode === 'forgot' && 'Recuperar palavra-passe'}
                {mode === 'reset' && 'Definir nova palavra-passe'}
              </h2>
              <p className="mt-1.5 text-sm text-[#748486]">
                {mode === 'login' && 'Aceda às suas conversas e ligações privadas.'}
                {mode === 'register' && 'Registo seguro com email, nome completo e nome de utilizador único.'}
                {mode === 'forgot' && 'Indique o email associado à sua conta para receber o link de recuperação.'}
                {mode === 'reset' && 'Introduza a nova palavra-passe da sua conta TOBE.'}
              </p>

              <form onSubmit={handleSubmit} className="mt-6 space-y-4">
                {mode === 'register' && (
                  <>
                    <div className="flex items-center gap-4">
                      <label className="cursor-pointer inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-[#F4F7F7] dark:hover:bg-[#192A2C] transition-colors">
                        <Upload className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />
                        <span>{avatarDataUrl ? 'Fotografia selecionada' : 'Fotografia opcional'}</span>
                        <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={handleAvatarChange} />
                      </label>
                      {avatarDataUrl && (
                        <img src={avatarDataUrl} alt="Pré-visualização" className="w-10 h-10 rounded-full object-cover" />
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[#748486] mb-1.5">Nome completo</label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Ex. Mariana Silva"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#192A2C] text-sm focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[#748486] mb-1.5">Nome de utilizador</label>
                      <input
                        type="text"
                        required
                        minLength={3}
                        maxLength={30}
                        value={username}
                        onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                        placeholder="mariana_silva"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#192A2C] text-sm font-mono-nums focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
                      />
                    </div>
                  </>
                )}

                {mode !== 'reset' && (
                  <div>
                    <label className="block text-xs font-medium text-[#748486] mb-1.5">Email</label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-[#748486] absolute left-3.5 top-3" />
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="nome@exemplo.com"
                        className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#192A2C] text-sm focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
                      />
                    </div>
                  </div>
                )}

                {mode !== 'forgot' && (
                  <div>
                    <label className="block text-xs font-medium text-[#748486] mb-1.5">
                      {mode === 'reset' ? 'Nova palavra-passe' : 'Palavra-passe'}
                    </label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-[#748486] absolute left-3.5 top-3" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Mínimo 8 caracteres"
                        className="w-full pl-10 pr-10 py-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#192A2C] text-sm focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((s) => !s)}
                        aria-label="Mostrar palavra-passe"
                        className="absolute right-3 top-2.5 text-[#748486] hover:text-[#172A2C] dark:hover:text-white"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {mode === 'reset' && (
                  <div>
                    <label className="block text-xs font-medium text-[#748486] mb-1.5">Confirmar palavra-passe</label>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repita a nova palavra-passe"
                      className="w-full px-3.5 py-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#192A2C] text-sm focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
                    />
                  </div>
                )}

                {displayedError && (
                  <div role="alert" className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-xs font-medium text-red-600 dark:text-red-400">
                    {displayedError}
                  </div>
                )}

                {info && (
                  <div className="p-3 rounded-lg bg-[#087E8B]/10 border border-[#087E8B]/20 text-xs font-medium text-[#087E8B] dark:text-[#42B8B0]">
                    {info}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || !config.supabaseConfigured}
                  className="w-full py-2.5 px-4 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <span>
                    {submitting
                      ? 'A processar...'
                      : mode === 'login'
                        ? 'Entrar na TOBE'
                        : mode === 'register'
                          ? 'Criar conta'
                          : mode === 'forgot'
                            ? 'Enviar email de recuperação'
                            : 'Guardar nova palavra-passe'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                {mode === 'reset' && (
                  <button
                    type="button"
                    onClick={() => {
                      clearPasswordRecovery();
                      setMode('login');
                    }}
                    className="w-full py-2 text-xs text-[#748486] hover:underline"
                  >
                    Cancelar e voltar ao login
                  </button>
                )}
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
