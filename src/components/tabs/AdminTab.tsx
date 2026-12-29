import React, { useEffect, useState } from 'react';
import { Lock, Save } from 'lucide-react';
import type { AdminSnapshot, DashboardSnapshot, Plan } from '../../types';
import { apiRequest, formatBytes, formatCurrencyBRL, formatDateTimePtBr, setAuthToken } from '../../lib/api';

interface AdminTabProps {
  dashboard: DashboardSnapshot;
  onRefreshDashboard: () => Promise<void>;
}

export const AdminTab: React.FC<AdminTabProps> = ({ dashboard, onRefreshDashboard }) => {
  const [adminData, setAdminData] = useState<AdminSnapshot | null>(null);
  const [adminStatus, setAdminStatus] = useState<{ passcodeConfigured: boolean; claimed: boolean } | null>(null);
  const [passcode, setPasscode] = useState('');
  const [editingPlans, setEditingPlans] = useState<Record<string, Plan>>({});
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const loadAdmin = async () => {
    setLoading(true);
    setError('');
    try {
      const status = await apiRequest<{ passcodeConfigured: boolean; claimed: boolean }>(
        '/api/auth/admin-status',
      );
      setAdminStatus(status);

      if (dashboard.user.role === 'admin') {
        const snap = await apiRequest<AdminSnapshot>('/api/admin/overview');
        setAdminData(snap);
        const map: Record<string, Plan> = {};
        snap.plans.forEach((p) => {
          map[p.id] = { ...p };
        });
        setEditingPlans(map);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Acesso restrito.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAdmin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboard.user.role]);

  const handleClaimOrUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const needsClaim = adminStatus && !adminStatus.passcodeConfigured && !adminStatus.claimed;
      const endpoint = needsClaim ? '/api/admin/claim' : '/api/admin/unlock';
      const res = await apiRequest<{ token: string; admin: AdminSnapshot }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ passcode }),
      });
      setAuthToken(res.token);
      setAdminData(res.admin);
      const map: Record<string, Plan> = {};
      res.admin.plans.forEach((p) => {
        map[p.id] = { ...p };
      });
      setEditingPlans(map);
      setPasscode('');
      await onRefreshDashboard();
      setNotice('Acesso administrativo Avatix liberado.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível acessar.');
    }
  };

  const handleSavePlan = async (planId: string) => {
    const plan = editingPlans[planId];
    if (!plan) return;
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ admin: AdminSnapshot }>(`/api/admin/plans/${planId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          priceMonthlyCents: plan.priceMonthlyCents,
          maxAccounts: plan.maxAccounts,
          maxPostsPerMonth: plan.maxPostsPerMonth,
          maxStorageMb: plan.maxStorageMb,
        }),
      });
      setAdminData(res.admin);
      await onRefreshDashboard();
      setNotice(`Plano "${plan.name}" atualizado imediatamente na landing e no checkout.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar plano.');
    }
  };

  if (loading) {
    return <p className="py-8 text-sm text-[#584E6E]">Carregando painel administrativo...</p>;
  }

  if (!adminData) {
    const needsClaim = adminStatus && !adminStatus.passcodeConfigured && !adminStatus.claimed;
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-[#E4DFEE] bg-white p-6">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#140B24] text-[#A3E635]">
          <Lock className="h-5 w-5" />
        </div>
        <h2 className="mt-4 text-xl font-bold text-[#140B24]">
          {needsClaim ? 'Configurar senha do Admin AVATIX' : 'Acesso Admin AVATIX'}
        </h2>
        <p className="mt-1.5 text-sm text-[#584E6E]">
          {needsClaim
            ? 'Primeiro acesso: defina uma senha administrativa (mínimo 8 caracteres). Esta configuração trava automaticamente após salvar.'
            : 'Digite a senha administrativa para gerenciar preços, clientes, fila e erros.'}
        </p>

        <form onSubmit={(e) => void handleClaimOrUnlock(e)} className="mt-5 space-y-3">
          <input
            type="password"
            required
            minLength={8}
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder="Senha administrativa"
            className="w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-4 py-3 text-base"
          />
          {error && (
            <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <button
            type="submit"
            className="min-h-[46px] w-full rounded-xl bg-[#5B21B6] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#4C1D95]"
          >
            {needsClaim ? 'Definir e entrar no admin' : 'Entrar no admin'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-extrabold text-[#140B24]">Painel Admin AVATIX</h2>
        <p className="mt-1 text-sm text-[#584E6E]">
          Visão operacional de clientes, preços, assinaturas, fila e erros. Senhas e tokens OAuth nunca
          são exibidos aqui.
        </p>
      </div>

      {notice && (
        <p className="rounded-xl bg-[#F0FDF4] px-4 py-3 text-sm font-medium text-[#15803D]">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </p>
      )}

      {/* Editable Plans */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6">
        <h3 className="text-lg font-bold text-[#140B24]">Planos e preços (editáveis)</h3>
        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          {adminData.plans.map((p) => {
            const draft = editingPlans[p.id] || p;
            return (
              <div key={p.id} className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-4 space-y-3">
                <p className="text-base font-bold text-[#140B24]">{p.name}</p>
                <label className="block text-xs font-semibold text-[#584E6E]">
                  Preço mensal (R$)
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={(draft.priceMonthlyCents / 100).toFixed(2)}
                    onChange={(e) =>
                      setEditingPlans((prev) => ({
                        ...prev,
                        [p.id]: {
                          ...draft,
                          priceMonthlyCents: Math.round(Number(e.target.value || 0) * 100),
                        },
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#E4DFEE] bg-white px-3 py-2 font-mono text-sm tabular-nums"
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block text-xs font-semibold text-[#584E6E]">
                    Contas
                    <input
                      type="number"
                      min="1"
                      value={draft.maxAccounts}
                      onChange={(e) =>
                        setEditingPlans((prev) => ({
                          ...prev,
                          [p.id]: { ...draft, maxAccounts: Number(e.target.value || 1) },
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-[#E4DFEE] bg-white px-3 py-2 font-mono text-sm tabular-nums"
                    />
                  </label>
                  <label className="block text-xs font-semibold text-[#584E6E]">
                    Posts/mês
                    <input
                      type="number"
                      min="1"
                      value={draft.maxPostsPerMonth}
                      onChange={(e) =>
                        setEditingPlans((prev) => ({
                          ...prev,
                          [p.id]: { ...draft, maxPostsPerMonth: Number(e.target.value || 1) },
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-[#E4DFEE] bg-white px-3 py-2 font-mono text-sm tabular-nums"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSavePlan(p.id)}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-[#5B21B6] px-3 text-xs font-bold text-white hover:bg-[#4C1D95]"
                >
                  <Save className="h-3.5 w-3.5" />
                  Salvar plano
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Clients Table */}
      <section className="overflow-hidden rounded-2xl border border-[#E4DFEE] bg-white">
        <div className="border-b border-[#E4DFEE] px-5 py-4">
          <h3 className="text-lg font-bold text-[#140B24]">
            Clientes ({adminData.users.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#F4F2F8] text-xs font-semibold text-[#584E6E]">
              <tr>
                <th className="px-5 py-3">Cliente</th>
                <th className="px-5 py-3">Plano</th>
                <th className="px-5 py-3 text-right">Contas</th>
                <th className="px-5 py-3 text-right">Posts</th>
                <th className="px-5 py-3 text-right">Erros</th>
                <th className="px-5 py-3 text-right">Espaço</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E4DFEE]">
              {adminData.users.map((u) => (
                <tr key={u.id} className="hover:bg-[#FAFAFA]">
                  <td className="px-5 py-3">
                    <p className="font-semibold text-[#140B24]">{u.name}</p>
                    <p className="text-xs text-[#584E6E]">{u.email}</p>
                  </td>
                  <td className="px-5 py-3 text-xs font-semibold text-[#5B21B6]">
                    {u.planId} ({u.subscriptionStatus})
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums">{u.accountsCount}</td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums">{u.postsCount}</td>
                  <td className="px-5 py-3 text-right font-mono text-red-700 tabular-nums">
                    {u.failedPostsCount}
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                    {formatBytes(u.storageUsedBytes)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Payments & Queue Errors */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
          <h3 className="text-base font-bold text-[#140B24]">
            Assinaturas e cobranças ({adminData.payments.length})
          </h3>
          {adminData.payments.length === 0 ? (
            <p className="mt-3 text-sm text-[#584E6E]">Nenhuma cobrança registrada ainda.</p>
          ) : (
            <div className="mt-3 divide-y divide-[#E4DFEE] text-sm">
              {adminData.payments.map((pay) => (
                <div key={pay.id} className="flex items-center justify-between gap-2 py-2.5">
                  <div>
                    <p className="font-semibold text-[#140B24]">{pay.userEmail}</p>
                    <p className="text-xs text-[#584E6E]">
                      {pay.planName} · {pay.method} · {pay.environment}
                    </p>
                  </div>
                  <div className="text-right font-mono text-xs tabular-nums">
                    <p className="font-bold text-[#140B24]">{formatCurrencyBRL(pay.amountCents)}</p>
                    <p className={pay.status === 'CONFIRMED' ? 'text-[#15803D]' : 'text-[#584E6E]'}>
                      {pay.status}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
          <h3 className="text-base font-bold text-[#140B24]">
            Erros da fila ({adminData.errors.length})
          </h3>
          {adminData.errors.length === 0 ? (
            <p className="mt-3 text-sm text-[#584E6E]">Nenhum erro pendente na fila.</p>
          ) : (
            <div className="mt-3 divide-y divide-[#E4DFEE] text-sm">
              {adminData.errors.map((errItem) => (
                <div key={errItem.id} className="py-2.5">
                  <p className="font-semibold text-red-700">{errItem.userEmail}</p>
                  <p className="text-xs text-[#1B1429]">{errItem.lastError}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-[#584E6E] tabular-nums">
                    Tentativas: {errItem.retryCount} · {formatDateTimePtBr(errItem.updatedAt)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
