import React, { useState } from 'react';
import { Bot, Check, CreditCard, Download, Megaphone, QrCode, Trash2 } from 'lucide-react';
import type { DashboardSnapshot, PublicPayment } from '../../types';
import { apiRequest, formatCurrencyBRL, formatDateTimePtBr, getBearerToken } from '../../lib/api';

interface PlanTabProps {
  dashboard: DashboardSnapshot;
  onUpdate: (snap: DashboardSnapshot) => void;
  onAccountDeleted: () => void;
  onNavigateLegal?: (path: '/privacidade' | '/termos' | '/exclusao-de-dados' | '/mcp') => void;
  onOpenMcp?: () => void;
}

export const PlanTab: React.FC<PlanTabProps> = ({
  dashboard,
  onUpdate,
  onAccountDeleted,
  onNavigateLegal,
  onOpenMcp,
}) => {
  const [activePayment, setActivePayment] = useState<PublicPayment | null>(null);
  const [method, setMethod] = useState<'PIX' | 'CREDIT_CARD'>('PIX');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const handleCheckout = async (planId: string) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{ payment: PublicPayment; dashboard: DashboardSnapshot }>(
        '/api/payments/checkout',
        { method: 'POST', body: JSON.stringify({ planId, method }) },
      );
      setActivePayment(res.payment);
      onUpdate(res.dashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar cobrança Asaas.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubscribeAdsAddon = async () => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{ payment: PublicPayment; dashboard: DashboardSnapshot }>(
        '/api/ads/subscribe',
        { method: 'POST', body: JSON.stringify({ method }) },
      );
      setActivePayment(res.payment);
      onUpdate(res.dashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar cobrança do Pacote Anúncios.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSandbox = async (paymentId: string) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{ payment: PublicPayment; dashboard: DashboardSnapshot }>(
        `/api/payments/${paymentId}/confirm-sandbox`,
        { method: 'POST' },
      );
      setActivePayment(res.payment);
      onUpdate(res.dashboard);
      setNotice('Pagamento sandbox Asaas confirmado! Seu novo plano e limites já estão liberados.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao confirmar pagamento.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportLgpd = async () => {
    setError('');
    try {
      const token = await getBearerToken();
      const res = await fetch('/api/lgpd/export', {
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error('Falha ao exportar dados.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `avatix-post-lgpd-${dashboard.user.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Arquivo JSON LGPD exportado com sucesso (sem senhas nem tokens).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao exportar.');
    }
  };

  const handleCancelSubscription = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>('/api/subscription/cancel', {
        method: 'POST',
      });
      onUpdate(res.dashboard);
      setNotice('Renovação cancelada. Seu plano pago continua liberado até o fim do ciclo já pago.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cancelar renovação.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    setBusy(true);
    setError('');
    try {
      await apiRequest('/api/lgpd/account', { method: 'DELETE' });
      onAccountDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir conta.');
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-[#5B21B6]">Plano atual</p>
            <h2 className="mt-1 text-2xl font-extrabold text-[#140B24]">{dashboard.plan.name}</h2>
            <p className="mt-1 text-sm text-[#584E6E]">
              Status:{' '}
              <strong className="text-[#140B24]">
                {dashboard.user.role === 'admin'
                  ? 'Acesso vitalício liberado (Admin Avatix)'
                  : dashboard.user.subscriptionStatus === 'active'
                    ? dashboard.user.cancelAtPeriodEnd
                      ? `Cancelamento agendado (acesso até ${dashboard.user.accessUntil ? formatDateTimePtBr(dashboard.user.accessUntil) : 'fim do ciclo'})`
                      : 'Assinatura ativa'
                    : 'Demo gratuita sem cartão'}
              </strong>
            </p>
            {dashboard.user.role !== 'admin' &&
              dashboard.user.subscriptionStatus === 'active' &&
              !dashboard.user.cancelAtPeriodEnd && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCancelSubscription()}
                className="mt-2 text-xs font-semibold text-red-700 underline hover:text-red-800"
              >
                Cancelar renovação (mantém acesso até fim do ciclo)
              </button>
            )}
          </div>
          <p className="font-mono text-2xl font-bold text-[#140B24] tabular-nums">
            {dashboard.user.role === 'admin'
              ? 'Vitalício'
              : dashboard.plan.priceMonthlyCents === 0
                ? 'R$ 0/mês'
                : `${formatCurrencyBRL(dashboard.plan.priceMonthlyCents)}/mês`}
          </p>
        </div>

        <div className="mt-5 grid grid-cols-3 gap-4 border-t border-[#E4DFEE] pt-4 text-sm">
          <div>
            <p className="text-xs text-[#584E6E]">Contas sociais</p>
            <p className="mt-0.5 font-mono font-bold text-[#140B24] tabular-nums">
              {dashboard.accounts.filter((a) => a.provider !== 'google_drive' && a.status !== 'revoked').length} /{' '}
              {dashboard.plan.maxAccounts >= 999 ? 'Ilimitado' : dashboard.plan.maxAccounts}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#584E6E]">Posts neste mês ({dashboard.usage.currentMonthLabel})</p>
            <p className="mt-0.5 font-mono font-bold text-[#140B24] tabular-nums">
              {dashboard.usage.currentMonthCount} /{' '}
              {dashboard.plan.maxPostsPerMonth >= 99999 ? 'Ilimitado' : dashboard.plan.maxPostsPerMonth}
            </p>
            {dashboard.usage.nextMonthsCount > 0 && (
              <p className="text-[11px] text-[#584E6E]">+{dashboard.usage.nextMonthsCount} mês(es) futuro(s)</p>
            )}
          </div>
          <div>
            <p className="text-xs text-[#584E6E]">Armazenamento</p>
            <p className="mt-0.5 font-mono font-bold text-[#140B24] tabular-nums">
              {dashboard.plan.maxStorageMb >= 1000
                ? `${dashboard.plan.maxStorageMb / 1000} GB`
                : `${dashboard.plan.maxStorageMb} MB`}
            </p>
          </div>
        </div>
      </section>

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

      {/* Upgrade Plans via Asaas */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xl font-bold text-[#140B24]">Planos pagos via Asaas</h3>
            <p className="text-sm text-[#584E6E]">
              Ambiente atual: <strong className="uppercase">{dashboard.asaasEnv}</strong> ·{' '}
              {dashboard.asaasConfigured
                ? 'Integração Asaas ativa no servidor. Seus dados da demo são preservados ao fazer upgrade.'
                : 'Simulador sandbox local ativo (libera o plano ao confirmar e preserva todos os dados da demo).'}
            </p>
          </div>

          <div className="flex items-center gap-1 rounded-xl bg-[#F4F2F8] p-1">
            <button
              type="button"
              onClick={() => setMethod('PIX')}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold ${
                method === 'PIX' ? 'bg-white text-[#140B24] shadow-sm' : 'text-[#584E6E]'
              }`}
            >
              <QrCode className="h-3.5 w-3.5" /> Pix
            </button>
            <button
              type="button"
              onClick={() => setMethod('CREDIT_CARD')}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold ${
                method === 'CREDIT_CARD' ? 'bg-white text-[#140B24] shadow-sm' : 'text-[#584E6E]'
              }`}
            >
              <CreditCard className="h-3.5 w-3.5" /> Cartão
            </button>
          </div>
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          {dashboard.plans
            .filter((p) => !p.isDemo)
            .map((plan) => {
              const isCurrent = dashboard.user.planId === plan.id && dashboard.user.subscriptionStatus === 'active';
              return (
                <article
                  key={plan.id}
                  className="flex flex-col rounded-2xl border border-[#E4DFEE] bg-white p-6"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <h4 className="text-lg font-bold text-[#140B24]">{plan.name}</h4>
                    <span className="font-mono text-xl font-extrabold text-[#140B24] tabular-nums">
                      {formatCurrencyBRL(plan.priceMonthlyCents)}/mês
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-[#584E6E]">{plan.subtitle}</p>
                  <ul className="mt-4 flex-1 space-y-2 text-sm text-[#1B1429]">
                    {plan.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#5B21B6]" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    disabled={busy || isCurrent}
                    onClick={() => void handleCheckout(plan.id)}
                    className="mt-5 min-h-[46px] w-full rounded-xl bg-[#A3E635] px-4 py-2.5 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
                  >
                    {isCurrent
                      ? 'Plano ativo agora'
                      : `Assinar ${plan.name} (${method === 'PIX' ? 'Pix' : 'Cartão'})`}
                  </button>
                </article>
              );
            })}
        </div>

        {/* Pacote Anúncios (Add-on Asaas dinâmico) */}
        {dashboard.adsAddonConfig && dashboard.adsAddonConfig.enabled && (
          <article className="rounded-2xl border-2 border-[#D8CEF0] bg-white p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-xl">
                <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#5B21B6]">
                  <Megaphone className="h-4 w-4" /> Pacote opcional · Asaas
                </p>
                <h4 className="mt-1 text-xl font-extrabold text-[#140B24]">
                  {dashboard.adsAddonConfig.name}
                </h4>
                <p className="mt-1 text-sm text-[#584E6E]">{dashboard.adsAddonConfig.subtitle}</p>
                <ul className="mt-3 space-y-1.5 text-xs text-[#1B1429]">
                  <li className="flex items-center gap-2">
                    <Check className="h-3.5 w-3.5 text-[#5B21B6]" />
                    <span>
                      Até <strong>{dashboard.adsAddonConfig.includedAdAccounts} contas de anúncio</strong>{' '}
                      inclusas (extra: {formatCurrencyBRL(dashboard.adsAddonConfig.extraAdAccountCents)}/mês)
                    </span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-3.5 w-3.5 text-[#5B21B6]" />
                    <span>Google Ads, Meta Ads e YouTube Ads isolados por cliente</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-3.5 w-3.5 text-[#5B21B6]" />
                    <span>Zero comissão sobre verba; recargas diretas na plataforma oficial</span>
                  </li>
                </ul>
              </div>
              <div className="text-right">
                <p className="font-mono text-2xl font-extrabold text-[#140B24] tabular-nums">
                  {dashboard.adsAddonConfig.billingActive
                    ? `${formatCurrencyBRL(dashboard.adsAddonConfig.priceMonthlyCents)}/mês`
                    : 'Em ativação'}
                </p>
                {dashboard.adsAccess?.hasFullAccess ? (
                  <p className="mt-2 inline-flex items-center gap-1 rounded-lg bg-[#F0FDF4] px-3 py-1.5 text-xs font-bold text-[#15803D]">
                    {dashboard.adsAccess.isAdminGranted ? 'Liberado (Admin)' : 'Pacote ativo'}
                  </p>
                ) : (
                  <button
                    type="button"
                    disabled={busy || !dashboard.adsAddonConfig.billingActive}
                    onClick={() => void handleSubscribeAdsAddon()}
                    className="mt-3 min-h-[44px] rounded-xl bg-[#5B21B6] px-5 text-xs font-bold text-white hover:bg-[#4C1D95] disabled:opacity-60"
                  >
                    {dashboard.adsAddonConfig.billingActive
                      ? `Assinar Anúncios (${method === 'PIX' ? 'Pix' : 'Cartão'})`
                      : 'Aguardando preço final no Admin'}
                  </button>
                )}
              </div>
            </div>
          </article>
        )}

        {/* Active Sandbox Checkout Drawer */}
        {activePayment && (
          <div className="rounded-2xl border-2 border-[#5B21B6] bg-white p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="text-lg font-bold text-[#140B24]">
                Cobrança Asaas ({activePayment.environment}) · {activePayment.method}
              </h4>
              <span className="font-mono text-sm font-semibold text-[#5B21B6]">
                {activePayment.status === 'CONFIRMED' ? 'Confirmado' : 'Aguardando pagamento'}
              </span>
            </div>
            <p className="mt-1 font-mono text-xs text-[#584E6E]">
              ID: {activePayment.asaasPaymentId} · Valor: {formatCurrencyBRL(activePayment.amountCents)}
            </p>
            {activePayment.pixCopyPaste && (
              <div className="mt-4">
                <p className="text-xs font-semibold text-[#584E6E]">Pix Copia e Cola (sandbox):</p>
                <p className="mt-1 break-all rounded-xl bg-[#F4F2F8] p-3 font-mono text-xs text-[#140B24]">
                  {activePayment.pixCopyPaste}
                </p>
              </div>
            )}
            {activePayment.status === 'PENDING' && activePayment.environment === 'sandbox' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmSandbox(activePayment.id)}
                className="mt-4 min-h-[46px] rounded-xl bg-[#5B21B6] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#4C1D95]"
              >
                Confirmar pagamento sandbox agora
              </button>
            )}
          </div>
        )}
      </section>

      {/* Payment History */}
      {dashboard.payments.length > 0 && (
        <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
          <h3 className="text-base font-bold text-[#140B24]">Histórico de cobranças</h3>
          <div className="mt-3 divide-y divide-[#E4DFEE] text-sm">
            {dashboard.payments.map((pay) => (
              <div key={pay.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-semibold text-[#140B24]">
                    Plano {pay.planId.toUpperCase()} · {pay.method}
                  </p>
                  <p className="font-mono text-xs text-[#584E6E]">
                    {formatDateTimePtBr(pay.createdAt)} · {pay.environment}
                  </p>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <p className="font-bold text-[#140B24]">{formatCurrencyBRL(pay.amountCents)}</p>
                  <p className={`text-xs ${pay.status === 'CONFIRMED' ? 'text-[#15803D]' : 'text-[#584E6E]'}`}>
                    {pay.status === 'CONFIRMED' ? 'Pago' : pay.status}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* LGPD Data Rights */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-6">
        <h3 className="text-lg font-bold text-[#140B24]">Seus dados e privacidade (LGPD)</h3>
        <p className="mt-1 text-sm text-[#584E6E]">
          Exporte uma cópia completa dos seus dados ou exclua sua conta junto com todas as mídias e tokens vinculados.
          Consulte também o guia público em{' '}
          <button
            type="button"
            onClick={() => onNavigateLegal?.('/exclusao-de-dados')}
            className="font-semibold text-[#5B21B6] underline"
          >
            /exclusao-de-dados
          </button>
          .
        </p>

        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => void handleExportLgpd()}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#E4DFEE] bg-[#F4F2F8] px-4 py-2 text-sm font-semibold text-[#140B24] hover:bg-[#E4DFEE]"
          >
            <Download className="h-4 w-4 text-[#5B21B6]" />
            Exportar meus dados (JSON)
          </button>

          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-red-200 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
            >
              <Trash2 className="h-4 w-4" />
              Excluir conta e dados
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDeleteAccount()}
                className="min-h-[44px] rounded-xl bg-red-600 px-4 py-2 text-sm font-bold text-white hover:bg-red-700"
              >
                Confirmar exclusão definitiva
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="min-h-[44px] rounded-xl border border-[#E4DFEE] px-3 py-2 text-sm font-semibold"
              >
                Cancelar
              </button>
            </div>
          )}
        </div>
      </section>
      {/* AI Assistants (MCP) Shortcut */}
      {onOpenMcp && (
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#D8CEF0] bg-white p-6">
          <div>
            <h3 className="flex items-center gap-2 text-lg font-bold text-[#140B24]">
              <Bot className="h-5 w-5 text-[#5B21B6]" />
              Configurações &rarr; Assistentes de IA (MCP)
            </h3>
            <p className="mt-1 text-sm text-[#584E6E]">
              Gere e revogue chaves MCP para conectar Muse e outros assistentes dentro dos limites do seu plano.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenMcp}
            className="min-h-[44px] rounded-xl bg-[#5B21B6] px-4 py-2 text-sm font-bold text-white hover:bg-[#4C1D95]"
          >
            Gerenciar chaves MCP
          </button>
        </section>
      )}
    </div>
  );
};
