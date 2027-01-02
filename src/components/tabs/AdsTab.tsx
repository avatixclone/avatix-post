import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Megaphone,
  Pause,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import type {
  AdsAccount,
  AdsCampaign,
  AdsNetwork,
  AdsOverviewPayload,
  DashboardSnapshot,
} from '../../types';
import { apiRequest, formatCurrencyBRL, formatDateTimePtBr } from '../../lib/api';

interface AdsTabProps {
  dashboard: DashboardSnapshot;
  onGoToPlan: () => void;
}

const NETWORK_LABEL: Record<AdsNetwork, string> = {
  google_ads: 'Google Ads',
  meta_ads: 'Meta Ads',
  youtube_ads: 'YouTube Ads',
};

const NETWORK_COLOR: Record<AdsNetwork, string> = {
  google_ads: 'bg-[#5B21B6]',
  meta_ads: 'bg-[#1D4ED8]',
  youtube_ads: 'bg-[#DC2626]',
};

type WindowKey = 'today' | 'last7d' | 'last30d';

export const AdsTab: React.FC<AdsTabProps> = ({ dashboard, onGoToPlan }) => {
  const [overview, setOverview] = useState<AdsOverviewPayload | null>(null);
  const [selectedClient, setSelectedClient] = useState<string>('');
  const [windowKey, setWindowKey] = useState<WindowKey>('last30d');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [expandedCampId, setExpandedCampId] = useState<string | null>(null);

  // Confirmation modals
  const [statusConfirm, setStatusConfirm] = useState<{
    campaign: AdsCampaign;
    targetStatus: 'ACTIVE' | 'PAUSED';
  } | null>(null);
  const [budgetConfirm, setBudgetConfirm] = useState<{
    campaign: AdsCampaign;
    valueReais: string;
  } | null>(null);
  const [boostOpen, setBoostOpen] = useState(false);
  const [boostPostId, setBoostPostId] = useState('');
  const [boostAccountId, setBoostAccountId] = useState('');
  const [boostName, setBoostName] = useState('');
  const [boostDailyReais, setBoostDailyReais] = useState('25');
  const [boostDays, setBoostDays] = useState('7');
  const [boostUrl, setBoostUrl] = useState('https://post.avatix.com.br');
  const [boostAudience, setBoostAudience] = useState('Brasil · 25–54 anos · Público semelhante');
  const [boostCta, setBoostCta] = useState('Saiba mais');

  const loadOverview = useCallback(async (client?: string) => {
    setError('');
    setLoading(true);
    try {
      const qs = client ? `?client=${encodeURIComponent(client)}` : '';
      const data = await apiRequest<AdsOverviewPayload>(`/api/ads/overview${qs}`);
      setOverview(data);
      setSelectedClient(data.activeClient);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar painel de anúncios.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleSyncNow = async () => {
    setSyncing(true);
    setError('');
    setNotice('');
    try {
      const data = await apiRequest<AdsOverviewPayload>('/api/ads/sync', {
        method: 'POST',
        body: JSON.stringify({ client: selectedClient || undefined }),
      });
      setOverview(data);
      setNotice('Dados de anúncios atualizados com sucesso.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar dados.');
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleAccount = async (account: AdsAccount) => {
    if (!overview) return;
    setBusy(true);
    setError('');
    try {
      const currentSelected = overview.accounts.filter((a) => a.selected).map((a) => a.id);
      const next = account.selected
        ? currentSelected.filter((id) => id !== account.id)
        : [...currentSelected, account.id];
      const data = await apiRequest<AdsOverviewPayload>('/api/ads/accounts/select', {
        method: 'POST',
        body: JSON.stringify({
          client: selectedClient,
          selectedAccountIds: next,
          emailAlertsEnabled: overview.access.emailAlertsEnabled,
        }),
      });
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar seleção de contas.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEmailAlerts = async () => {
    if (!overview) return;
    setBusy(true);
    setError('');
    try {
      const nextIds = overview.accounts.filter((a) => a.selected).map((a) => a.id);
      const data = await apiRequest<AdsOverviewPayload>('/api/ads/accounts/select', {
        method: 'POST',
        body: JSON.stringify({
          client: selectedClient,
          selectedAccountIds: nextIds,
          emailAlertsEnabled: !overview.access.emailAlertsEnabled,
        }),
      });
      setOverview(data);
      setNotice(
        !overview.access.emailAlertsEnabled
          ? 'Alertas por e-mail ativados para saldo baixo e campanhas sem conversão.'
          : 'Alertas por e-mail desativados.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar alerta por e-mail.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmStatusChange = async () => {
    if (!statusConfirm) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ overview: AdsOverviewPayload }>(
        `/api/ads/campaigns/${statusConfirm.campaign.id}/status`,
        {
          method: 'POST',
          body: JSON.stringify({
            status: statusConfirm.targetStatus,
            confirmed: true,
            client: selectedClient,
          }),
        },
      );
      setOverview(res.overview);
      setNotice(
        statusConfirm.targetStatus === 'PAUSED'
          ? `Campanha "${statusConfirm.campaign.name}" pausada com registro em auditoria.`
          : `Campanha "${statusConfirm.campaign.name}" reativada com registro em auditoria.`,
      );
      setStatusConfirm(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar status.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmBudgetChange = async () => {
    if (!budgetConfirm) return;
    const normalized = Number(budgetConfirm.valueReais.replace(',', '.'));
    if (!Number.isFinite(normalized) || normalized < 5) {
      setError('Informe um orçamento diário válido (mínimo R$ 5,00/dia).');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ overview: AdsOverviewPayload }>(
        `/api/ads/campaigns/${budgetConfirm.campaign.id}/budget`,
        {
          method: 'POST',
          body: JSON.stringify({
            dailyBudgetCents: Math.round(normalized * 100),
            confirmed: true,
            client: selectedClient,
          }),
        },
      );
      setOverview(res.overview);
      setNotice(`Orçamento diário de "${budgetConfirm.campaign.name}" atualizado e auditado.`);
      setBudgetConfirm(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao ajustar orçamento.');
    } finally {
      setBusy(false);
    }
  };

  const openBoostModal = () => {
    if (!overview) return;
    const firstPost = overview.publishedPostsForBoost[0];
    const firstAcc = overview.accounts[0];
    setBoostPostId(firstPost?.postId || '');
    setBoostAccountId(firstAcc?.id || '');
    setBoostName(firstPost ? `Impulsionamento — ${firstPost.caption.slice(0, 42)}` : 'Nova campanha rascunho');
    setBoostCta(firstAcc?.network === 'meta_ads' ? 'Saiba mais' : 'Acessar');
    setBoostOpen(true);
  };

  const handleCreateDraftFromPost = async (e: React.FormEvent) => {
    e.preventDefault();
    const dailyNum = Number(boostDailyReais.replace(',', '.'));
    const daysNum = Math.max(1, Math.round(Number(boostDays) || 7));
    if (!boostPostId || !boostAccountId) {
      setError('Selecione um post publicado e a conta de anúncios.');
      return;
    }
    if (!Number.isFinite(dailyNum) || dailyNum < 5) {
      setError('Orçamento diário mínimo de R$ 5,00.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ overview: AdsOverviewPayload }>('/api/ads/campaigns/from-post', {
        method: 'POST',
        body: JSON.stringify({
          postId: boostPostId,
          accountId: boostAccountId,
          name: boostName.trim(),
          dailyBudgetCents: Math.round(dailyNum * 100),
          days: daysNum,
          destinationUrl: boostUrl.trim(),
          audienceSummary: boostAudience.trim(),
          callToAction: boostCta.trim() || 'Saiba mais',
          confirmed: true,
          client: selectedClient,
        }),
      });
      setOverview(res.overview);
      setBoostOpen(false);
      setNotice('Rascunho de campanha criado! Ele NÃO é publicado automaticamente — revise antes de ativar.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar rascunho de campanha.');
    } finally {
      setBusy(false);
    }
  };

  const maxDailyTotal = useMemo(() => {
    if (!overview) return 1;
    return Math.max(
      1,
      ...overview.dailySeries.map(
        (d) => d.googleSpendCents + d.metaSpendCents + d.youtubeSpendCents,
      ),
    );
  }, [overview]);

  const maxNetSpend = useMemo(() => {
    if (!overview) return 1;
    return Math.max(1, ...overview.byNetwork.map((n) => n.spend30dCents));
  }, [overview]);

  if (loading && !overview) {
    return <p className="py-8 text-sm text-[#584E6E]">Carregando painel de anúncios...</p>;
  }

  if (!overview) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        {error || 'Não foi possível carregar o módulo de Anúncios.'}
      </div>
    );
  }

  const activeKpi = overview.kpis[windowKey];
  const priceLabel = formatCurrencyBRL(overview.addonConfig.priceMonthlyCents);
  const selectedBoostPost = overview.publishedPostsForBoost.find((p) => p.postId === boostPostId);
  const estimatedBoostTotal =
    Math.max(0, Number(boostDailyReais.replace(',', '.')) || 0) *
    Math.max(1, Math.round(Number(boostDays) || 7));

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="flex items-center gap-2 text-2xl font-extrabold text-[#140B24]">
              <Megaphone className="h-6 w-6 text-[#5B21B6]" />
              Anúncios
            </h2>
            <span className="rounded-md bg-[#F4F2F8] px-2 py-0.5 font-mono text-[11px] font-bold text-[#5B21B6]">
              {overview.mode === 'live'
                ? 'API Oficial ao vivo'
                : overview.mode === 'mixed'
                  ? 'Misto (Demo + Oficial)'
                  : 'Modo demonstração'}
            </span>
          </div>
          <p className="mt-1 text-sm text-[#584E6E]">
            Google Ads, Meta Ads e YouTube Ads isolados por cliente · Última sincronização:{' '}
            <strong className="font-mono text-xs text-[#140B24]">
              {formatDateTimePtBr(overview.lastSyncedAt)}
            </strong>{' '}
            (cache de {Math.round(overview.cacheTtlSec / 60)} min).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filtrar por cliente"
            value={selectedClient}
            onChange={(e) => {
              const next = e.target.value;
              setSelectedClient(next);
              void loadOverview(next);
            }}
            className="min-h-[42px] rounded-xl border border-[#E4DFEE] bg-white px-3 text-sm font-semibold text-[#140B24]"
          >
            {overview.clients.map((c) => (
              <option key={c} value={c}>
                Cliente: {c}
              </option>
            ))}
            {overview.clients.length > 1 && <option value="ALL">Todos os clientes</option>}
          </select>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[#E4DFEE] bg-white px-3.5 text-sm font-semibold text-[#140B24] hover:bg-[#F4F2F8] disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 text-[#5B21B6] ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Atualizando...' : 'Atualizar agora'}
          </button>

          <button
            type="button"
            disabled={overview.mode === 'demo' || overview.publishedPostsForBoost.length === 0}
            title={
              overview.mode === 'demo'
                ? 'Indisponível em modo demonstração. Aguarde aprovação oficial Google Ads / Meta Ads.'
                : undefined
            }
            onClick={openBoostModal}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#A3E635] px-4 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Sparkles className="h-4 w-4" />
            Impulsionar post
          </button>
        </div>
      </div>

      {/* Add-on Status Banner */}
      {!overview.access.hasFullAccess && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border-2 border-[#5B21B6] bg-white p-5">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wide text-[#5B21B6]">
              {overview.access.status === 'locked'
                ? 'Pacote Anúncios expirado (contas e histórico preservados)'
                : 'Prévia em demonstração · Pacote Anúncios'}
            </p>
            <h3 className="mt-1 text-lg font-extrabold text-[#140B24]">
              {overview.addonConfig.name} —{' '}
              {overview.addonConfig.billingActive ? `${priceLabel}/mês` : 'preço final em ativação'}
            </h3>
            <p className="mt-1 text-sm text-[#584E6E]">
              Inclui até {overview.addonConfig.includedAdAccounts} contas de anúncio (Google Ads, Meta Ads e
              YouTube Ads). Conta extra: {formatCurrencyBRL(overview.addonConfig.extraAdAccountCents)}/mês.
              Você nunca paga comissão sobre verba de mídia; recargas acontecem direto na plataforma oficial.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToPlan}
            className="min-h-[44px] rounded-xl bg-[#5B21B6] px-5 text-sm font-bold text-white hover:bg-[#4C1D95]"
          >
            Ver no Plano
          </button>
        </div>
      )}

      {/* Official API Approvals Banner */}
      {overview.approvals.notes.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="flex items-center gap-2 font-bold">
            <AlertTriangle className="h-4 w-4 text-amber-700" />
            Aprovações oficiais pendentes para conexão ao vivo (exibindo dados de demonstração)
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-900">
            {overview.approvals.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-amber-900">
            <strong>Botões bloqueados em demonstração:</strong> Pausar/Ativar, Orçamento, Impulsionar e
            Recarregar ficam desabilitados sobre dados demo para evitar qualquer falsa impressão de ação real.
            Quando as APIs oficiais forem aprovadas, &ldquo;Recarregar&rdquo; abrirá apenas o faturamento oficial
            do Google Ads ou Meta (zero Pix/cartão dentro do Avatix Post).
          </p>
        </div>
      )}

      {notice && (
        <p className="flex items-center gap-2 rounded-xl bg-[#F0FDF4] px-4 py-3 text-sm font-medium text-[#15803D]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </p>
      )}

      {/* Accounts Selector & Official Recharge Links */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-[#140B24]">
              Contas de anúncio ({overview.accounts.length})
            </h3>
            <p className="text-xs text-[#584E6E]">
              Marque quais contas entram nos gráficos. O botão &ldquo;Recarregar&rdquo; abre o painel oficial da plataforma.
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#140B24]">
            <input
              type="checkbox"
              disabled={busy}
              checked={overview.access.emailAlertsEnabled}
              onChange={() => void handleToggleEmailAlerts()}
              className="accent-[#5B21B6]"
            />
            Alertas por e-mail
          </label>
        </div>

        <div className="mt-4 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {overview.accounts.map((acc) => (
            <div
              key={acc.id}
              className="flex flex-col justify-between gap-3 rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={acc.selected}
                    onChange={() => void handleToggleAccount(acc)}
                    className="mt-1 accent-[#5B21B6]"
                  />
                  <div>
                    <p className="text-sm font-bold text-[#140B24]">{acc.name}</p>
                    <p className="font-mono text-[11px] text-[#584E6E]">
                      {NETWORK_LABEL[acc.network]} · {acc.externalAccountId}
                    </p>
                    <p className="text-[11px] text-[#584E6E]">Cliente: {acc.clientLabel}</p>
                  </div>
                </label>
                <span className="shrink-0 font-mono text-[10px] font-bold uppercase text-amber-700">
                  {acc.mode === 'demo' ? 'DEMO' : 'OFICIAL'}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-[#E4DFEE] pt-2.5">
                <div className="text-xs">
                  <p className="text-[#584E6E]">Saldo estimado</p>
                  <p className="font-mono font-bold text-[#140B24] tabular-nums">
                    {typeof acc.balanceCents === 'number'
                      ? formatCurrencyBRL(acc.balanceCents)
                      : 'Pós-pago'}
                  </p>
                </div>
                {acc.mode === 'demo' ? (
                  <button
                    type="button"
                    disabled
                    title="Desabilitado em modo demonstração. Conecte uma conta oficial após aprovação Google/Meta."
                    className="inline-flex min-h-[36px] cursor-not-allowed items-center gap-1.5 rounded-lg bg-[#E4DFEE] px-3 text-xs font-bold text-[#584E6E] opacity-75"
                  >
                    <Wallet className="h-3.5 w-3.5" />
                    Recarregar (demo)
                  </button>
                ) : (
                  <a
                    href={acc.billingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#140B24] px-3 text-xs font-bold text-white hover:bg-[#2A164F]"
                  >
                    <Wallet className="h-3.5 w-3.5 text-[#A3E635]" />
                    Recarregar
                    <ExternalLink className="h-3 w-3 opacity-80" />
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Window Switcher + KPI Cards */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-bold text-[#140B24]">Desempenho consolidado</h3>
          <div className="flex items-center gap-1 rounded-xl bg-[#F4F2F8] p-1">
            {(
              [
                ['today', 'Hoje'],
                ['last7d', '7 dias'],
                ['last30d', '30 dias'],
              ] as Array<[WindowKey, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setWindowKey(key)}
                className={`min-h-[36px] rounded-lg px-3.5 text-xs font-bold transition-colors ${
                  windowKey === key ? 'bg-white text-[#5B21B6] shadow-sm' : 'text-[#584E6E]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-[#E4DFEE] bg-white p-4">
            <p className="text-xs text-[#584E6E]">Investimento</p>
            <p className="mt-1 font-mono text-xl font-extrabold text-[#140B24] tabular-nums">
              {formatCurrencyBRL(activeKpi.spendCents)}
            </p>
          </div>
          <div className="rounded-2xl border border-[#E4DFEE] bg-white p-4">
            <p className="text-xs text-[#584E6E]">Cliques / CTR</p>
            <p className="mt-1 font-mono text-xl font-extrabold text-[#140B24] tabular-nums">
              {activeKpi.clicks.toLocaleString('pt-BR')}
            </p>
            <p className="font-mono text-xs text-[#5B21B6] tabular-nums">CTR {activeKpi.ctrPct}%</p>
          </div>
          <div className="rounded-2xl border border-[#E4DFEE] bg-white p-4">
            <p className="text-xs text-[#584E6E]">CPC médio / Visitas</p>
            <p className="mt-1 font-mono text-xl font-extrabold text-[#140B24] tabular-nums">
              {formatCurrencyBRL(activeKpi.cpcCents)}
            </p>
            <p className="font-mono text-xs text-[#584E6E] tabular-nums">
              {activeKpi.visits.toLocaleString('pt-BR')} visitas
            </p>
          </div>
          <div className="rounded-2xl border border-[#E4DFEE] bg-white p-4">
            <p className="text-xs text-[#584E6E]">Conversões / CPA</p>
            <p className="mt-1 font-mono text-xl font-extrabold text-[#15803D] tabular-nums">
              {activeKpi.conversions.toLocaleString('pt-BR')}
            </p>
            <p className="font-mono text-xs text-[#584E6E] tabular-nums">
              CPA {activeKpi.conversions > 0 ? formatCurrencyBRL(activeKpi.cpaCents) : '—'}
            </p>
          </div>
        </div>

        {(overview.kpis.balanceCents !== null || overview.kpis.promoCreditCents !== null) && (
          <div className="grid gap-3 sm:grid-cols-2">
            {overview.kpis.balanceCents !== null && (
              <div className="rounded-xl border border-[#E4DFEE] bg-white px-4 py-3 text-sm">
                <span className="text-[#584E6E]">Saldo somado nas contas selecionadas: </span>
                <strong className="font-mono text-[#140B24] tabular-nums">
                  {formatCurrencyBRL(overview.kpis.balanceCents)}
                </strong>
              </div>
            )}
            {overview.kpis.promoCreditCents !== null && (
              <div className="rounded-xl border border-[#D8CEF0] bg-[#F4F2F8] px-4 py-3 text-sm">
                <span className="text-[#584E6E]">Crédito promocional: </span>
                <strong className="font-mono text-[#5B21B6] tabular-nums">
                  {formatCurrencyBRL(overview.kpis.promoCreditCents)}
                </strong>
                {overview.kpis.promoCreditExpiresAt && (
                  <span className="ml-2 text-xs text-[#584E6E]">
                    (vence em {overview.kpis.promoCreditExpiresAt.slice(0, 10)})
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Best Campaign ("Ninho") & Alerts */}
      <div className="grid gap-5 lg:grid-cols-2">
        {overview.bestCampaign && (
          <section className="rounded-2xl border-2 border-[#A3E635] bg-white p-5">
            <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#3F6212]">
              <Award className="h-4 w-4 text-[#65A30D]" />
              Ninho — Melhor campanha em 30 dias
            </p>
            <h4 className="mt-2 text-lg font-extrabold text-[#140B24]">
              {overview.bestCampaign.name}
            </h4>
            <p className="text-xs text-[#584E6E]">
              {NETWORK_LABEL[overview.bestCampaign.network]} · {overview.bestCampaign.accountName}
            </p>
            <p className="mt-3 text-sm text-[#1B1429]">{overview.bestCampaign.reason}</p>
            <div className="mt-3 flex flex-wrap gap-4 font-mono text-xs font-bold tabular-nums">
              <span className="text-[#15803D]">
                CPA: {formatCurrencyBRL(overview.bestCampaign.cpaCents)}
              </span>
              <span className="text-[#140B24]">
                Conversões: {overview.bestCampaign.conversions}
              </span>
              <span className="text-[#584E6E]">
                Gasto: {formatCurrencyBRL(overview.bestCampaign.spendCents)}
              </span>
            </div>
          </section>
        )}

        <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
          <h4 className="flex items-center gap-2 text-base font-bold text-[#140B24]">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            Alertas inteligentes ({overview.alerts.length})
          </h4>
          {overview.alerts.length === 0 ? (
            <p className="mt-3 text-sm text-[#584E6E]">Nenhum alerta crítico nas contas selecionadas.</p>
          ) : (
            <div className="mt-3 space-y-2.5">
              {overview.alerts.map((alert) => (
                <div
                  key={alert.id}
                  className={`rounded-xl border p-3 text-xs ${
                    alert.severity === 'critical'
                      ? 'border-red-200 bg-red-50 text-red-900'
                      : 'border-amber-200 bg-amber-50 text-amber-950'
                  }`}
                >
                  <p className="font-semibold">{alert.message}</p>
                  {alert.actionUrl && (
                    <a
                      href={alert.actionUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1.5 inline-flex items-center gap-1 font-bold underline"
                    >
                      {alert.actionLabel || 'Abrir na plataforma oficial'}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Charts: Daily Series + Cross-network comparison */}
      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
          <h4 className="text-base font-bold text-[#140B24]">Investimento diário (últimos 14 dias)</h4>
          <p className="mt-1 text-xs text-[#584E6E]">
            Roxo: Google Ads · Azul: Meta Ads · Vermelho: YouTube Ads
          </p>
          <div className="mt-4 flex h-40 items-end gap-1.5">
            {overview.dailySeries.map((pt) => {
              const total = pt.googleSpendCents + pt.metaSpendCents + pt.youtubeSpendCents;
              const pct = Math.max(8, Math.round((total / maxDailyTotal) * 100));
              const gPct = total > 0 ? (pt.googleSpendCents / total) * 100 : 0;
              const mPct = total > 0 ? (pt.metaSpendCents / total) * 100 : 0;
              const yPct = total > 0 ? (pt.youtubeSpendCents / total) * 100 : 0;
              return (
                <div
                  key={pt.date}
                  className="flex flex-1 flex-col items-center gap-1"
                  title={`${pt.date}: ${formatCurrencyBRL(total)} · ${pt.totalClicks} cliques · ${pt.totalConversions} conv.`}
                >
                  <div
                    className="flex w-full flex-col-reverse overflow-hidden rounded-t-md bg-[#F4F2F8]"
                    style={{ height: `${pct}%` }}
                  >
                    <div className="bg-[#5B21B6]" style={{ height: `${gPct}%` }} />
                    <div className="bg-[#1D4ED8]" style={{ height: `${mPct}%` }} />
                    <div className="bg-[#DC2626]" style={{ height: `${yPct}%` }} />
                  </div>
                  <span className="font-mono text-[9px] text-[#584E6E]">{pt.date.slice(0, 5)}</span>
                </div>
              );
            })}
          </div>
        </section>

        <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
          <h4 className="text-base font-bold text-[#140B24]">Comparativo Google × Meta × YouTube (30d)</h4>
          <div className="mt-4 space-y-4">
            {overview.byNetwork.map((net) => {
              const widthPct = net.spend30dCents > 0 ? Math.max(6, Math.round((net.spend30dCents / maxNetSpend) * 100)) : 0;
              return (
                <div key={net.network} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-[#140B24]">{net.label}</span>
                    <span className="font-mono text-[#584E6E] tabular-nums">
                      {formatCurrencyBRL(net.spend30dCents)} · {net.conversions30d} conv.
                      {net.cpa30dCents > 0 ? ` · CPA ${formatCurrencyBRL(net.cpa30dCents)}` : ''}
                    </span>
                  </div>
                  <div className="h-3 w-full overflow-hidden rounded-full bg-[#F4F2F8]">
                    <div
                      className={`h-full rounded-full ${NETWORK_COLOR[net.network]}`}
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Campaigns List */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-bold text-[#140B24]">
            Campanhas ({overview.campaigns.length})
          </h3>
          <p className="text-xs text-[#584E6E]">
            Toda alteração de status ou orçamento exige confirmação explícita e grava auditoria.
          </p>
        </div>

        <div className="mt-4 space-y-3">
          {overview.campaigns.map((camp) => {
            const w = camp[windowKey];
            const isExpanded = expandedCampId === camp.id;
            return (
              <article
                key={camp.id}
                className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase text-white ${NETWORK_COLOR[camp.network]}`}
                      >
                        {NETWORK_LABEL[camp.network]}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          camp.status === 'ACTIVE'
                            ? 'bg-[#DCFCE7] text-[#15803D]'
                            : camp.status === 'DRAFT'
                              ? 'bg-[#EDE9FE] text-[#5B21B6]'
                              : 'bg-gray-200 text-gray-700'
                        }`}
                      >
                        {camp.status}
                      </span>
                      <span className="text-xs font-medium text-[#584E6E]">{camp.clientLabel}</span>
                    </div>
                    <h4 className="mt-1.5 text-base font-bold text-[#140B24]">{camp.name}</h4>
                    <p className="text-xs text-[#584E6E]">
                      Orçamento diário:{' '}
                      <strong className="font-mono text-[#140B24] tabular-nums">
                        {formatCurrencyBRL(camp.dailyBudgetCents)}/dia
                      </strong>{' '}
                      · Público: {camp.audienceSummary}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || camp.mode === 'demo' || overview.mode === 'demo'}
                      title={
                        camp.mode === 'demo' || overview.mode === 'demo'
                          ? 'Desabilitado em modo demonstração — conecte uma conta oficial.'
                          : undefined
                      }
                      onClick={() =>
                        setStatusConfirm({
                          campaign: camp,
                          targetStatus: camp.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE',
                        })
                      }
                      className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-45 ${
                        camp.status === 'ACTIVE'
                          ? 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                          : 'bg-[#15803D] text-white hover:bg-[#166534]'
                      }`}
                    >
                      {camp.status === 'ACTIVE' ? (
                        <>
                          <Pause className="h-3.5 w-3.5" /> Pausar
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" /> Ativar
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={busy || camp.mode === 'demo' || overview.mode === 'demo'}
                      title={
                        camp.mode === 'demo' || overview.mode === 'demo'
                          ? 'Desabilitado em modo demonstração — conecte uma conta oficial.'
                          : undefined
                      }
                      onClick={() =>
                        setBudgetConfirm({
                          campaign: camp,
                          valueReais: (camp.dailyBudgetCents / 100).toFixed(2),
                        })
                      }
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E4DFEE] bg-white px-3 text-xs font-semibold text-[#140B24] hover:bg-[#F4F2F8] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5 text-[#5B21B6]" />
                      Orçamento
                    </button>

                    <button
                      type="button"
                      onClick={() => setExpandedCampId(isExpanded ? null : camp.id)}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-[#E4DFEE] bg-white px-2.5 text-xs font-semibold text-[#584E6E]"
                    >
                      {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#E4DFEE] pt-3 font-mono text-xs tabular-nums sm:grid-cols-5">
                  <div>
                    <span className="text-[#584E6E]">Gasto: </span>
                    <strong>{formatCurrencyBRL(w.spendCents)}</strong>
                  </div>
                  <div>
                    <span className="text-[#584E6E]">Cliques: </span>
                    <strong>{w.clicks}</strong>
                  </div>
                  <div>
                    <span className="text-[#584E6E]">CTR: </span>
                    <strong>{w.ctrPct}%</strong>
                  </div>
                  <div>
                    <span className="text-[#584E6E]">Conv.: </span>
                    <strong className={w.conversions > 0 ? 'text-[#15803D]' : ''}>
                      {w.conversions}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[#584E6E]">CPA: </span>
                    <strong>{w.conversions > 0 ? formatCurrencyBRL(w.cpaCents) : '—'}</strong>
                  </div>
                </div>

                {isExpanded && camp.adSets.length > 0 && (
                  <div className="mt-3 space-y-2 border-t border-[#E4DFEE] pt-3">
                    {camp.adSets.map((set) => (
                      <div key={set.id} className="rounded-lg border border-[#E4DFEE] bg-white p-3 text-xs">
                        <p className="font-bold text-[#140B24]">
                          Conjunto: {set.name} ({set.status})
                        </p>
                        <p className="text-[#584E6E]">{set.audienceSummary}</p>
                        <div className="mt-2 space-y-1.5 pl-3 border-l-2 border-[#D8CEF0]">
                          {set.ads.map((ad) => (
                            <div key={ad.id}>
                              <p className="font-semibold text-[#140B24]">
                                Anúncio: {ad.name} · CTA: {ad.callToAction}
                              </p>
                              <p className="text-[#584E6E]">{ad.previewText}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </section>

      {/* Audit Log */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
        <h3 className="text-base font-bold text-[#140B24]">
          Auditoria de ações de anúncios ({overview.auditLogs.length})
        </h3>
        {overview.auditLogs.length === 0 ? (
          <p className="mt-2 text-sm text-[#584E6E]">Nenhuma alteração registrada ainda.</p>
        ) : (
          <div className="mt-3 divide-y divide-[#E4DFEE] text-xs">
            {overview.auditLogs.slice(0, 15).map((log) => (
              <div key={log.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5">
                <div>
                  <p className="font-semibold text-[#140B24]">
                    [{log.source.toUpperCase()}] {log.detail}
                  </p>
                  <p className="font-mono text-[11px] text-[#584E6E]">
                    {log.actorEmail}
                    {log.beforeValue ? ` · Antes: ${log.beforeValue}` : ''}
                    {log.afterValue ? ` · Depois: ${log.afterValue}` : ''}
                  </p>
                </div>
                <span className="font-mono text-[11px] text-[#584E6E] tabular-nums">
                  {formatDateTimePtBr(log.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Modal: Confirm Pause/Activate */}
      {statusConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-extrabold text-[#140B24]">
              {statusConfirm.targetStatus === 'PAUSED'
                ? 'Confirmar pausa da campanha?'
                : 'Confirmar ativação da campanha?'}
            </h3>
            <p className="mt-2 text-sm text-[#584E6E]">
              Campanha: <strong className="text-[#140B24]">{statusConfirm.campaign.name}</strong>
              <br />
              Antes: <strong>{statusConfirm.campaign.status}</strong> → Depois:{' '}
              <strong>{statusConfirm.targetStatus}</strong>
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setStatusConfirm(null)}
                className="min-h-[42px] rounded-xl border border-[#E4DFEE] px-4 text-sm font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmStatusChange()}
                className="min-h-[42px] rounded-xl bg-[#5B21B6] px-4 text-sm font-bold text-white hover:bg-[#4C1D95]"
              >
                Confirmar alteração
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirm Budget Adjustment */}
      {budgetConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-extrabold text-[#140B24]">Ajustar orçamento diário</h3>
            <p className="mt-1 text-sm text-[#584E6E]">
              {budgetConfirm.campaign.name} · Atual:{' '}
              <strong className="font-mono text-[#140B24]">
                {formatCurrencyBRL(budgetConfirm.campaign.dailyBudgetCents)}/dia
              </strong>
            </p>
            <label className="mt-4 block text-xs font-semibold text-[#140B24]">
              Novo orçamento diário (R$)
              <input
                type="number"
                step="0.50"
                min="5"
                value={budgetConfirm.valueReais}
                onChange={(e) =>
                  setBudgetConfirm({ ...budgetConfirm, valueReais: e.target.value })
                }
                className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2.5 font-mono text-base"
              />
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBudgetConfirm(null)}
                className="min-h-[42px] rounded-xl border border-[#E4DFEE] px-4 text-sm font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmBudgetChange()}
                className="min-h-[42px] rounded-xl bg-[#5B21B6] px-4 text-sm font-bold text-white hover:bg-[#4C1D95]"
              >
                Confirmar novo orçamento
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Create Draft Campaign from Published Post */}
      {boostOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-lg font-extrabold text-[#140B24]">
                  Criar rascunho de anúncio
                </h3>
                <p className="text-xs text-[#584E6E]">
                  Sempre salvo como <strong>DRAFT</strong>. Nunca publica nem gasta sem sua revisão final.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBoostOpen(false)}
                aria-label="Fechar"
                className="rounded-lg p-1.5 hover:bg-[#F4F2F8]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateDraftFromPost(e)} className="mt-4 space-y-3">
              <label className="block text-xs font-semibold text-[#140B24]">
                Post publicado
                <select
                  value={boostPostId}
                  onChange={(e) => setBoostPostId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 text-sm"
                >
                  {overview.publishedPostsForBoost.map((p) => (
                    <option key={p.postId} value={p.postId}>
                      {p.caption.slice(0, 65)} ({p.mediaType})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs font-semibold text-[#140B24]">
                Conta de anúncios
                <select
                  value={boostAccountId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setBoostAccountId(id);
                    const acc = overview.accounts.find((a) => a.id === id);
                    if (acc?.network === 'meta_ads') setBoostCta('Saiba mais');
                  }}
                  className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 text-sm"
                >
                  {overview.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({NETWORK_LABEL[a.network]})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs font-semibold text-[#140B24]">
                Nome da campanha rascunho
                <input
                  type="text"
                  required
                  value={boostName}
                  onChange={(e) => setBoostName(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 text-sm"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-semibold text-[#140B24]">
                  Orçamento/dia (R$)
                  <input
                    type="number"
                    min="5"
                    step="1"
                    value={boostDailyReais}
                    onChange={(e) => setBoostDailyReais(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 font-mono text-sm"
                  />
                </label>
                <label className="block text-xs font-semibold text-[#140B24]">
                  Duração (dias)
                  <input
                    type="number"
                    min="1"
                    max="90"
                    value={boostDays}
                    onChange={(e) => setBoostDays(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 font-mono text-sm"
                  />
                </label>
              </div>

              <label className="block text-xs font-semibold text-[#140B24]">
                Botão (CTA padrão: Saiba mais)
                <input
                  type="text"
                  value={boostCta}
                  onChange={(e) => setBoostCta(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 text-sm"
                />
              </label>

              <label className="block text-xs font-semibold text-[#140B24]">
                URL de destino
                <input
                  type="url"
                  value={boostUrl}
                  onChange={(e) => setBoostUrl(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 text-sm"
                />
              </label>

              <label className="block text-xs font-semibold text-[#140B24]">
                Público estimado
                <input
                  type="text"
                  value={boostAudience}
                  onChange={(e) => setBoostAudience(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 text-sm"
                />
              </label>

              {selectedBoostPost && (
                <div className="rounded-xl border border-[#D8CEF0] bg-[#F4F2F8] p-3 text-xs">
                  <p className="font-bold text-[#140B24]">Prévia do anúncio (rascunho)</p>
                  <p className="mt-1 text-[#584E6E]">{selectedBoostPost.caption}</p>
                  <p className="mt-2 font-mono font-bold text-[#5B21B6]">
                    Total estimado: {formatCurrencyBRL(Math.round(estimatedBoostTotal * 100))} ({boostDays} dias) · CTA: {boostCta || 'Saiba mais'}
                  </p>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setBoostOpen(false)}
                  className="min-h-[42px] rounded-xl border border-[#E4DFEE] px-4 text-sm font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[42px] rounded-xl bg-[#A3E635] px-4 text-sm font-bold text-[#140B24] hover:bg-[#84CC16]"
                >
                  Salvar rascunho (DRAFT)
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
