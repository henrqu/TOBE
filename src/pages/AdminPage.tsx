import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CheckCircle, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../services/apiClient';

interface AdminOverview {
  metrics: {
    totalUsers: number;
    activeUsers: number;
    newRegistrations: number;
    conversationsCount: number;
    messagesCount: number;
    groupsCount: number;
    paidSubscriptions: number;
    mrrCents: number;
    storageBytes: number;
  };
  users: Array<{
    id: string;
    username: string;
    fullName: string;
    email: string;
    emailVerified: boolean;
    isSuspended: boolean;
    isPlatformAdmin: boolean;
  }>;
  reports: Array<{
    id: string;
    reason: string;
    status: string;
    reporter_username: string;
    reported_username: string | null;
    created_at: string;
  }>;
  plans: Array<{
    id: string;
    code: string;
    name: string;
    monthlyPriceCents: number;
    storageLimitMb: number;
    maxGroups: number;
  }>;
  schools: Array<{
    id: string;
    name: string;
    domain: string;
    is_verified: number;
  }>;
}

export const AdminPage: React.FC = () => {
  const queryClient = useQueryClient();
  const [editingPrice, setEditingPrice] = useState<Record<string, string>>({});

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => apiRequest<AdminOverview>('/api/admin/overview'),
  });

  const toggleSuspend = async (userId: string, suspend: boolean) => {
    await apiRequest(`/api/admin/users/${userId}/suspend`, {
      method: 'PATCH',
      body: JSON.stringify({ suspend }),
    });
    queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
  };

  const updatePlan = async (plan: AdminOverview['plans'][0]) => {
    const newPrice = Number(editingPrice[plan.id] ?? (plan.monthlyPriceCents / 100).toFixed(2));
    await apiRequest(`/api/admin/plans/${plan.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        monthlyPriceCents: Math.round(newPrice * 100),
        storageLimitMb: plan.storageLimitMb,
        maxGroups: plan.maxGroups,
      }),
    });
    queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    queryClient.invalidateQueries({ queryKey: ['plans'] });
  };

  const updateReport = async (id: string, status: string) => {
    await apiRequest(`/api/admin/reports/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
  };

  if (isLoading) return <div className="p-8 text-sm text-[#748486]">A carregar painel administrativo...</div>;
  if (error || !data) {
    return (
      <div className="p-8 text-sm text-red-600">
        {(error as Error)?.message || 'Acesso restrito a administradores.'}
      </div>
    );
  }

  const m = data.metrics;
  const storageMb = (m.storageBytes / (1024 * 1024)).toFixed(2);

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8 space-y-8">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Painel Administrativo TOBE</h1>
        <p className="text-sm text-[#748486] mt-1">
          Métricas agregadas, gestão de contas, denúncias e planos. O conteúdo das conversas privadas permanece inacessível.
        </p>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        {[
          { label: 'Total utilizadores', value: m.totalUsers },
          { label: 'Ativos (7d)', value: m.activeUsers },
          { label: 'Novos registos (7d)', value: m.newRegistrations },
          { label: 'Conversas', value: m.conversationsCount },
          { label: 'Mensagens', value: m.messagesCount },
          { label: 'Grupos', value: m.groupsCount },
          { label: 'Subscrições pagas', value: m.paidSubscriptions },
          { label: 'MRR', value: `$${(m.mrrCents / 100).toFixed(2)}` },
          { label: 'Armazenamento', value: `${storageMb} MB` },
        ].map((kpi) => (
          <div key={kpi.label} className="p-4 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
            <p className="text-xs text-[#748486]">{kpi.label}</p>
            <p className="mt-1 font-display text-xl font-bold tabular-nums">{kpi.value}</p>
          </div>
        ))}
      </div>

      {/* Users Management */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold">Gestão de utilizadores</h2>
        <div className="overflow-x-auto rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-black/8 dark:border-white/8 text-[#748486]">
              <tr>
                <th className="py-3 px-4">Utilizador</th>
                <th className="py-3 px-4">Email</th>
                <th className="py-3 px-4">Estado</th>
                <th className="py-3 px-4 text-right">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/6 dark:divide-white/6">
              {data.users.map((u) => (
                <tr key={u.id}>
                  <td className="py-3 px-4 font-medium">
                    {u.fullName} <span className="text-[#748486]">@{u.username}</span>
                  </td>
                  <td className="py-3 px-4 text-[#748486]">{u.email}</td>
                  <td className="py-3 px-4">
                    {u.isSuspended ? 'Suspensa' : u.isPlatformAdmin ? 'Admin' : 'Ativa'}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {!u.isPlatformAdmin && (
                      <button
                        type="button"
                        onClick={() => toggleSuspend(u.id, !u.isSuspended)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-black/10 dark:border-white/10 hover:bg-black/5 dark:hover:bg-white/5"
                      >
                        {u.isSuspended ? <CheckCircle className="w-3.5 h-3.5 text-[#087E8B]" /> : <Ban className="w-3.5 h-3.5 text-red-500" />}
                        {u.isSuspended ? 'Reativar' : 'Suspender'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Plans Pricing Configuration */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold">Configuração de planos e preços (USD/mês)</h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {data.plans.map((p) => (
            <div key={p.id} className="p-4 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C] space-y-2.5">
              <p className="text-sm font-bold">{p.name}</p>
              <div className="flex gap-2">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={editingPrice[p.id] ?? (p.monthlyPriceCents / 100).toFixed(2)}
                  onChange={(e) => setEditingPrice((prev) => ({ ...prev, [p.id]: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-[#101C1E] text-xs tabular-nums"
                />
                <button
                  type="button"
                  onClick={() => updatePlan(p)}
                  className="px-3 py-1.5 rounded-lg bg-[#087E8B] text-white text-xs font-medium shrink-0"
                >
                  Guardar
                </button>
              </div>
              <p className="text-[11px] text-[#748486] tabular-nums">
                {p.storageLimitMb} MB · Máx. {p.maxGroups} grupos
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Reports */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold">Denúncias ({data.reports.length})</h2>
        {data.reports.length === 0 ? (
          <p className="text-xs text-[#748486]">Sem denúncias registadas.</p>
        ) : (
          <div className="divide-y divide-black/6 dark:divide-white/8 rounded-xl border border-black/8 dark:border-white/8 bg-white dark:bg-[#192A2C]">
            {data.reports.map((r) => (
              <div key={r.id} className="p-4 flex items-center justify-between gap-4 text-xs">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-[#087E8B] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">
                      @{r.reporter_username} denunciou @{r.reported_username || 'utilizador'}
                    </p>
                    <p className="text-[#748486] mt-0.5">{r.reason}</p>
                  </div>
                </div>
                <select
                  value={r.status}
                  onChange={(e) => updateReport(r.id, e.target.value)}
                  className="px-2.5 py-1 rounded border border-black/10 dark:border-white/10 bg-white dark:bg-[#101C1E]"
                >
                  <option value="open">Aberta</option>
                  <option value="reviewing">Em análise</option>
                  <option value="resolved">Resolvida</option>
                  <option value="dismissed">Arquivada</option>
                </select>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
