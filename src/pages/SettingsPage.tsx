import React, { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, KeyRound, LogOut, Shield, Trash2, Upload, X } from 'lucide-react';
import { Avatar } from '../components/common/PrivateMedia';
import { useAuth } from '../hooks/useAuth';
import { getKeyFingerprint } from '../services/e2ee';
import { removeMyAvatar, requireSupabase, updateMyProfile, uploadMyAvatar } from '../services/supabaseData';

export const SettingsPage: React.FC = () => {
  const { user, refreshProfile, themeMode, setThemeMode, updatePassword, logout } = useAuth();

  const queryClient = useQueryClient();
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [statusText, setStatusText] = useState(user?.statusText || '');
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passMsg, setPassMsg] = useState<string | null>(null);
  const [passErr, setPassErr] = useState<string | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setFullName(user.fullName);
      setBio(user.bio);
      setStatusText(user.statusText);
      if (user.identityPublicKey) {
        getKeyFingerprint(user.identityPublicKey).then(setFingerprint).catch(() => null);
      }
    }
  }, [user]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setProfileMsg(null);
    setProfileErr(null);
    try {
      await updateMyProfile(user.id, { fullName, bio, statusText });
      await refreshProfile();
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      setProfileMsg('Perfil atualizado.');
    } catch (err: unknown) {
      setProfileErr((err as Error).message || 'Não foi possível atualizar o perfil.');
    }
  };

  const handleAvatarSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setProfileMsg(null);
    setProfileErr(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setProfileErr('Selecione uma imagem JPEG, PNG ou WebP.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setProfileErr('A fotografia deve ter no máximo 5 MB.');
      return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  };

  const cancelAvatarPreview = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewFile(null);
    setPreviewUrl(null);
  };

  const confirmAvatarUpload = async () => {
    if (!previewFile || !user || avatarBusy) return;
    setProfileMsg(null);
    setProfileErr(null);
    setAvatarBusy(true);
    try {
      await uploadMyAvatar(user.id, previewFile);
      cancelAvatarPreview();
      await refreshProfile();
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      setProfileMsg('Fotografia atualizada.');
    } catch (err: unknown) {
      setProfileErr((err as Error).message || 'Não foi possível carregar a fotografia.');
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleRemoveAvatar = async () => {
    if (!user || !user.avatarUrl || avatarBusy) return;
    setProfileMsg(null);
    setProfileErr(null);
    setAvatarBusy(true);
    try {
      await removeMyAvatar(user.id);
      cancelAvatarPreview();
      await refreshProfile();
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      setProfileMsg('Fotografia removida.');
    } catch (err: unknown) {
      setProfileErr((err as Error).message || 'Não foi possível remover a fotografia.');
    } finally {
      setAvatarBusy(false);
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setPassMsg(null);
    setPassErr(null);
    try {
      const supabase = requireSupabase();
      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      });
      if (verifyError) {
        throw new Error('A palavra-passe atual está incorreta.');
      }
      await updatePassword(newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setPassMsg('Palavra-passe alterada com sucesso.');
    } catch (err: unknown) {
      setPassErr((err as Error).message || 'Erro ao alterar palavra-passe.');
    }
  };

  if (!user) return null;

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-10">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Perfil e Definições</h1>
          <p className="text-sm text-[#748486] mt-1">
            Gerir dados pessoais, aparência, segurança e palavra-passe via Supabase Auth.
          </p>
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
        <div className="flex flex-wrap items-center gap-4">
          <Avatar name={user.fullName} src={previewUrl || user.avatarUrl} size="xl" />
          <div className="space-y-2">
            <p className="text-sm font-semibold">@{user.username}</p>
            <p className="text-xs text-[#748486]">{user.email}</p>
            <div className="flex flex-wrap items-center gap-2">
              {previewFile ? (
                <>
                  <button
                    type="button"
                    disabled={avatarBusy}
                    onClick={confirmAvatarUpload}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#087E8B] hover:bg-[#066974] disabled:opacity-60 text-white text-xs font-medium"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {avatarBusy ? 'A guardar...' : 'Guardar fotografia'}
                  </button>
                  <button
                    type="button"
                    disabled={avatarBusy}
                    onClick={cancelAvatarPreview}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <X className="w-3.5 h-3.5" />
                    Cancelar
                  </button>
                </>
              ) : (
                <>
                  <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium hover:bg-[#F4F7F7] dark:hover:bg-[#101C1E]">
                    <Upload className="w-3.5 h-3.5 text-[#087E8B] dark:text-[#42B8B0]" />
                    Alterar fotografia
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={handleAvatarSelect}
                    />
                  </label>
                  {user.avatarUrl && (
                    <button
                      type="button"
                      disabled={avatarBusy}
                      onClick={handleRemoveAvatar}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/25 text-red-600 dark:text-red-400 text-xs font-medium hover:bg-red-500/10 disabled:opacity-60"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Remover
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#748486] mb-1">Nome completo</label>
            <input
              type="text"
              required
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

        <div className="flex items-center justify-between gap-4">
          <button
            type="submit"
            className="px-4 py-2 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-sm font-medium"
          >
            Guardar perfil
          </button>
          {profileMsg && <span className="text-xs font-medium text-[#087E8B] dark:text-[#42B8B0]">{profileMsg}</span>}
          {profileErr && <span className="text-xs font-medium text-red-600 dark:text-red-400">{profileErr}</span>}
        </div>
      </form>

      {/* Appearance & Device E2EE Info */}
      <div className="grid md:grid-cols-2 gap-6">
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

        <section className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-[#F4F7F7] dark:bg-[#192A2C] space-y-3">
          <div className="flex items-center gap-2 text-[#087E8B] dark:text-[#42B8B0]">
            <Shield className="w-4 h-4" />
            <h2 className="font-display text-base font-semibold">Sessão e Chave E2EE</h2>
          </div>
          <p className="text-xs text-[#748486]">
            Email: {user.email} ({user.emailVerified ? 'Confirmado' : 'Aguarda confirmação'})
          </p>
          <p className="font-mono-nums text-xs p-2.5 rounded-lg bg-white dark:bg-[#101C1E] border border-black/8 dark:border-white/8">
            {fingerprint || 'Chave ECDH P-256 ativa no dispositivo'}
          </p>
        </section>
      </div>

      {/* Security: Password Update via Supabase Auth */}
      <form
        onSubmit={changePassword}
        className="p-6 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-4 max-w-lg"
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
        {passErr && <p className="text-xs text-red-600 dark:text-red-400">{passErr}</p>}
      </form>
    </div>
  );
};
