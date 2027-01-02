import React, { useEffect, useState } from 'react';
import { Activity, BellRing, CheckSquare, Database, ExternalLink, KeyRound, Lock, Megaphone, Play, Save } from 'lucide-react';
import type { AdminSnapshot, AdsAddonConfig, DashboardSnapshot, Plan, TikTokConfig } from '../../types';
import {
  apiRequest,
  formatBytes,
  formatCurrencyBRL,
  formatDateTimePtBr,
  formatTimeOnlyPtBr,
  setAuthToken,
} from '../../lib/api';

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
  const [runningTick, setRunningTick] = useState(false);
  const [readsThreshold, setReadsThreshold] = useState('2000');
  const [writesThreshold, setWritesThreshold] = useState('1000');
  const [adsDraft, setAdsDraft] = useState<AdsAddonConfig | null>(null);
  const [tiktokDraft, setTikTokDraft] = useState<TikTokConfig | null>(null);
  const [savingTikTok, setSavingTikTok] = useState(false);
  const [checkingToday, setCheckingToday] = useState(false);
  const [appReviewChecks, setAppReviewChecks] = useState<Record<string, boolean>>(() => {
    try {
      const saved = window.localStorage.getItem('avatix_meta_app_review_checklist');
      return saved ? (JSON.parse(saved) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  const toggleAppReviewItem = (key: string) => {
    setAppReviewChecks((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem('avatix_meta_app_review_checklist', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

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
        if (snap.firestoreUsage) {
          setReadsThreshold(String(snap.firestoreUsage.alertDailyReadsThreshold));
          setWritesThreshold(String(snap.firestoreUsage.alertDailyWritesThreshold));
        }
        if (snap.adsAddonConfig) {
          setAdsDraft({ ...snap.adsAddonConfig });
        }
        if (snap.tiktokConfig) {
          setTikTokDraft({ ...snap.tiktokConfig });
        }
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

  const handleRunSchedulerNow = async () => {
    setError('');
    setNotice('');
    setRunningTick(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        processedCount: number;
        scheduler: AdminSnapshot['scheduler'];
      }>('/api/scheduler/tick', { method: 'POST' });
      await Promise.all([loadAdmin(), onRefreshDashboard()]);
      setNotice(
        `Ciclo do agendador executado: ${res.processedCount} post(s) vencido(s) processado(s).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao executar agendador.');
    } finally {
      setRunningTick(false);
    }
  };

  const handleSaveFirestoreAlerts = async () => {
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ admin: AdminSnapshot }>('/api/admin/firestore-alerts', {
        method: 'PATCH',
        body: JSON.stringify({
          dailyReadsThreshold: Number(readsThreshold || 2000),
          dailyWritesThreshold: Number(writesThreshold || 1000),
        }),
      });
      setAdminData(res.admin);
      setNotice('Limites de alerta de economia do Firestore salvos.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar alertas do Firestore.');
    }
  };

  const handleArchiveErrors = async () => {
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ archivedCount: number; admin: AdminSnapshot }>(
        '/api/admin/errors/archive',
        {
          method: 'POST',
          body: JSON.stringify({
            reason: 'Erros antigos resolvidos movidos para histórico pelo Admin (sem apagar registros)',
          }),
        },
      );
      setAdminData(res.admin);
      await onRefreshDashboard();
      setNotice(
        res.archivedCount > 0
          ? `${res.archivedCount} erro(s) movido(s) para o histórico sem apagar registros.`
          : 'Nenhum erro pendente para arquivar.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao arquivar erros.');
    }
  };

  const handleCheckTodayAlerts = async () => {
    setError('');
    setNotice('');
    setCheckingToday(true);
    try {
      const res = await apiRequest<{
        result: { checkedCount: number; blockedPostsCount: number; alertsCreated: number; emailsSent: number };
        admin: AdminSnapshot;
      }>('/api/admin/alerts/check-today', { method: 'POST' });
      setAdminData(res.admin);
      await onRefreshDashboard();
      setNotice(
        `Checagem 07:30 concluída: ${res.result.checkedCount} post(s) de hoje avaliado(s), ${res.result.blockedPostsCount} bloqueado(s), ${res.result.alertsCreated} alerta(s) criado(s)${
          res.result.emailsSent > 0 ? `, ${res.result.emailsSent} e-mail(s) enviado(s)` : ''
        }.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao executar checagem diária.');
    } finally {
      setCheckingToday(false);
    }
  };

  const parseReaisToCents = (raw: string): number => {
    const cleaned = String(raw || '').replace(',', '.').trim();
    const num = Number.parseFloat(cleaned);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.round(Number(num.toFixed(2)) * 100);
  };

  const handleSaveAdsConfig = async () => {
    if (!adsDraft) return;
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ admin: AdminSnapshot; config: AdsAddonConfig }>(
        '/api/admin/ads/config',
        {
          method: 'PATCH',
          body: JSON.stringify(adsDraft),
        },
      );
      setAdminData(res.admin);
      setAdsDraft({ ...res.config });
      await onRefreshDashboard();
      setNotice(
        `Pacote Anúncios atualizado (${formatCurrencyBRL(res.config.priceMonthlyCents)}/mês · cobrança ${
          res.config.billingActive ? 'ATIVA' : 'PAUSADA'
        }).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar configuração de Anúncios.');
    }
  };

  const handleGrantAds = async (userId: string, grant: boolean) => {
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ admin: AdminSnapshot }>('/api/admin/ads/grant', {
        method: 'POST',
        body: JSON.stringify({ userId, grant }),
      });
      setAdminData(res.admin);
      await onRefreshDashboard();
      setNotice(
        grant
          ? 'Acesso gratuito ao Pacote Anúncios liberado.'
          : 'Acesso ao Pacote Anúncios bloqueado (contas e histórico preservados).',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar acesso.');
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

      {/* Scheduler Status */}
      <section className="rounded-2xl border border-[#D8CEF0] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Activity className="h-5 w-5 text-[#5B21B6]" />
            <h3 className="text-lg font-bold text-[#140B24]">Status do Agendador Automático</h3>
          </div>
          <button
            type="button"
            disabled={runningTick}
            onClick={() => void handleRunSchedulerNow()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#A3E635] px-4 text-xs font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
          >
            <Play className="h-3.5 w-3.5" />
            {runningTick ? 'Executando...' : 'Executar agendador agora'}
          </button>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl bg-[#F4F2F8] p-3">
            <p className="text-xs font-semibold text-[#584E6E]">Última execução</p>
            <p className="mt-1 font-mono text-sm font-bold text-[#140B24] tabular-nums">
              {adminData.scheduler.lastRunAt
                ? formatDateTimePtBr(adminData.scheduler.lastRunAt)
                : 'Aguardando ciclo'}
            </p>
            <p className="mt-0.5 text-[11px] text-[#584E6E]">
              Gatilho: {adminData.scheduler.lastTrigger || '—'} · Intervalo: {adminData.scheduler.intervalSec}s
            </p>
          </div>
          <div className="rounded-xl bg-[#F4F2F8] p-3">
            <p className="text-xs font-semibold text-[#584E6E]">Próxima execução</p>
            <p className="mt-1 font-mono text-sm font-bold text-[#5B21B6] tabular-nums">
              {formatTimeOnlyPtBr(adminData.scheduler.nextRunAt)}
            </p>
            <p className="mt-0.5 text-[11px] text-[#584E6E]">
              {adminData.scheduler.isRunning ? 'Executando agora' : 'Pronto / Em vigília'}
            </p>
          </div>
          <div className="rounded-xl bg-[#F4F2F8] p-3">
            <p className="text-xs font-semibold text-[#584E6E]">Vencidos aguardando</p>
            <p
              className={`mt-1 font-mono text-sm font-bold tabular-nums ${
                adminData.scheduler.dueOverdueCount > 0 ? 'text-amber-700' : 'text-[#15803D]'
              }`}
            >
              {adminData.scheduler.dueOverdueCount} post(s)
            </p>
            <p className="mt-0.5 text-[11px] text-[#584E6E]">
              Total futuros: {adminData.scheduler.pendingScheduledCount}
            </p>
          </div>
          <div className="rounded-xl bg-[#F4F2F8] p-3">
            <p className="text-xs font-semibold text-[#584E6E]">Último erro do agendador</p>
            <p className="mt-1 truncate text-xs font-semibold text-[#140B24]">
              {adminData.scheduler.lastError || 'Nenhum erro registrado'}
            </p>
            <p className="mt-0.5 text-[11px] text-[#584E6E]">
              Processados no último ciclo: {adminData.scheduler.lastProcessedCount}
            </p>
          </div>
        </div>

        {adminData.scheduler.recentRuns && adminData.scheduler.recentRuns.length > 0 && (
          <div className="mt-4 border-t border-[#E4DFEE] pt-3">
            <p className="text-xs font-semibold text-[#584E6E]">Últimos ciclos executados</p>
            <div className="mt-2 grid gap-1.5 text-xs sm:grid-cols-2 lg:grid-cols-3">
              {adminData.scheduler.recentRuns.slice(0, 6).map((run, idx) => (
                <div
                  key={`${run.ranAt}-${idx}`}
                  className="rounded-lg border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2 font-mono text-[11px] text-[#584E6E] tabular-nums"
                >
                  <span className="font-bold text-[#140B24]">{formatTimeOnlyPtBr(run.ranAt)}</span> ·{' '}
                  {run.trigger} · vencidos:{run.dueCount} · ok:{run.succeededCount}
                  {run.partialCount > 0 ? ` · parc:${run.partialCount}` : ''}
                  {run.failedCount > 0 ? ` · err:${run.failedCount}` : ''}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Firestore Economy & Telemetry */}
      {adminData.firestoreUsage && (
        <section className="rounded-2xl border border-[#D8CEF0] bg-white p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Database className="h-5 w-5 text-[#5B21B6]" />
              <div>
                <h3 className="text-lg font-bold text-[#140B24]">
                  Economia Firestore (pago por uso) — {adminData.firestoreUsage.dateKey}
                </h3>
                <p className="text-xs text-[#584E6E]">
                  Estimativa diária de leituras, gravações, cache de 5 min e custo aproximado (USD/BRL).
                </p>
              </div>
            </div>
            {adminData.firestoreUsage.alertTriggered && (
              <span className="rounded-lg bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700">
                Alerta ativo
              </span>
            )}
          </div>

          {adminData.firestoreUsage.alertMessage && (
            <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
              {adminData.firestoreUsage.alertMessage}
            </p>
          )}

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl bg-[#F4F2F8] p-3">
              <p className="text-xs text-[#584E6E]">Leituras hoje</p>
              <p className="mt-1 font-mono text-lg font-extrabold text-[#140B24] tabular-nums">
                {adminData.firestoreUsage.reads}
              </p>
            </div>
            <div className="rounded-xl bg-[#F4F2F8] p-3">
              <p className="text-xs text-[#584E6E]">Gravações hoje</p>
              <p className="mt-1 font-mono text-lg font-extrabold text-[#140B24] tabular-nums">
                {adminData.firestoreUsage.writes}
              </p>
            </div>
            <div className="rounded-xl bg-[#F4F2F8] p-3">
              <p className="text-xs text-[#584E6E]">Cache hit / miss</p>
              <p className="mt-1 font-mono text-lg font-extrabold text-[#15803D] tabular-nums">
                {adminData.firestoreUsage.cacheHits} / {adminData.firestoreUsage.cacheMisses}
              </p>
            </div>
            <div className="rounded-xl bg-[#F4F2F8] p-3">
              <p className="text-xs text-[#584E6E]">Erros 429</p>
              <p className={`mt-1 font-mono text-lg font-extrabold tabular-nums ${adminData.firestoreUsage.errors429 > 0 ? 'text-red-700' : 'text-[#15803D]'}`}>
                {adminData.firestoreUsage.errors429}
              </p>
            </div>
            <div className="rounded-xl bg-[#F4F2F8] p-3">
              <p className="text-xs text-[#584E6E]">Custo est. hoje</p>
              <p className="mt-1 font-mono text-sm font-extrabold text-[#5B21B6] tabular-nums">
                R$ {adminData.firestoreUsage.estimatedCostBrl.toFixed(4)}
              </p>
              <p className="font-mono text-[10px] text-[#584E6E]">
                US$ {adminData.firestoreUsage.estimatedCostUsd.toFixed(4)}
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-[#E4DFEE] pt-4">
            <label className="text-xs font-semibold text-[#584E6E]">
              Alerta leituras/dia
              <input
                type="number"
                value={readsThreshold}
                onChange={(e) => setReadsThreshold(e.target.value)}
                className="mt-1 block w-32 rounded-lg border border-[#E4DFEE] px-3 py-1.5 font-mono text-sm"
              />
            </label>
            <label className="text-xs font-semibold text-[#584E6E]">
              Alerta gravações/dia
              <input
                type="number"
                value={writesThreshold}
                onChange={(e) => setWritesThreshold(e.target.value)}
                className="mt-1 block w-32 rounded-lg border border-[#E4DFEE] px-3 py-1.5 font-mono text-sm"
              />
            </label>
            <button
              type="button"
              onClick={() => void handleSaveFirestoreAlerts()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#5B21B6] px-4 text-xs font-bold text-white hover:bg-[#4C1D95]"
            >
              <Save className="h-3.5 w-3.5" /> Salvar alertas
            </button>
          </div>

          {adminData.firestoreUsage.flows.length > 0 && (
            <div className="mt-4 overflow-x-auto border-t border-[#E4DFEE] pt-3">
              <table className="w-full text-left text-xs">
                <thead className="text-[#584E6E]">
                  <tr>
                    <th className="py-1.5 pr-3">Fluxo</th>
                    <th className="py-1.5 pr-3 text-right">Leituras</th>
                    <th className="py-1.5 pr-3 text-right">Gravações</th>
                    <th className="py-1.5 pr-3 text-right">Exclusões</th>
                    <th className="py-1.5 text-right">Erros 429</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4DFEE] font-mono tabular-nums">
                  {adminData.firestoreUsage.flows.map((f) => (
                    <tr key={f.flow}>
                      <td className="py-1.5 pr-3 font-semibold text-[#140B24]">{f.flow}</td>
                      <td className="py-1.5 pr-3 text-right">{f.reads}</td>
                      <td className="py-1.5 pr-3 text-right">{f.writes}</td>
                      <td className="py-1.5 pr-3 text-right">{f.deletes}</td>
                      <td className="py-1.5 text-right">{f.errors429}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Pacote Anúncios Admin Config & Subscribers */}
      {adsDraft && adminData.adsAdminOverview && (
        <section className="rounded-2xl border border-[#D8CEF0] bg-white p-5 sm:p-6">
          <div className="flex items-center gap-2.5">
            <Megaphone className="h-5 w-5 text-[#5B21B6]" />
            <div>
              <h3 className="text-lg font-bold text-[#140B24]">
                Pacote Anúncios (Add-on Asaas editável)
              </h3>
              <p className="text-xs text-[#584E6E]">
                A cobrança permanece pausada até você confirmar o preço final e ativar &ldquo;Cobrança ativa&rdquo;.
              </p>
            </div>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="text-xs font-semibold text-[#584E6E]">
              Preço mensal (R$)
              <input
                type="number"
                step="0.10"
                min="0"
                value={(adsDraft.priceMonthlyCents / 100).toFixed(2)}
                onChange={(e) =>
                  setAdsDraft({
                    ...adsDraft,
                    priceMonthlyCents: parseReaisToCents(e.target.value),
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#E4DFEE] px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="text-xs font-semibold text-[#584E6E]">
              Contas inclusas
              <input
                type="number"
                min="1"
                value={adsDraft.includedAdAccounts}
                onChange={(e) =>
                  setAdsDraft({
                    ...adsDraft,
                    includedAdAccounts: Number(e.target.value || 1),
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#E4DFEE] px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="text-xs font-semibold text-[#584E6E]">
              Conta extra (R$)
              <input
                type="number"
                step="0.10"
                min="0"
                value={(adsDraft.extraAdAccountCents / 100).toFixed(2)}
                onChange={(e) =>
                  setAdsDraft({
                    ...adsDraft,
                    extraAdAccountCents: parseReaisToCents(e.target.value),
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#E4DFEE] px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="text-xs font-semibold text-[#584E6E]">
              Trial (dias)
              <input
                type="number"
                min="0"
                max="90"
                value={adsDraft.trialDays}
                onChange={(e) =>
                  setAdsDraft({ ...adsDraft, trialDays: Number(e.target.value || 0) })
                }
                className="mt-1 w-full rounded-lg border border-[#E4DFEE] px-3 py-2 font-mono text-sm"
              />
            </label>
            <div className="flex flex-col justify-end gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-[#140B24]">
                <input
                  type="checkbox"
                  checked={adsDraft.billingActive}
                  onChange={(e) =>
                    setAdsDraft({ ...adsDraft, billingActive: e.target.checked })
                  }
                  className="accent-[#5B21B6]"
                />
                Cobrança ativa
              </label>
              <button
                type="button"
                onClick={() => void handleSaveAdsConfig()}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-[#5B21B6] px-3 text-xs font-bold text-white hover:bg-[#4C1D95]"
              >
                <Save className="h-3.5 w-3.5" /> Salvar pacote
              </button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-4 border-t border-[#E4DFEE] pt-3 text-xs font-mono text-[#584E6E]">
            <span>Contas de anúncio: <strong className="text-[#140B24]">{adminData.adsAdminOverview.connectedAccountsCount}</strong></span>
            <span>Assinantes ativos: <strong className="text-[#15803D]">{adminData.adsAdminOverview.activeSubscribersCount}</strong></span>
            <span>Liberados (Admin): <strong className="text-[#5B21B6]">{adminData.adsAdminOverview.adminGrantedCount}</strong></span>
          </div>

          <div className="mt-3 divide-y divide-[#E4DFEE] text-xs">
            {adminData.users.map((u) => {
              const sub = adminData.adsAdminOverview?.subscribers.find((s) => s.userId === u.id);
              const isGranted = sub?.status === 'admin_granted' || sub?.status === 'active';
              return (
                <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <p className="font-semibold text-[#140B24]">{u.name} ({u.email})</p>
                    <p className="font-mono text-[11px] text-[#584E6E]">
                      Status Anúncios: {sub?.status || 'demo'} · Contas: {sub?.accountsConnected || 0}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleGrantAds(u.id, !isGranted)}
                    className={`min-h-[34px] rounded-lg px-3 text-xs font-bold ${
                      isGranted
                        ? 'border border-red-200 text-red-700 hover:bg-red-50'
                        : 'bg-[#A3E635] text-[#140B24] hover:bg-[#84CC16]'
                    }`}
                  >
                    {isGranted ? 'Bloquear acesso' : 'Liberar grátis'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Safe Meta OAuth Discovery Diagnostics */}
      <section className="rounded-2xl border border-[#D8CEF0] bg-white p-5 sm:p-6">
        <h3 className="text-lg font-bold text-[#140B24]">
          Diagnóstico Meta OAuth (Facebook & Instagram)
        </h3>
        <p className="mt-1 text-xs text-[#584E6E]">
          Mostra fluxo usado, permissões concedidas/recusadas, target_ids mascarados e retorno de cada
          rota Graph. Tokens e App Secret nunca são expostos.
        </p>

        {!adminData.metaAccountsDiagnostics || adminData.metaAccountsDiagnostics.length === 0 ? (
          <p className="mt-3 text-sm text-[#584E6E]">
            Nenhuma conta Facebook ou Instagram OAuth diagnosticada ainda. Clique em &quot;Atualizar conta&quot;
            ou &quot;Re-testar descoberta&quot; na aba Contas.
          </p>
        ) : (
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            {adminData.metaAccountsDiagnostics.map((item) => (
              <div
                key={item.accountId}
                className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-4 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-[#140B24]">
                      {item.provider.toUpperCase()} · {item.displayName} ({item.handle})
                    </p>
                    <p className="text-xs text-[#584E6E]">
                      {item.userEmail}
                      {item.linkedPageName ? ` · Página: ${item.linkedPageName}` : ''}
                      {item.igUsername ? ` · @${item.igUsername}` : ''}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 font-mono text-[11px] font-bold ${
                      item.diagnostic.diagnosisCode === 'OK' ? 'text-[#15803D]' : 'text-amber-700'
                    }`}
                  >
                    {item.diagnostic.diagnosisCode}
                  </span>
                </div>

                <p className="text-xs text-[#1B1429]">{item.diagnostic.diagnosisSummary}</p>

                <div className="space-y-1 font-mono text-[11px] text-[#584E6E]">
                  <p>
                    Fluxo: {item.diagnostic.authFlow} · Token: {item.diagnostic.tokenType || 'N/D'} ·
                    Long-lived: {item.diagnostic.longLivedExchanged ? 'Sim' : 'Não'}
                  </p>
                  <p className="break-words">
                    Concedidas: {item.diagnostic.permissionsGranted.join(', ') || 'nenhuma'}
                  </p>
                  {item.diagnostic.permissionsDeclined.length > 0 && (
                    <p className="text-red-700 break-words">
                      Recusadas: {item.diagnostic.permissionsDeclined.join(', ')}
                    </p>
                  )}
                  {item.diagnostic.granularScopes.length > 0 && (
                    <div>
                      {item.diagnostic.granularScopes.map((gs, idx) => (
                        <p key={`${gs.scope}-${idx}`}>
                          {gs.scope}: {gs.targetCount} target(s){' '}
                          {gs.targetIdsMasked.length > 0 ? `[${gs.targetIdsMasked.join(', ')}]` : ''}
                        </p>
                      ))}
                    </div>
                  )}
                  <div>
                    {item.diagnostic.routes.map((rt, idx) => (
                      <p
                        key={`${rt.route}-${idx}`}
                        className={rt.status === 'error' ? 'text-red-700' : ''}
                      >
                        {rt.route}: {rt.status} ({rt.count})
                        {rt.error ? ` — ${rt.error}` : ''}
                      </p>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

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
                          priceMonthlyCents: parseReaisToCents(e.target.value),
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
                    {(() => {
                      const planName =
                        adminData.plans.find((p) => p.id === u.planId)?.name || u.planId;
                      const isLifetime = u.role === 'admin' || (u.accessUntil || '').startsWith('2099');
                      const statusPt =
                        isLifetime
                          ? 'Vitalício'
                          : u.subscriptionStatus === 'active'
                            ? 'Ativo'
                            : u.subscriptionStatus === 'demo'
                              ? 'Demo'
                              : u.subscriptionStatus === 'past_due'
                                ? 'Pendente'
                                : 'Cancelado';
                      return `${planName} · ${statusPt}`;
                    })()}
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold text-[#140B24]">
              Erros da fila ({adminData.errors.length})
            </h3>
            {adminData.errors.length > 0 && (
              <button
                type="button"
                onClick={() => void handleArchiveErrors()}
                className="min-h-[34px] rounded-lg border border-[#D8CEF0] bg-[#F4F2F8] px-3 text-xs font-semibold text-[#5B21B6] hover:bg-[#EAE4F5]"
              >
                Arquivar para histórico
              </button>
            )}
          </div>
          {adminData.errors.length === 0 ? (
            <p className="mt-3 text-sm text-[#584E6E]">Nenhum erro pendente na fila.</p>
          ) : (
            <div className="mt-3 divide-y divide-[#E4DFEE] text-sm">
              {adminData.errors.map((errItem) => (
                <div key={errItem.id} className="py-2.5">
                  <p className="font-semibold text-red-700">
                    {errItem.userEmail}
                    {errItem.deadLetter ? ' · Erro definitivo (loop encerrado)' : ''}
                  </p>
                  <p className="text-xs text-[#1B1429]">{errItem.lastError}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-[#584E6E] tabular-nums">
                    Tentativas: {errItem.retryCount} · {formatDateTimePtBr(errItem.updatedAt)}
                  </p>
                </div>
              ))}
            </div>
          )}

          {adminData.archivedErrors && adminData.archivedErrors.length > 0 && (
            <div className="mt-4 border-t border-[#E4DFEE] pt-3">
              <p className="text-xs font-semibold text-[#584E6E]">
                Histórico de erros arquivados ({adminData.archivedErrors.length})
              </p>
              <div className="mt-2 space-y-2 text-xs text-[#584E6E]">
                {adminData.archivedErrors.slice(0, 6).map((arch) => (
                  <div key={arch.id} className="rounded-lg bg-[#FAFAFA] px-3 py-2">
                    <p className="font-semibold text-[#140B24]">{arch.userEmail}</p>
                    <p className="truncate">{arch.lastError}</p>
                    <p className="font-mono text-[10px]">
                      Arquivado em {formatDateTimePtBr(arch.archivedAt)} · {arch.reason}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* MCP Keys Lifecycle Table */}
      <section className="overflow-hidden rounded-2xl border border-[#D8CEF0] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E4DFEE] px-5 py-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-[#5B21B6]" />
            <div>
              <h3 className="text-lg font-bold text-[#140B24]">
                Chaves MCP ({adminData.mcpKeys?.length ?? 0})
              </h3>
              <p className="text-xs text-[#584E6E]">
                Chaves MCP não expiram ao publicar deploy — só param quando revogadas manualmente.
              </p>
            </div>
          </div>
        </div>
        {!adminData.mcpKeys || adminData.mcpKeys.length === 0 ? (
          <p className="px-5 py-4 text-sm text-[#584E6E]">Nenhuma chave MCP criada ainda.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F4F2F8] font-semibold text-[#584E6E]">
                <tr>
                  <th className="px-4 py-2.5">Nome / Assistente</th>
                  <th className="px-4 py-2.5">Dono</th>
                  <th className="px-4 py-2.5">Prefixo</th>
                  <th className="px-4 py-2.5">Criada em</th>
                  <th className="px-4 py-2.5">Último uso</th>
                  <th className="px-4 py-2.5">Validade</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4DFEE]">
                {adminData.mcpKeys.map((k) => (
                  <tr key={k.id} className="hover:bg-[#FAFAFA]">
                    <td className="px-4 py-2.5">
                      <p className="font-semibold text-[#140B24]">{k.label}</p>
                      <p className="text-[11px] text-[#584E6E]">{k.assistantName}</p>
                    </td>
                    <td className="px-4 py-2.5 text-[#584E6E]">{k.userEmail}</td>
                    <td className="px-4 py-2.5 font-mono text-[#140B24]">{k.keyPrefix}…</td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-[#584E6E]">
                      {formatDateTimePtBr(k.createdAt)}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-[#584E6E]">
                      {k.lastUsedAt ? formatDateTimePtBr(k.lastUsedAt) : 'Ainda não usada'}
                    </td>
                    <td className="px-4 py-2.5 text-[#140B24]">
                      {k.validityLabel || 'Sem expiração (só revoga manualmente)'}
                    </td>
                    <td className="px-4 py-2.5 font-semibold">
                      <span
                        className={
                          k.status === 'active'
                            ? 'text-[#15803D]'
                            : k.status === 'expired'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }
                      >
                        {k.status === 'active'
                          ? 'Ativa'
                          : k.status === 'expired'
                            ? 'Expirada'
                            : 'Revogada'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Daily 07:30 Permission Alert + Meta App Review Checklist */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-[#D8CEF0] bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BellRing className="h-5 w-5 text-[#5B21B6]" />
              <h3 className="text-base font-bold text-[#140B24]">Alertas de permissão (07:30)</h3>
            </div>
            <button
              type="button"
              disabled={checkingToday}
              onClick={() => void handleCheckTodayAlerts()}
              className="min-h-[36px] rounded-lg bg-[#5B21B6] px-3 text-xs font-bold text-white hover:bg-[#4C1D95] disabled:opacity-60"
            >
              {checkingToday ? 'Verificando...' : 'Checar posts de hoje'}
            </button>
          </div>
          <div className="mt-3 space-y-2 text-xs text-[#584E6E]">
            <p>
              Agenda:{' '}
              <strong className="text-[#140B24]">
                {adminData.dailyAlertStatus?.scheduleLabel || 'Diário às 07:30 (America/Sao_Paulo)'}
              </strong>
            </p>
            <p>
              Posts de hoje bloqueados:{' '}
              <strong
                className={
                  (adminData.dailyAlertStatus?.todayBlockedCount ?? 0) > 0
                    ? 'text-red-700'
                    : 'text-[#15803D]'
                }
              >
                {adminData.dailyAlertStatus?.todayBlockedCount ?? 0}
              </strong>
            </p>
            <p>
              Última checagem:{' '}
              <strong className="font-mono text-[#140B24]">
                {adminData.dailyAlertStatus?.lastRunAt
                  ? formatDateTimePtBr(adminData.dailyAlertStatus.lastRunAt)
                  : 'Aguardando próximo ciclo após 07:30'}
              </strong>
            </p>
            <p
              className={`rounded-lg px-3 py-2 ${
                adminData.dailyAlertStatus?.emailConfigured
                  ? 'bg-[#F0FDF4] text-[#15803D]'
                  : 'bg-amber-50 text-amber-900'
              }`}
            >
              {adminData.dailyAlertStatus?.emailConfigured
                ? 'Envio de e-mail configurado (RESEND_API_KEY / ALERT_WEBHOOK_URL ativo).'
                : 'Alertas aparecem imediatamente no painel. Para também receber por e-mail às 07:30, configure RESEND_API_KEY ou ALERT_WEBHOOK_URL nas variáveis do servidor.'}
            </p>
          </div>
        </section>

        <section className="rounded-2xl border border-[#D8CEF0] bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckSquare className="h-5 w-5 text-[#5B21B6]" />
              <h3 className="text-base font-bold text-[#140B24]">Checklist Meta App Review &amp; Ícone</h3>
            </div>
            <a
              href="https://developers.facebook.com/apps/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-[#D8CEF0] bg-[#F4F2F8] px-3 py-1.5 text-xs font-semibold text-[#5B21B6] hover:bg-[#EAE4F5]"
            >
              Meta Developers <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <p className="mt-2 text-xs text-[#584E6E]">
            A recusa do ícone 1024×1024 acontece na interface da Meta (não no código do app). Use este
            checklist para concluir o envio do App Review:
          </p>
          <ul className="mt-3 space-y-2 text-xs text-[#1B1429]">
            {[
              {
                id: 'icon',
                label: 'Ícone 1024×1024 PNG/JPG (RGB/sRGB, sem transparência/alpha, < 5 MB, sem metadados EXIF; tente guia anônima ou converter via Preview/GIMP).',
              },
              {
                id: 'screencast',
                label: 'Screencast completo mostrando login OAuth, seleção de Página/Instagram e publicação real.',
              },
              {
                id: 'calls',
                label: 'Chamadas de teste aprovadas no painel Meta (pages_manage_posts, pages_read_engagement, instagram_content_publish, instagram_basic).',
              },
              {
                id: 'test_user',
                label: 'Usuário/instruções de teste preenchidas com acesso a uma Página de teste e conta profissional.',
              },
              {
                id: 'policies',
                label: 'URLs públicas conferidas: Privacidade, Termos e Exclusão de Dados (/privacidade, /termos, /exclusao).',
              },
            ].map((item) => (
              <li key={item.id}>
                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(appReviewChecks[item.id])}
                    onChange={() => toggleAppReviewItem(item.id)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#5B21B6]"
                  />
                  <span className={appReviewChecks[item.id] ? 'text-[#584E6E] line-through' : ''}>
                    {item.label}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* TikTok Sandbox / Production & Direct Post Config (NO secrets!) */}
      {tiktokDraft && (
        <section className="rounded-2xl border border-[#D8CEF0] bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-[#140B24]">
                Configuração TikTok (Sandbox / Production)
              </h3>
              <p className="text-xs text-[#584E6E]">
                Define ambiente e escopos solicitados no OAuth sem expor Client Key ou Secret.
              </p>
            </div>
            <button
              type="button"
              disabled={savingTikTok}
              onClick={async () => {
                setSavingTikTok(true);
                setError('');
                setNotice('');
                try {
                  const res = await apiRequest<{ tiktokConfig: TikTokConfig; admin: AdminSnapshot }>(
                    '/api/admin/tiktok-config',
                    {
                      method: 'PATCH',
                      body: JSON.stringify({
                        environment: tiktokDraft.environment,
                        directPostEnabled: tiktokDraft.directPostEnabled,
                        auditApproved: tiktokDraft.auditApproved,
                        defaultPublishMode: tiktokDraft.defaultPublishMode,
                      }),
                    },
                  );
                  setAdminData(res.admin);
                  setTikTokDraft(res.tiktokConfig);
                  await onRefreshDashboard();
                  setNotice(
                    `Configuração TikTok salva (${res.tiktokConfig.environment} · escopos: ${res.tiktokConfig.requestedScopes.join(', ')}).`,
                  );
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Erro ao salvar configuração TikTok.');
                } finally {
                  setSavingTikTok(false);
                }
              }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#5B21B6] px-4 text-xs font-bold text-white hover:bg-[#4C1D95] disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {savingTikTok ? 'Salvando...' : 'Salvar TikTok'}
            </button>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs font-semibold text-[#140B24]">
              Ambiente OAuth
              <select
                value={tiktokDraft.environment}
                onChange={(e) =>
                  setTikTokDraft({
                    ...tiktokDraft,
                    environment: e.target.value === 'production' ? 'production' : 'sandbox',
                  })
                }
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[#C9BEE0] bg-white px-2.5 text-xs text-[#140B24]"
              >
                <option value="sandbox">Sandbox (testes)</option>
                <option value="production">Production (após aprovação)</option>
              </select>
            </label>

            <label className="text-xs font-semibold text-[#140B24]">
              Modo padrão de envio
              <select
                value={tiktokDraft.defaultPublishMode}
                onChange={(e) =>
                  setTikTokDraft({
                    ...tiktokDraft,
                    defaultPublishMode: e.target.value === 'upload_draft' ? 'upload_draft' : 'direct_post',
                  })
                }
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[#C9BEE0] bg-white px-2.5 text-xs text-[#140B24]"
              >
                <option value="direct_post">Direct Post (video.publish)</option>
                <option value="upload_draft">Upload / Rascunho (video.upload)</option>
              </select>
            </label>

            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2 text-xs text-[#140B24]">
              <input
                type="checkbox"
                checked={tiktokDraft.directPostEnabled}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  setTikTokDraft({
                    ...tiktokDraft,
                    directPostEnabled: enabled,
                    defaultPublishMode: enabled ? tiktokDraft.defaultPublishMode : 'upload_draft',
                    requestedScopes: enabled
                      ? ['user.info.basic', 'video.upload', 'video.publish']
                      : ['user.info.basic', 'video.upload'],
                  });
                }}
                className="h-4 w-4 accent-[#5B21B6]"
              />
              <span>Direct Post habilitado no app TikTok</span>
            </label>

            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2 text-xs text-[#140B24]">
              <input
                type="checkbox"
                checked={tiktokDraft.auditApproved}
                onChange={(e) =>
                  setTikTokDraft({ ...tiktokDraft, auditApproved: e.target.checked })
                }
                className="h-4 w-4 accent-[#5B21B6]"
              />
              <span>Auditoria TikTok aprovada (post público)</span>
            </label>
          </div>

          <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 font-mono text-[11px] text-[#584E6E]">
            <span>
              Escopos OAuth:{' '}
              <strong className="text-[#5B21B6]">
                {tiktokDraft.requestedScopes.join(', ')}
              </strong>
            </span>
            <span>
              Credenciais no servidor:{' '}
              <strong className={tiktokDraft.configured ? 'text-[#15803D]' : 'text-amber-700'}>
                {tiktokDraft.configured ? 'Configuradas (ocultas)' : 'Não configuradas'}
              </strong>
            </span>
            <span className="break-all">Callback: {tiktokDraft.redirectUri}</span>
          </div>
        </section>
      )}
    </div>
  );
};
