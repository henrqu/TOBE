import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Check, Crown, Home, KeyRound, LogOut, Shield, Trash2, Upload } from 'lucide-react';
import { Avatar } from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import { apiRequest } from '../services/apiClient';
import type { PlanCatalogItem, SessionInfo } from '../types/tobe';

interface SpacesResponse {
  families: Array<{ id: string; name: string; myRole: string; memberCount: number }>;
  schools: Array<{ id: string; name: string; domain: string; isVerified: boolean; myRole: string; memberCount: number }>;
}

export const SettingsPage: React.FC = () => {
  const { user, refreshProfile, themeMode, setThemeMode, logout } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [fullName, setFullName] = useState(user?.fullName || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [statusText, setStatusText] = useState(user?.statusText || '');
  const [profileMsg, setProfileMsg] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passMsg, setPassMsg] = useState<string | null>(null);

  const [familyName, setFamilyName] = useState('');
  const [schoolName, setSchoolName] = useState('');
  const [schoolDomain, setSchoolDomain] = useState('');

  const [adminPasscode, setAdminPasscode] = useState('');
  const [adminMsg, setAdminMsg] = useState<string | null>(null);

  const { data: sessions = [] } = useQuery({
    queryKey: ['sessions'],
    queryFn: () => apiRequest<SessionInfo[]>('/api/auth/sessions'),
  });

  const { data: plansData } = useQuery({
    queryKey: ['plans'],
    queryFn: () => apiRequest<{ stripeConfigured: boolean; plans: PlanCatalogItem[] }>('/api/plans'),
  });

  const { data: spaces } = useQuery({
    queryKey: ['spaces'],
    queryFn: () => apiRequest<SpacesResponse>('/api/spaces'),
  });

  const { data: adminBootstrap } = useQuery({
    queryKey: ['admin-bootstrap'],
    queryFn: () =>
      apiRequest<{ isAdmin: boolean; adminExists: boolean; requiresClaimSetup: boolean; envPasscodeConfigured: boolean }>(
        '/api/admin/bootstrap-status',
      ),
  });

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    await apiRequest('/api/profiles/me', {
      method: 'PATCH',
      body: JSON.stringify({ fullName, bio, statusText }),
    });
    await refreshProfile();
    setProfileMsg('Perfil atualizado.');
  };

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      await apiRequest('/api/profiles/avatar', {
        method: 'POST',
        body: JSON.stringify({ dataUrl: reader.result }),
      });
      await refreshProfile();
    };
    reader.readAsDataURL(file);
  };

  const updatePrivacy = async (patch: Record<string, boolean>) => {
    await apiRequest('/api/profiles/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    await refreshProfile();
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassMsg(null);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setPassMsg('Palavra-passe alterada com sucesso.');
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
    } catch (err: unknown) {
      setPassMsg((err as Error).message || 'Erro ao alterar palavra-passe.');
    }
  };

  const revokeSession = async (id: string) => {
    await apiRequest(`/api/auth/sessions/${id}`, { method: 'DELETE' });
    queryClient.invalidateQueries({ queryKey: ['sessions'] });
  };

  const createFamilySpace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!familyName.trim()) return;
    await apiRequest('/api/spaces/family', {
      method: 'POST',
      body: JSON.stringify({ name: familyName }),
    });
    setFamilyName('');
    queryClient.invalidateQueries({ queryKey: ['spaces'] });
  };

  const createSchoolSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schoolName.trim()) return;
    await apiRequest('/api/spaces/school', {
      method: 'POST',
      body: JSON.stringify({ name: schoolName, domain: schoolDomain }),
    });
    setSchoolName('');
    setSchoolDomain('');
    queryClient.invalidateQueries({ queryKey: ['spaces'] });
  };

  const claimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminMsg(null);
    try {
      await apiRequest('/api/admin/claim', {
        method: 'POST',
        body: JSON.stringify({ passcode: adminPasscode }),
      });
      setAdminPasscode('');
      await refreshProfile();
      queryClient.invalidateQueries({ queryKey: ['admin-bootstrap'] });
      navigate('/app/admin');
    } catch (err: unknown) {
      setAdminMsg((err as Error).message || 'Código inválido.');
    }
  };

  if (!user) return null;

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-10">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Perfil e Definições</h1>
          <p className="text-sm text-[#748486] mt-1">Privacidade, segurança de conta, sessões, planos e espaços.</p>
        </div>
        <button
          type="button"
          onClick={logout}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
        >
          <LogOut className="w-3.5 h-3.5" />
          Terminar sessão
        </button>
      </div>

      {/* Profile Section */}
      <form
        onSubmit={saveProfile}
        className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-5"
      >
        <div className="flex items-center gap-4">
          <Avatar name={user.fullName} src={user.avatarUrl} size="xl" />
          <div className="space-y-2">
            <p className="text-sm font-semibold">@{user.username}</p>
            <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-[#F4F7F7] dark:hover:bg-[#101C1E]">
              <Upload className="w-3.5 h-3.5 text-[#087E8B] dark:text-[#42B8B0]" />
              Alterar fotografia
              <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={handleAvatarUpload} />
            </label>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#748486] mb-1">Nome completo</label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#748486] mb-1">Estado curto</label>
            <input
              type="text"
              value={statusText}
              onChange={(e) => setStatusText(e.target.value)}
              className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#748486] mb-1">Biografia privada</label>
          <textarea
            rows={2}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
          />
        </div>

        <div className="flex items-center justify-between">
          <button
            type="submit"
            className="px-4 py-2 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-sm font-medium"
          >
            Guardar perfil
          </button>
          {profileMsg && <span className="text-xs font-medium text-[#087E8B] dark:text-[#42B8B0]">{profileMsg}</span>}
        </div>
      </form>

      {/* Privacy & Theme */}
      <div className="grid md:grid-cols-2 gap-6">
        <section className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-4">
          <h2 className="font-display text-base font-semibold">Privacidade</h2>
          {[
            { key: 'showOnlineStatus', label: 'Mostrar estado online aos contactos', value: user.settings.showOnlineStatus },
            { key: 'showLastSeen', label: 'Mostrar última atividade', value: user.settings.showLastSeen },
            { key: 'showReadReceipts', label: 'Enviar confirmações de leitura', value: user.settings.showReadReceipts },
            { key: 'allowGroupInvites', label: 'Permitir convites para grupos', value: user.settings.allowGroupInvites },
          ].map((item) => (
            <label key={item.key} className="flex items-center justify-between gap-3 text-sm cursor-pointer">
              <span>{item.label}</span>
              <input
                type="checkbox"
                checked={item.value}
                onChange={(e) => updatePrivacy({ [item.key]: e.target.checked })}
                className="w-4 h-4 accent-[#087E8B]"
              />
            </label>
          ))}
        </section>

        <section className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-4">
          <h2 className="font-display text-base font-semibold">Aparência</h2>
          <div className="grid grid-cols-3 gap-2">
            {(['light', 'dark', 'system'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setThemeMode(m)}
                className={`py-2.5 rounded-lg text-xs font-medium border transition-colors ${
                  themeMode === m
                    ? 'bg-[#087E8B] text-white border-[#087E8B]'
                    : 'border-black/10 dark:border-white/10 hover:bg-black/5 dark:hover:bg-white/5'
                }`}
              >
                {m === 'light' ? 'Claro' : m === 'dark' ? 'Escuro' : 'Sistema'}
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* Security: Password & Active Sessions */}
      <div className="grid md:grid-cols-2 gap-6">
        <form
          onSubmit={changePassword}
          className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-4"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />
            <h2 className="font-display text-base font-semibold">Alterar palavra-passe</h2>
          </div>
          <input
            type="password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="Palavra-passe atual"
            className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
          />
          <input
            type="password"
            required
            minLength={8}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="Nova palavra-passe (mín. 8)"
            className="w-full px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-sm"
          />
          <button type="submit" className="px-4 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium">
            Atualizar palavra-passe
          </button>
          {passMsg && <p className="text-xs text-[#087E8B] dark:text-[#42B8B0]">{passMsg}</p>}
        </form>

        <section className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-3">
          <h2 className="font-display text-base font-semibold">Sessões ativas ({sessions.length})</h2>
          <div className="space-y-2 max-h-48 overflow-y-auto">
            {sessions.map((s) => (
              <div key={s.id} className="p-3 rounded-lg bg-[#F4F7F7] dark:bg-[#101C1E] flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <p className="font-medium truncate">{s.userAgent || 'Navegador'}</p>
                  <p className="text-[11px] text-[#748486] tabular-nums">
                    {s.isCurrent ? 'Sessão atual' : `IP ${s.ipAddress}`}
                  </p>
                </div>
                {!s.isCurrent && (
                  <button
                    type="button"
                    onClick={() => revokeSession(s.id)}
                    className="p-1.5 text-red-600 hover:bg-red-500/10 rounded"
                    title="Terminar sessão"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Plans Catalog */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Crown className="w-5 h-5 text-[#087E8B] dark:text-[#42B8B0]" />
            <h2 className="font-display text-lg font-bold">Planos TOBE</h2>
          </div>
          {!plansData?.stripeConfigured && (
            <span className="text-xs text-[#748486]">Pagamentos Stripe aguardam STRIPE_SECRET_KEY</span>
          )}
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {(plansData?.plans || []).map((plan) => {
            const isCurrent = plan.code === user.plan.code;
            const priceLabel =
              plan.monthlyPriceCents === 0 ? 'Gratuito' : `$${(plan.monthlyPriceCents / 100).toFixed(2)}/mês`;
            return (
              <div
                key={plan.id}
                className={`p-5 rounded-xl border space-y-3 ${
                  isCurrent
                    ? 'border-[#087E8B] bg-[#087E8B]/5 dark:bg-[#42B8B0]/10'
                    : 'border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-sm font-bold">{plan.name}</h3>
                  {isCurrent && <Check className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />}
                </div>
                <p className="font-display text-xl font-bold tabular-nums">{priceLabel}</p>
                <p className="text-xs text-[#748486]">{plan.description}</p>
                <ul className="space-y-1.5 text-xs text-[#748486] pt-2 border-t border-black/6 dark:border-white/8">
                  {plan.features.map((f) => (
                    <li key={f}>· {f}</li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </section>

      {/* Family & School Spaces */}
      <div className="grid md:grid-cols-2 gap-6">
        <section className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-4">
          <div className="flex items-center gap-2">
            <Home className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />
            <h2 className="font-display text-base font-semibold">Espaços Familiares</h2>
          </div>
          <form onSubmit={createFamilySpace} className="flex gap-2">
            <input
              type="text"
              value={familyName}
              onChange={(e) => setFamilyName(e.target.value)}
              placeholder="Nome da família"
              className="flex-1 px-3 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-xs"
            />
            <button type="submit" className="px-3 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium">
              Criar
            </button>
          </form>
          {(spaces?.families || []).map((f) => (
            <p key={f.id} className="text-xs text-[#748486]">
              {f.name} · {f.memberCount} membros · {f.myRole}
            </p>
          ))}
        </section>

        <section className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-4">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />
            <h2 className="font-display text-base font-semibold">Espaços Escolares</h2>
          </div>
          <form onSubmit={createSchoolSpace} className="space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={schoolName}
                onChange={(e) => setSchoolName(e.target.value)}
                placeholder="Nome da escola"
                className="flex-1 px-3 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-xs"
              />
              <input
                type="text"
                value={schoolDomain}
                onChange={(e) => setSchoolDomain(e.target.value)}
                placeholder="escola.pt"
                className="w-28 px-3 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-xs"
              />
              <button type="submit" className="px-3 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium">
                Criar
              </button>
            </div>
          </form>
          {(spaces?.schools || []).map((s) => (
            <p key={s.id} className="text-xs text-[#748486]">
              {s.name} ({s.domain || 'sem domínio'}) · {s.memberCount} membros
            </p>
          ))}
        </section>
      </div>

      {/* Platform Admin Portal Claim */}
      <section className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-3">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0]" />
          <h2 className="font-display text-base font-semibold">Administração da Plataforma</h2>
        </div>
        {user.isPlatformAdmin ? (
          <button
            type="button"
            onClick={() => navigate('/app/admin')}
            className="px-4 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium"
          >
            Abrir Painel Administrativo
          </button>
        ) : (
          <form onSubmit={claimAdmin} className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              minLength={8}
              value={adminPasscode}
              onChange={(e) => setAdminPasscode(e.target.value)}
              placeholder={
                adminBootstrap?.requiresClaimSetup
                  ? 'Definir código inicial de administrador (mín. 8)'
                  : 'Introduzir código de administrador'
              }
              className="flex-1 px-3.5 py-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-xs"
            />
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#087E8B] text-white text-xs font-medium">
              {adminBootstrap?.requiresClaimSetup ? 'Ativar administração' : 'Validar acesso'}
            </button>
          </form>
        )}
        {adminMsg && <p className="text-xs text-red-600 dark:text-red-400">{adminMsg}</p>}
      </section>
    </div>
  );
};
