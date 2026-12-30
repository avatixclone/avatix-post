import React, { useState } from 'react';
import { AlertTriangle, Check, Info, Layers, RefreshCw, ShieldCheck, Unlink } from 'lucide-react';
import {
  PROVIDER_META,
  type DashboardSnapshot,
  type MetaAuthorizedPageInfo,
  type SocialProvider,
} from '../../types';
import { apiRequest, formatShortDatePtBr } from '../../lib/api';
import { AccountBadge } from '../AccountBadge';

interface AccountsTabProps {
  dashboard: DashboardSnapshot;
  onUpdate: (snap: DashboardSnapshot) => void;
}

const PROVIDERS: SocialProvider[] = [
  'instagram',
  'facebook',
  'threads',
  'tiktok',
  'youtube',
  'linkedin',
  'google_drive',
];

export const AccountsTab: React.FC<AccountsTabProps> = ({ dashboard, onUpdate }) => {
  const [selectedProvider, setSelectedProvider] = useState<SocialProvider | null>(null);
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Meta Page Picker State (Facebook Pages & linked Instagram Professional accounts)
  const [pagePickerAccountId, setPagePickerAccountId] = useState<string | null>(null);
  const [pagePickerProvider, setPagePickerProvider] = useState<'facebook' | 'instagram' | null>(null);
  const [pagePickerPages, setPagePickerPages] = useState<MetaAuthorizedPageInfo[]>([]);
  const [pagePickerSelectedIds, setPagePickerSelectedIds] = useState<string[]>([]);
  const [pagePickerLoading, setPagePickerLoading] = useState(false);
  const [pagePickerSaving, setPagePickerSaving] = useState(false);
  const [pagePickerError, setPagePickerError] = useState('');

  const socialCount = dashboard.accounts.filter(
    (a) => a.provider !== 'google_drive' && a.status !== 'revoked',
  ).length;
  const maxAccounts = dashboard.plan.maxAccounts;
  const isUnlimitedPlan = maxAccounts >= 999;
  const isOverPlanLimit = !isUnlimitedPlan && socialCount > maxAccounts;

  const openMetaPagePicker = async (accountId: string, provider: 'facebook' | 'instagram') => {
    setPagePickerAccountId(accountId);
    setPagePickerProvider(provider);
    setPagePickerPages([]);
    setPagePickerSelectedIds([]);
    setPagePickerError('');
    setPagePickerLoading(true);
    try {
      const res = await apiRequest<{
        provider: 'facebook' | 'instagram';
        currentPageId?: string;
        currentExternalId?: string;
        error?: string;
        pages: MetaAuthorizedPageInfo[];
      }>(`/api/accounts/${accountId}/meta-pages`);
      setPagePickerPages(res.pages);
      if (res.error) {
        setPagePickerError(res.error);
      } else if (res.pages.length === 0) {
        setPagePickerError(
          'Nenhuma Página do Facebook foi retornada por esta autorização Meta. Use "Reconectar escolhendo Página" para selecionar sua Página.',
        );
      } else {
        const eligible =
          provider === 'instagram'
            ? res.pages.filter((p) => Boolean(p.instagramBusiness?.id))
            : res.pages;
        const preselected =
          res.currentPageId && eligible.some((p) => p.pageId === res.currentPageId)
            ? [res.currentPageId]
            : eligible[0]
              ? [eligible[0].pageId]
              : [];
        setPagePickerSelectedIds(preselected);
        if (provider === 'instagram' && eligible.length === 0) {
          setPagePickerError(
            'Suas Páginas apareceram, mas nenhuma possui conta Instagram Profissional conectada no Meta Central de Contas.',
          );
        }
      }
    } catch (err) {
      setPagePickerError(err instanceof Error ? err.message : 'Erro ao listar Páginas da Meta.');
    } finally {
      setPagePickerLoading(false);
    }
  };

  const togglePickerPage = (pageId: string) => {
    setPagePickerSelectedIds((prev) =>
      prev.includes(pageId) ? prev.filter((id) => id !== pageId) : [...prev, pageId],
    );
  };

  const handleSaveMetaPages = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pagePickerAccountId || pagePickerSelectedIds.length === 0) return;
    setPagePickerError('');
    setPagePickerSaving(true);
    try {
      const res = await apiRequest<{
        updated: number;
        added: number;
        dashboard: DashboardSnapshot;
      }>(`/api/accounts/${pagePickerAccountId}/select-pages`, {
        method: 'POST',
        body: JSON.stringify({ pageIds: pagePickerSelectedIds }),
      });
      onUpdate(res.dashboard);
      const extraMsg =
        res.added > 0 ? ` e ${res.added} nova(s) Página(s) vinculada(s) em separado` : '';
      setNotice(`Página oficial atualizada${extraMsg} com sucesso.`);
      setPagePickerAccountId(null);
      setPagePickerProvider(null);
    } catch (err) {
      setPagePickerError(err instanceof Error ? err.message : 'Não foi possível salvar a Página.');
    } finally {
      setPagePickerSaving(false);
    }
  };

  const startConnectFlow = async (
    provider: SocialProvider,
    options?: { rerequest?: boolean },
  ) => {
    setError('');
    setNotice('');
    try {
      const query = options?.rerequest ? '?rerequest=1' : '';
      const oauthRes = await apiRequest<{
        mode: 'oauth' | 'demo';
        configured: boolean;
        url?: string;
        redirectUri: string;
        reason?: string;
      }>(`/api/oauth/${provider}/url${query}`);

      if (oauthRes.configured && oauthRes.url) {
        const popup = window.open(oauthRes.url, 'avatix_oauth', 'width=600,height=700');
        if (!popup) {
          setError('O navegador bloqueou a janela de autorização. Libere pop-ups e tente novamente.');
          return;
        }
        const onMessage = async (event: MessageEvent) => {
          if (event.origin !== window.location.origin || event.source !== popup) return;
          if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
            window.removeEventListener('message', onMessage);
            window.clearInterval(timer);
            try {
              const snap = await apiRequest<DashboardSnapshot>('/api/dashboard');
              onUpdate(snap);
              setNotice(
                String(
                  event.data?.message ||
                    `Conta ${PROVIDER_META[provider].name} conectada via OAuth oficial.`,
                ),
              );
              const metaPagesCount = Number(event.data?.metaPagesCount || 0);
              const connectedId = event.data?.accountId ? String(event.data.accountId) : '';
              if (
                connectedId &&
                (provider === 'facebook' || provider === 'instagram') &&
                metaPagesCount > 1
              ) {
                void openMetaPagePicker(connectedId, provider);
              }
            } catch (err) {
              setError(
                err instanceof Error ? err.message : 'Conta autorizada, mas falhou ao atualizar painel.',
              );
            }
          } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
            window.removeEventListener('message', onMessage);
            window.clearInterval(timer);
            setError(String(event.data?.message || 'Falha na autorização OAuth.'));
          }
        };
        window.addEventListener('message', onMessage);
        const timer = window.setInterval(() => {
          if (popup.closed) {
            window.clearInterval(timer);
            window.removeEventListener('message', onMessage);
          }
        }, 700);
        return;
      }

      setSelectedProvider(provider);
      setHandle('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao iniciar OAuth.');
    }
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProvider) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>('/api/accounts/connect', {
        method: 'POST',
        body: JSON.stringify({ provider: selectedProvider, handle: handle.trim() || '@minhamarca' }),
      });
      onUpdate(res.dashboard);
      setNotice(
        `Conta ${PROVIDER_META[selectedProvider].name} vinculada em MODO DEMONSTRAÇÃO (não publica na rede real até aprovação externa).`,
      );
      setSelectedProvider(null);
      setHandle('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao vincular conta.');
    } finally {
      setBusy(false);
    }
  };

  const handleRefresh = async (id: string) => {
    setError('');
    setNotice('');
    setRefreshingId(id);
    try {
      const res = await apiRequest<{
        account: DashboardSnapshot['accounts'][number];
        refreshedProfile?: boolean;
        dashboard: DashboardSnapshot;
      }>(`/api/accounts/${id}/refresh`, {
        method: 'POST',
      });
      onUpdate(res.dashboard);
      if (res.account.profileFetchError) {
        setNotice(
          `Conta ${res.account.displayName} verificada: ${res.account.profileFetchError}`,
        );
      } else if (res.account.mode === 'oauth') {
        setNotice(
          `Dados oficiais atualizados: ${res.account.displayName} (${res.account.handle}).`,
        );
      } else {
        setNotice('Validade de demonstração renovada por mais 60 dias.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar conta.');
    } finally {
      setRefreshingId(null);
    }
  };

  const handleRefreshAll = async () => {
    setError('');
    setNotice('');
    setRefreshingAll(true);
    try {
      const res = await apiRequest<{ updatedProfiles: number; dashboard: DashboardSnapshot }>(
        '/api/accounts/refresh-all',
        { method: 'POST' },
      );
      onUpdate(res.dashboard);
      setNotice(
        `${res.updatedProfiles} perfil(is) sincronizado(s) com as APIs oficiais sem precisar desvincular.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar contas.');
    } finally {
      setRefreshingAll(false);
    }
  };

  const handleSimulateExpiry = async (id: string) => {
    setError('');
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(
        `/api/accounts/${id}/simulate-expiry`,
        { method: 'POST', body: JSON.stringify({ expired: false }) },
      );
      onUpdate(res.dashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao simular expiração.');
    }
  };

  const handleDisconnect = async (id: string) => {
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/accounts/${id}`, {
        method: 'DELETE',
      });
      onUpdate(res.dashboard);
      setNotice('Conta desvinculada e token criptografado removido do servidor.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao desvincular.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-[#D8CEF0] bg-[#F4F2F8] p-5">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#5B21B6]" />
          <div>
            <h2 className="text-base font-bold text-[#140B24]">
              Acesso oficial via OAuth · Nunca pedimos sua senha
            </h2>
            <p className="mt-1 text-sm text-[#584E6E]">
              Cada conta exibe o nome oficial do perfil, Página ou canal retornado pela API da rede,
              mantendo tokens criptografados exclusivamente no servidor/Firestore.
            </p>
            <p className="mt-2 font-mono text-xs text-[#5B21B6] tabular-nums">
              Contas sociais vinculadas: {socialCount} /{' '}
              {isUnlimitedPlan ? 'Ilimitado' : maxAccounts} ({dashboard.plan.name})
              {!isUnlimitedPlan &&
                ` · Regra do plano: máximo ${maxAccounts} conta(s) ativa(s), Google Drive não consome vaga`}
            </p>
            {isOverPlanLimit && (
              <p className="mt-1.5 flex items-center gap-1.5 text-xs font-semibold text-amber-800">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Você possui {socialCount} contas para o limite atual de {maxAccounts}. Novas contas ficam
                bloqueadas até desvincular excedentes ou fazer upgrade de plano.
              </p>
            )}
            <p className="mt-1 font-mono text-[11px] text-[#584E6E]">
              Callback OAuth geral: {dashboard.oauthCallbackUrl}
            </p>
            <p className="mt-0.5 font-mono text-[11px] text-[#584E6E]">
              Callback TikTok: {dashboard.tiktokCallbackUrl}
            </p>
          </div>
        </div>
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

      {/* Linked Accounts List */}
      {dashboard.accounts.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-bold text-[#140B24]">Suas contas vinculadas</h3>
            <button
              type="button"
              disabled={refreshingAll}
              onClick={() => void handleRefreshAll()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#D8CEF0] bg-white px-3.5 text-xs font-semibold text-[#5B21B6] hover:bg-[#F4F2F8] disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? 'animate-spin' : ''}`} />
              {refreshingAll ? 'Sincronizando perfis...' : 'Atualizar nomes e fotos'}
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {dashboard.accounts.map((acc) => {
              const isWarn = acc.status === 'expiring_soon' || acc.status === 'expired';
              const isRefreshing = refreshingId === acc.id;
              const isMetaPageProvider = acc.provider === 'facebook' || acc.provider === 'instagram';
              const needsMetaPageReconnect =
                acc.mode === 'oauth' &&
                ((acc.provider === 'facebook' && (!acc.pageId || acc.accountType === 'personal')) ||
                  (acc.provider === 'instagram' && (!acc.externalId || Boolean(acc.profileFetchError))));
              const isDriveDisabled =
                acc.provider === 'google_drive' &&
                Boolean(
                  acc.handle === 'Drive não ativado' ||
                    acc.profileFetchError?.includes('Drive não ativado') ||
                    acc.profileFetchError?.includes('Google Drive API'),
                );

              return (
                <article
                  key={acc.id}
                  className="rounded-2xl border border-[#E4DFEE] bg-white p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <AccountBadge
                        provider={acc.provider}
                        displayName={acc.displayName}
                        handle={acc.handle}
                        avatarUrl={acc.avatarUrl}
                        accountType={acc.accountType}
                        mode={acc.mode}
                      />
                    </div>
                    <span
                      className={`shrink-0 text-xs font-semibold ${
                        isDriveDisabled
                          ? 'text-[#584E6E]'
                          : isWarn || needsMetaPageReconnect
                            ? 'text-amber-700'
                            : 'text-[#15803D]'
                      }`}
                    >
                      {isDriveDisabled
                        ? 'Drive não ativado'
                        : acc.status === 'expired'
                          ? 'Token expirado'
                          : acc.status === 'expiring_soon'
                            ? 'Expira em breve'
                            : acc.mode === 'demo'
                              ? 'Ativa (demo)'
                              : 'Ativa (OAuth)'}
                    </span>
                  </div>

                  {acc.externalId && (
                    <p className="mt-2 font-mono text-[11px] text-[#584E6E]">
                      ID oficial: {acc.externalId}
                      {acc.pageId && acc.pageId !== acc.externalId ? ` · Página: ${acc.pageId}` : ''}
                    </p>
                  )}

                  {acc.profileFetchError && (
                    <div
                      className={`mt-2 flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${
                        isDriveDisabled
                          ? 'bg-[#F4F2F8] text-[#584E6E]'
                          : 'bg-amber-50 text-amber-800'
                      }`}
                    >
                      {isDriveDisabled ? (
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5B21B6]" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{acc.profileFetchError}</span>
                    </div>
                  )}

                  {isWarn && (
                    <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      Renove a autorização para não pausar os próximos posts.
                    </p>
                  )}

                  <p className="mt-3 font-mono text-xs text-[#584E6E] tabular-nums">
                    Expira em {formatShortDatePtBr(acc.tokenExpiresAt)} · Cota restante hoje:{' '}
                    {acc.rateLimitRemaining}
                  </p>

                  <div className="mt-4 flex flex-wrap gap-2 border-t border-[#E4DFEE] pt-3">
                    {acc.mode === 'oauth' && isMetaPageProvider && (
                      <button
                        type="button"
                        onClick={() => void openMetaPagePicker(acc.id, acc.provider as 'facebook' | 'instagram')}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#5B21B6] px-3 text-xs font-semibold text-white hover:bg-[#4C1D95]"
                      >
                        <Layers className="h-3.5 w-3.5" />
                        Escolher Página(s)
                      </button>
                    )}

                    {needsMetaPageReconnect && (
                      <button
                        type="button"
                        onClick={() => void startConnectFlow(acc.provider, { rerequest: true })}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#A3E635] px-3 text-xs font-bold text-[#140B24] hover:bg-[#84CC16]"
                      >
                        Reconectar escolhendo Página
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isRefreshing}
                      onClick={() => void handleRefresh(acc.id)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#F4F2F8] px-3 text-xs font-semibold text-[#140B24] hover:bg-[#E4DFEE] disabled:opacity-60"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                      {isRefreshing ? 'Atualizando...' : 'Atualizar conta'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSimulateExpiry(acc.id)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E4DFEE] px-3 text-xs font-semibold text-[#584E6E] hover:bg-[#F4F2F8]"
                    >
                      Testar aviso de expiração
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDisconnect(acc.id)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-red-200 px-3 text-xs font-semibold text-red-700 hover:bg-red-50"
                    >
                      <Unlink className="h-3.5 w-3.5" />
                      Desvincular
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Available Networks Grid */}
      <section className="space-y-3">
        <h3 className="text-lg font-bold text-[#140B24]">Vincular nova conta</h3>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PROVIDERS.map((key) => {
            const meta = PROVIDER_META[key];
            const info = dashboard.oauthStatus[key];
            return (
              <div
                key={key}
                className="flex flex-col justify-between rounded-2xl border border-[#E4DFEE] bg-white p-5"
              >
                <div>
                  <h4 className="text-base font-bold text-[#140B24]">{meta.name}</h4>
                  <p className="mt-1 text-xs leading-relaxed text-[#584E6E]">{meta.approvalNote}</p>
                  <p className="mt-2 font-mono text-xs text-[#5B21B6]">
                    {info.configured ? 'OAuth oficial configurado' : 'Modo demonstração ativo'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void startConnectFlow(key)}
                  className="mt-4 min-h-[44px] w-full rounded-xl bg-[#5B21B6] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4C1D95]"
                >
                  Vincular {meta.shortName}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Meta Authorized Pages Picker Modal */}
      {pagePickerAccountId && pagePickerProvider && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#140B24]/70 p-4">
          <form
            onSubmit={(e) => void handleSaveMetaPages(e)}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6"
          >
            <h3 className="text-xl font-bold text-[#140B24]">
              {pagePickerProvider === 'facebook'
                ? 'Escolher Página(s) do Facebook'
                : 'Escolher Instagram Profissional pela Página'}
            </h3>
            <p className="mt-1.5 text-sm text-[#584E6E]">
              {pagePickerProvider === 'facebook'
                ? 'Marque uma ou mais Páginas administradas. Cada Página selecionada será salva como conta independente com seu próprio Page Access Token.'
                : 'A Meta vincula contas Instagram Profissionais através de uma Página do Facebook. Marque a(s) conta(s) abaixo.'}
            </p>

            {pagePickerLoading ? (
              <p className="mt-5 text-sm text-[#584E6E]">Consultando Páginas autorizadas em /me/accounts...</p>
            ) : (
              <div className="mt-4 space-y-2.5">
                {pagePickerError && (
                  <div className="rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                    <p>{pagePickerError}</p>
                    <button
                      type="button"
                      onClick={() => {
                        const targetProvider = pagePickerProvider;
                        setPagePickerAccountId(null);
                        setPagePickerProvider(null);
                        void startConnectFlow(targetProvider, { rerequest: true });
                      }}
                      className="mt-2 inline-flex min-h-[34px] items-center rounded-lg bg-[#A3E635] px-3 font-bold text-[#140B24] hover:bg-[#84CC16]"
                    >
                      Reconectar escolhendo Página
                    </button>
                  </div>
                )}

                {pagePickerPages.map((pg) => {
                  const ig = pg.instagramBusiness;
                  const disabledForIg = pagePickerProvider === 'instagram' && !ig?.id;
                  const checked = pagePickerSelectedIds.includes(pg.pageId);
                  return (
                    <label
                      key={pg.pageId}
                      className={`flex items-center gap-3 rounded-xl border p-3 transition-colors ${
                        disabledForIg
                          ? 'cursor-not-allowed border-[#E4DFEE] bg-[#FAFAFA] opacity-60'
                          : checked
                            ? 'cursor-pointer border-[#5B21B6] bg-[#F4F2F8]'
                            : 'cursor-pointer border-[#E4DFEE] bg-white hover:bg-[#FAFAFA]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={disabledForIg}
                        checked={checked}
                        onChange={() => togglePickerPage(pg.pageId)}
                        className="sr-only"
                      />
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                          checked
                            ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                            : 'border-[#C9BEE0] bg-white'
                        }`}
                      >
                        {checked && <Check className="h-3.5 w-3.5" />}
                      </span>
                      {(pagePickerProvider === 'instagram' ? ig?.avatarUrl || pg.avatarUrl : pg.avatarUrl) && (
                        <img
                          src={
                            pagePickerProvider === 'instagram'
                              ? ig?.avatarUrl || pg.avatarUrl
                              : pg.avatarUrl
                          }
                          alt={pg.pageName}
                          referrerPolicy="no-referrer"
                          className="h-10 w-10 shrink-0 rounded-full border border-[#E4DFEE] object-cover"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        {pagePickerProvider === 'facebook' ? (
                          <>
                            <p className="truncate text-sm font-bold text-[#140B24]">{pg.pageName}</p>
                            <p className="truncate font-mono text-xs text-[#584E6E]">
                              {pg.username ? `@${pg.username} · ` : ''}
                              Página ID: {pg.pageId}
                            </p>
                          </>
                        ) : (
                          <>
                            <p className="truncate text-sm font-bold text-[#140B24]">
                              {ig?.name || ig?.username || pg.pageName}
                            </p>
                            <p className="truncate font-mono text-xs text-[#584E6E]">
                              {ig?.id
                                ? `${ig.username ? `@${ig.username} · ` : ''}IG ID: ${ig.id} (via ${pg.pageName})`
                                : `Página "${pg.pageName}" sem Instagram Profissional ligado`}
                            </p>
                          </>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            <div className="mt-6 flex flex-wrap justify-between gap-2 border-t border-[#E4DFEE] pt-4">
              <button
                type="button"
                onClick={() => {
                  const targetProvider = pagePickerProvider;
                  setPagePickerAccountId(null);
                  setPagePickerProvider(null);
                  void startConnectFlow(targetProvider, { rerequest: true });
                }}
                className="min-h-[42px] rounded-xl border border-[#D8CEF0] bg-[#F4F2F8] px-3.5 py-2 text-xs font-semibold text-[#5B21B6] hover:bg-[#E4DFEE]"
              >
                Autorizar outras Páginas na Meta
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPagePickerAccountId(null);
                    setPagePickerProvider(null);
                  }}
                  className="min-h-[42px] rounded-xl border border-[#E4DFEE] px-4 py-2 text-sm font-semibold text-[#140B24]"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={pagePickerSaving || pagePickerSelectedIds.length === 0}
                  className="min-h-[42px] rounded-xl bg-[#A3E635] px-5 py-2 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-50"
                >
                  {pagePickerSaving ? 'Salvando...' : 'Usar Página(s) selecionada(s)'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Connect Demo Modal (when provider OAuth keys aren't configured) */}
      {selectedProvider && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#140B24]/70 p-4">
          <form
            onSubmit={(e) => void handleConnect(e)}
            className="w-full max-w-md rounded-2xl bg-white p-6"
          >
            <h3 className="text-xl font-bold text-[#140B24]">
              Vincular {PROVIDER_META[selectedProvider].name}
            </h3>
            <p className="mt-2 text-sm text-[#584E6E]">
              {dashboard.oauthStatus[selectedProvider].configured
                ? 'Você será direcionado ao OAuth oficial da plataforma.'
                : 'Chaves OAuth ausentes neste ambiente — conectando conta em modo demonstração. Nenhuma senha é pedida.'}
            </p>

            <div className="mt-4">
              <label htmlFor="acc-handle" className="block text-sm font-semibold text-[#140B24]">
                Perfil ou @ identificador (apenas para exibição)
              </label>
              <input
                id="acc-handle"
                type="text"
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                placeholder="@suaempresa"
                className="mt-1.5 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-4 py-3 text-base"
              />
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSelectedProvider(null)}
                className="min-h-[44px] rounded-xl border border-[#E4DFEE] px-4 py-2 text-sm font-semibold text-[#140B24]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[44px] rounded-xl bg-[#A3E635] px-5 py-2 text-sm font-bold text-[#140B24] hover:bg-[#84CC16]"
              >
                {busy ? 'Conectando...' : 'Autorizar conta de teste'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
