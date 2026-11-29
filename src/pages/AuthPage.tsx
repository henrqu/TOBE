import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Eye, EyeOff, KeyRound, Lock, Mail, Upload, UserCheck } from 'lucide-react';
import { TobeLogo } from '../components/brand/TobeLogo';
import { useAuth } from '../hooks/useAuth';
import { apiRequest } from '../services/apiClient';

export const AuthPage: React.FC = () => {
  const { login, register, config, refreshProfile } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTarget = searchParams.get('redirect') || '/app';
  const verifyTokenParam = searchParams.get('verify');

  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>(
    searchParams.get('mode') === 'register' ? 'register' : 'login',
  );
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [devVerifyToken, setDevVerifyToken] = useState<string | null>(verifyTokenParam);
  const [submitting, setSubmitting] = useState(false);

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

  const handleConfirmEmailToken = async (tokenToVerify: string) => {
    setError(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: tokenToVerify }),
      });
      await refreshProfile();
      setDevVerifyToken(null);
      setInfo('Email confirmado com sucesso.');
      navigate(redirectTarget, { replace: true });
    } catch (err: unknown) {
      setError((err as Error).message || 'Não foi possível confirmar o email.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setSubmitting(true);

    try {
      if (mode === 'login') {
        await login(email, password);
        navigate(redirectTarget, { replace: true });
      } else if (mode === 'register') {
        const result = await register({ fullName, username, email, password, avatarDataUrl });
        if (result.devVerificationToken) {
          setDevVerifyToken(result.devVerificationToken);
          setInfo(result.verificationNotice);
        } else {
          navigate(redirectTarget, { replace: true });
        }
      } else {
        const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        setInfo(res.message);
      }
    } catch (err: unknown) {
      setError((err as Error).message || 'Ocorreu um erro inesperado.');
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
          {devVerifyToken ? (
            <div className="rounded-xl border border-black/10 dark:border-white/10 bg-[#F4F7F7] dark:bg-[#192A2C] p-6 space-y-4">
              <div className="flex items-center gap-2.5 text-[#087E8B] dark:text-[#42B8B0]">
                <CheckCircle2 className="w-5 h-5" />
                <h2 className="font-display text-lg font-semibold">Confirmar endereço de email</h2>
              </div>
              <p className="text-sm text-[#748486] dark:text-[#B4C2C4]">
                {info || 'Confirme o seu email para concluir a ativação segura da sua conta TOBE.'}
              </p>
              {error && (
                <p className="text-xs font-medium text-red-600 dark:text-red-400">{error}</p>
              )}
              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleConfirmEmailToken(devVerifyToken)}
                  className="flex-1 py-2.5 px-4 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-sm font-medium transition-colors"
                >
                  Confirmar email agora
                </button>
                <button
                  type="button"
                  onClick={() => navigate(redirectTarget, { replace: true })}
                  className="py-2.5 px-4 rounded-lg border border-black/10 dark:border-white/10 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                >
                  Continuar para a conta
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#F4F7F7] dark:bg-[#192A2C] mb-8">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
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

              <h2 className="font-display text-2xl font-bold tracking-tight">
                {mode === 'login' && 'Bem-vindo de volta'}
                {mode === 'register' && 'Criar conta privada TOBE'}
                {mode === 'forgot' && 'Recuperar palavra-passe'}
              </h2>
              <p className="mt-1.5 text-sm text-[#748486]">
                {mode === 'login' && 'Aceda às suas conversas e ligações privadas.'}
                {mode === 'register' && 'Registo seguro com email e nome de utilizador único.'}
                {mode === 'forgot' && 'Indique o email associado à sua conta.'}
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
                        value={username}
                        onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                        placeholder="mariana_silva"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#192A2C] text-sm font-mono-nums focus:outline-none focus:ring-2 focus:ring-[#087E8B]"
                      />
                    </div>
                  </>
                )}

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

                {mode !== 'forgot' && (
                  <div>
                    <label className="block text-xs font-medium text-[#748486] mb-1.5">Palavra-passe</label>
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

                {error && (
                  <div role="alert" className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-xs font-medium text-red-600 dark:text-red-400">
                    {error}
                  </div>
                )}

                {info && (
                  <div className="p-3 rounded-lg bg-[#087E8B]/10 border border-[#087E8B]/20 text-xs font-medium text-[#087E8B] dark:text-[#42B8B0]">
                    {info}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <span>
                    {submitting
                      ? 'A processar...'
                      : mode === 'login'
                        ? 'Entrar na TOBE'
                        : mode === 'register'
                          ? 'Criar conta'
                          : 'Enviar instruções'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              {config && !config.oauthConfigured && (
                <p className="mt-6 text-[11px] text-[#748486] leading-relaxed border-t border-black/8 dark:border-white/8 pt-4">
                  Fornecedores externos (Google/OAuth) ficam disponíveis quando configurados no painel do projeto Supabase.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
