import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  Layers,
  Link2,
  RefreshCw,
  ShieldCheck,
  Unlink,
} from 'lucide-react';
import {
  PROVIDER_META,
  type DashboardSnapshot,
  type MetaAuthorizedPageInfo,
  type MetaDiscoveryDiagnostic,
  type PublicLinkedAccount,
  type SocialProvider,
} from '../../types';
import { apiRequest, formatShortDatePtBr } from '../../lib/api';
import { maskOfficialId } from '../../lib/accountGroups';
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
  const [pagePickerSelectionToken, setPagePickerSelectionToken] = useState<string | null>(null);
  const [pagePickerProvider, setPagePickerProvider] = useState<'facebook' | 'instagram' | null>(null);
  const [pagePickerPages, setPagePickerPages] = useState<MetaAuthorizedPageInfo[]>([]);
  const [pagePickerSelectedIds, setPagePickerSelectedIds] = useState<string[]>([]);
  const [pagePickerAlreadyLinkedPageIds, setPagePickerAlreadyLinkedPageIds] = useState<string[]>([]);
  const [pagePickerAlreadyLinkedIgIds, setPagePickerAlreadyLinkedIgIds] = useState<string[]>([]);
  const [pagePickerAlreadyLinkedOnly, setPagePickerAlreadyLinkedOnly] = useState(false);
  const [pagePickerLoading, setPagePickerLoading] = useState(false);
  const [pagePickerSaving, setPagePickerSaving] = useState(false);
  const [pagePickerError, setPagePickerError] = useState('');
  const [pagePickerDiagnostic, setPagePickerDiagnostic] = useState<MetaDiscoveryDiagnostic | null>(null);
  const [expandedDiagIds, setExpandedDiagIds] = useState<Record<string, boolean>>({});
  const [testingDiagId, setTestingDiagId] = useState<string | null>(null);

  // Manual Facebook Page ID / link fallback
  const [manualInput, setManualInput] = useState('');
  const [manualChecking, setManualChecking] = useState(false);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualError, setManualError] = useState('');
  const [manualPreview, setManualPreview] = useState<{
    previewToken: string;
    alreadyLinked: boolean;
    page: MetaAuthorizedPageInfo & { pageIdMasked: string };
  } | null>(null);
  const [dedupBusy, setDedupBusy] = useState(false);

  const closeMetaPagePicker = () => {
    setPagePickerAccountId(null);
    setPagePickerSelectionToken(null);
    setPagePickerProvider(null);
    setPagePickerAlreadyLinkedPageIds([]);
    setPagePickerAlreadyLinkedIgIds([]);
    setPagePickerAlreadyLinkedOnly(false);
    setPagePickerError('');
  };

  const isPickerPageAlreadyLinked = (
    pg: MetaAuthorizedPageInfo,
    provider: 'facebook' | 'instagram',
    linkedPageIds: string[],
    linkedIgIds: string[],
  ): boolean => {
    if (linkedPageIds.includes(pg.pageId)) return true;
    if (provider === 'instagram' && pg.instagramBusiness?.id) {
      return linkedIgIds.includes(pg.instagramBusiness.id);
    }
    return false;
  };

  const socialCount = dashboard.accounts.filter(
    (a) => a.provider !== 'google_drive' && a.status !== 'revoked',
  ).length;
  const maxAccounts = dashboard.plan.maxAccounts;
  const isUnlimitedPlan = maxAccounts >= 999;
  const isOverPlanLimit = !isUnlimitedPlan && socialCount > maxAccounts;

  const openMetaPagePicker = async (accountId: string, provider: 'facebook' | 'instagram') => {
    setPagePickerAccountId(accountId);
    setPagePickerSelectionToken(null);
    setPagePickerProvider(provider);
    setPagePickerPages([]);
    setPagePickerSelectedIds([]);
    setPagePickerAlreadyLinkedPageIds([]);
    setPagePickerAlreadyLinkedIgIds([]);
    setPagePickerAlreadyLinkedOnly(false);
    setPagePickerError('');
    setPagePickerDiagnostic(null);
    setPagePickerLoading(true);
    try {
      const res = await apiRequest<{
        provider: 'facebook' | 'instagram';
        currentPageId?: string;
        currentExternalId?: string;
        alreadyLinkedPageIds?: string[];
        alreadyLinkedIgIds?: string[];
        error?: string;
        diagnostic?: MetaDiscoveryDiagnostic;
        pages: MetaAuthorizedPageInfo[];
      }>(`/api/accounts/${accountId}/meta-pages`);
      setPagePickerPages(res.pages);
      setPagePickerAlreadyLinkedPageIds(res.alreadyLinkedPageIds || []);
      setPagePickerAlreadyLinkedIgIds(res.alreadyLinkedIgIds || []);
      if (res.diagnostic) setPagePickerDiagnostic(res.diagnostic);
      if (res.error) {
        setPagePickerError(res.error);
      } else if (res.pages.length === 0) {
        setPagePickerError(
          res.diagnostic?.diagnosisSummary ||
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

  const openMetaSelectionPicker = async (
    selectionToken: string,
    provider: 'facebook' | 'instagram',
  ) => {
    setPagePickerAccountId(null);
    setPagePickerSelectionToken(selectionToken);
    setPagePickerProvider(provider);
    setPagePickerPages([]);
    setPagePickerSelectedIds([]);
    setPagePickerAlreadyLinkedPageIds([]);
    setPagePickerAlreadyLinkedIgIds([]);
    setPagePickerAlreadyLinkedOnly(false);
    setPagePickerError('');
    setPagePickerDiagnostic(null);
    setPagePickerLoading(true);
    try {
      const res = await apiRequest<{
        provider: 'facebook' | 'instagram';
        alreadyLinkedOnly?: boolean;
        alreadyLinkedPageIds?: string[];
        alreadyLinkedIgIds?: string[];
        error?: string;
        diagnostic?: MetaDiscoveryDiagnostic;
        pages: MetaAuthorizedPageInfo[];
      }>(`/api/oauth/meta-selection/${selectionToken}`);
      const linkedPages = res.alreadyLinkedPageIds || [];
      const linkedIgs = res.alreadyLinkedIgIds || [];
      setPagePickerPages(res.pages);
      setPagePickerAlreadyLinkedPageIds(linkedPages);
      setPagePickerAlreadyLinkedIgIds(linkedIgs);
      setPagePickerAlreadyLinkedOnly(Boolean(res.alreadyLinkedOnly));
      if (res.diagnostic) setPagePickerDiagnostic(res.diagnostic);

      const eligible =
        provider === 'instagram'
          ? res.pages.filter((p) => Boolean(p.instagramBusiness?.id))
          : res.pages;
      const newEligible = eligible.filter(
        (pg) => !isPickerPageAlreadyLinked(pg, provider, linkedPages, linkedIgs),
      );

      if (res.error) {
        setPagePickerError(res.error);
      } else if (res.pages.length === 0) {
        setPagePickerError(
          res.diagnostic?.diagnosisSummary ||
            'Nenhuma nova Página foi retornada pela Meta nesta autorização. Nenhuma conta existente foi alterada.',
        );
      } else if (newEligible.length === 0) {
        setPagePickerError(
          'A Meta retornou apenas Páginas que já estão vinculadas neste painel. Autorize novamente marcando a nova Página ou inclua business_management.',
        );
      }

      setPagePickerSelectedIds(newEligible.length > 0 ? newEligible.map((p) => p.pageId) : []);
    } catch (err) {
      setPagePickerError(err instanceof Error ? err.message : 'Sessão de seleção Meta expirada.');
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
    if ((!pagePickerAccountId && !pagePickerSelectionToken) || pagePickerSelectedIds.length === 0) {
      return;
    }
    setPagePickerError('');
    setPagePickerSaving(true);
    try {
      if (pagePickerSelectionToken) {
        const res = await apiRequest<{
          added: number;
          updated: number;
          dashboard: DashboardSnapshot;
        }>(`/api/oauth/meta-selection/${pagePickerSelectionToken}/confirm`, {
          method: 'POST',
          body: JSON.stringify({ pageIds: pagePickerSelectedIds }),
        });
        onUpdate(res.dashboard);
        const parts: string[] = [];
        if (res.added > 0) parts.push(`${res.added} nova(s) Página(s) vinculada(s)`);
        if (res.updated > 0) parts.push(`${res.updated} Página(s) atualizada(s)`);
        setNotice(`${parts.join(' e ') || 'Página(s) salva(s)'} em separado com sucesso.`);
        closeMetaPagePicker();
      } else if (pagePickerAccountId) {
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
        closeMetaPagePicker();
      }
    } catch (err) {
      setPagePickerError(err instanceof Error ? err.message : 'Não foi possível salvar a Página.');
    } finally {
      setPagePickerSaving(false);
    }
  };

  const startConnectFlow = async (
    provider: SocialProvider,
    options?: { rerequest?: boolean; includeBusiness?: boolean; reconnectAccountId?: string },
  ) => {
    setError('');
    setNotice('');
    try {
      const qs = new URLSearchParams();
      if (options?.rerequest) qs.set('rerequest', '1');
      if (options?.includeBusiness) qs.set('business', '1');
      if (options?.reconnectAccountId) qs.set('reconnectAccountId', options.reconnectAccountId);
      const query = qs.toString() ? `?${qs.toString()}` : '';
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
              const selectionToken = event.data?.selectionToken
                ? String(event.data.selectionToken)
                : '';
              const metaPagesCount = Number(event.data?.metaPagesCount || 0);
              const requiresSelection = Boolean(event.data?.requiresPageSelection);
              const connectedId = event.data?.accountId ? String(event.data.accountId) : '';
              if (selectionToken && (provider === 'facebook' || provider === 'instagram')) {
                void openMetaSelectionPicker(selectionToken, provider);
              } else if (
                connectedId &&
                (provider === 'facebook' || provider === 'instagram') &&
                (requiresSelection || metaPagesCount > 1)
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

  const handleRunMetaDiagnostic = async (accountId: string) => {
    setError('');
    setNotice('');
    setTestingDiagId(accountId);
    try {
      await apiRequest<{
        account: PublicLinkedAccount;
        diagnostic: MetaDiscoveryDiagnostic;
      }>(`/api/accounts/${accountId}/meta-diagnostic`);
      const snap = await apiRequest<DashboardSnapshot>('/api/dashboard');
      onUpdate(snap);
      setExpandedDiagIds((prev) => ({ ...prev, [accountId]: true }));
      setNotice('Diagnóstico Meta atualizado com segurança.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao executar diagnóstico Meta.');
    } finally {
      setTestingDiagId(null);
    }
  };

  const handleManualPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError('');
    setNotice('');
    setManualPreview(null);
    if (!manualInput.trim()) {
      setManualError('Cole o ID numérico ou o link oficial facebook.com da Página.');
      return;
    }
    setManualChecking(true);
    try {
      const res = await apiRequest<{
        previewToken: string;
        alreadyLinked: boolean;
        page: MetaAuthorizedPageInfo & { pageIdMasked: string };
      }>('/api/accounts/meta-manual/preview', {
        method: 'POST',
        body: JSON.stringify({ input: manualInput.trim() }),
      });
      setManualPreview(res);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'Não foi possível validar essa Página na Meta.');
    } finally {
      setManualChecking(false);
    }
  };

  const handleManualConfirm = async () => {
    if (!manualPreview) return;
    setManualError('');
    setManualSaving(true);
    try {
      const res = await apiRequest<{
        added: number;
        updated: number;
        dashboard: DashboardSnapshot;
      }>('/api/accounts/meta-manual/confirm', {
        method: 'POST',
        body: JSON.stringify({ previewToken: manualPreview.previewToken }),
      });
      onUpdate(res.dashboard);
      setNotice(
        res.updated > 0
          ? `Página "${manualPreview.page.pageName}" atualizada com sucesso.`
          : `Página "${manualPreview.page.pageName}" vinculada como conta separada com sucesso.`,
      );
      setManualPreview(null);
      setManualInput('');
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'Falha ao confirmar a Página.');
    } finally {
      setManualSaving(false);
    }
  };

  const handleDeduplicateAccounts = async () => {
    setError('');
    setNotice('');
    setDedupBusy(true);
    try {
      const res = await apiRequest<{ removedCount: number; dashboard: DashboardSnapshot }>(
        '/api/accounts/deduplicate',
        { method: 'POST' },
      );
      onUpdate(res.dashboard);
      setNotice(`${res.removedCount} card(s) duplicado(s) consolidado(s), preservando agendamentos.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao consolidar duplicidades.');
    } finally {
      setDedupBusy(false);
    }
  };

  const renderPageSourceLabel = (source?: MetaAuthorizedPageInfo['source']) => {
    if (source === 'owned_page') return 'Business (própria)';
    if (source === 'client_page') return 'Página de cliente';
    if (source === 'granular_target') return 'Target granular';
    if (source === 'manual_lookup') return 'Validada por ID/link';
    if (source === 'page_token') return 'Token da Página';
    return 'Página autorizada';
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

      {(dashboard.duplicateAccountsCount || 0) > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-2.5 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              Encontramos <strong>{dashboard.duplicateAccountsCount}</strong> card(s) duplicado(s) com o
              mesmo ID oficial. Você pode consolidar mantendo todos os posts agendados intactos.
            </p>
          </div>
          <button
            type="button"
            disabled={dedupBusy}
            onClick={() => void handleDeduplicateAccounts()}
            className="min-h-[44px] rounded-xl bg-[#5B21B6] px-4 text-xs font-semibold text-white hover:bg-[#4C1D95] disabled:opacity-60"
          >
            {dedupBusy ? 'Consolidando...' : 'Remover duplicidade'}
          </button>
        </div>
      )}

      {dashboard.missingMetaHandlesFromHistory && dashboard.missingMetaHandlesFromHistory.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-950">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
            Conta(s) encontrada(s) no histórico mas ausente(s) nos cards atuais
          </p>
          <div className="flex flex-wrap gap-2">
            {dashboard.missingMetaHandlesFromHistory.map((m) => (
              <div
                key={`${m.provider}-${m.handle}`}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2 text-xs text-[#140B24]"
              >
                <span className="font-semibold">
                  {PROVIDER_META[m.provider].shortName} · {m.handle}
                </span>
                <button
                  type="button"
                  onClick={() => void startConnectFlow(m.provider, { rerequest: true, includeBusiness: true })}
                  className="min-h-[34px] rounded-lg bg-[#A3E635] px-2.5 text-xs font-bold text-[#140B24] hover:bg-[#84CC16]"
                >
                  Reconectar {m.handle}
                </button>
              </div>
            ))}
          </div>
        </div>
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
            {(() => {
              let seenDrive = false;
              return dashboard.accounts.filter((a) => {
                if (a.provider !== 'google_drive' || a.status === 'revoked') return true;
                if (seenDrive) return false;
                seenDrive = true;
                return true;
              });
            })().map((acc) => {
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

              const metaDiagCode = acc.metaDiagnostic?.diagnosisCode;
              const missingFbPerm =
                acc.mode === 'oauth' &&
                acc.provider === 'facebook' &&
                Array.isArray(acc.metaPermissions) &&
                acc.metaPermissions.length > 0 &&
                !acc.metaPermissions.map((p) => p.toLowerCase()).includes('pages_manage_posts');
              const missingIgPerm =
                acc.mode === 'oauth' &&
                acc.provider === 'instagram' &&
                Array.isArray(acc.metaPermissions) &&
                acc.metaPermissions.length > 0 &&
                !acc.metaPermissions.map((p) => p.toLowerCase()).includes('instagram_content_publish');
              const profileErrLower = String(acc.profileFetchError || '').toLowerCase();
              const hasMetaError10Or190 =
                profileErrLower.includes('(#10)') ||
                profileErrLower.includes('erro 10') ||
                profileErrLower.includes('(#190)') ||
                profileErrLower.includes('erro 190') ||
                profileErrLower.includes('session has expired');
              const isPermissionBlocked =
                !isDriveDisabled &&
                (acc.status === 'revoked' ||
                  acc.status === 'expired' ||
                  missingFbPerm ||
                  missingIgPerm ||
                  hasMetaError10Or190 ||
                  Boolean(
                    metaDiagCode &&
                      [
                        'TOKEN_EXPIRED',
                        'MISSING_PAGES_MANAGE_POSTS',
                        'MISSING_IG_PUBLISH_PERMISSION',
                        'NONE_AUTHORIZED',
                        'PAGE_WITHOUT_INSTAGRAM',
                        'DEV_MODE_OR_APP_REVIEW',
                      ].includes(metaDiagCode),
                  ));

              const recommended = acc.metaDiagnostic?.recommendedAction;
              const isTikTokMissingPublish =
                acc.provider === 'tiktok' &&
                acc.mode === 'oauth' &&
                Boolean(dashboard.tiktokConfig?.directPostEnabled) &&
                Array.isArray(acc.metaPermissions) &&
                acc.metaPermissions.length > 0 &&
                !acc.metaPermissions.includes('video.publish');
              const diagButtonLabel = isTikTokMissingPublish
                ? 'Revincular (liberar video.publish)'
                : isPermissionBlocked
                  ? 'Revincular'
                  : recommended === 'reconnect_grant_permission'
                    ? 'Revincular concedendo permissão'
                    : recommended === 'reconnect_oauth'
                      ? 'Revincular OAuth'
                      : 'Revincular escolhendo Página';
              const showReconnectButton =
                acc.mode === 'oauth' &&
                (isPermissionBlocked ||
                  isTikTokMissingPublish ||
                  (isMetaPageProvider &&
                    (needsMetaPageReconnect ||
                      recommended === 'reconnect_choose_page' ||
                      recommended === 'reconnect_grant_permission' ||
                      recommended === 'reconnect_oauth')));
              const isDiagOpen = Boolean(expandedDiagIds[acc.id]);
              const isTestingDiag = testingDiagId === acc.id;

              return (
                <article
                  key={acc.id}
                  className={`rounded-2xl border bg-white p-5 ${
                    isPermissionBlocked ? 'border-red-300' : 'border-[#E4DFEE]'
                  }`}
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
                      className={`shrink-0 text-right text-xs font-semibold ${
                        isDriveDisabled
                          ? 'text-[#584E6E]'
                          : isPermissionBlocked
                            ? 'text-red-700'
                            : isWarn || needsMetaPageReconnect
                              ? 'text-amber-700'
                              : 'text-[#15803D]'
                      }`}
                    >
                      {isDriveDisabled
                        ? 'Drive não ativado'
                        : isPermissionBlocked
                          ? 'Bloqueada — revincular'
                          : acc.status === 'expiring_soon'
                            ? 'Atenção · expira em breve'
                            : needsMetaPageReconnect
                              ? 'Atenção · escolher Página'
                              : acc.mode === 'demo'
                                ? 'Saudável (demo)'
                                : 'Saudável (OAuth)'}
                    </span>
                  </div>

                  {acc.externalId && (
                    <p className="mt-2 font-mono text-[11px] text-[#584E6E] tabular-nums">
                      ID: {maskOfficialId(acc.externalId)}
                      {acc.pageId && acc.pageId !== acc.externalId
                        ? ` · Página ID: ${maskOfficialId(acc.pageId)}`
                        : ''}
                    </p>
                  )}

                  {acc.provider === 'instagram' && acc.linkedPageName && (
                    <p className="mt-1 text-xs font-semibold text-[#5B21B6]">
                      Instagram ligado via Página {acc.linkedPageName}
                    </p>
                  )}
                  {acc.provider === 'facebook' && acc.igUsername && (
                    <p className="mt-1 text-xs font-medium text-[#584E6E]">
                      Instagram conectado a esta Página: <span className="font-semibold text-[#140B24]">@{acc.igUsername}</span>
                    </p>
                  )}
                  {acc.metaTasks && acc.metaTasks.length > 0 && (
                    <p className="mt-1 font-mono text-[11px] text-[#584E6E]">
                      Tarefas na Página: {acc.metaTasks.join(', ')}
                    </p>
                  )}
                  {acc.provider === 'tiktok' && acc.mode === 'oauth' && (
                    <div className="mt-2 space-y-1 rounded-lg border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2 text-[11px]">
                      <p className="font-semibold text-[#140B24]">
                        {Array.isArray(acc.metaPermissions) && acc.metaPermissions.includes('video.publish')
                          ? 'Direct Post autorizado (video.publish) + Upload/rascunho (video.upload)'
                          : Array.isArray(acc.metaPermissions) && acc.metaPermissions.length > 0
                            ? 'Apenas Upload/rascunho autorizado (falta video.publish)'
                            : `Escopos configurados: ${(dashboard.tiktokConfig?.requestedScopes || ['user.info.basic', 'video.upload', 'video.publish']).join(', ')}`}
                      </p>
                      {acc.metaPermissions && acc.metaPermissions.length > 0 && (
                        <p className="font-mono text-[#5B21B6]">
                          Escopos concedidos: {acc.metaPermissions.join(', ')}
                        </p>
                      )}
                      {!dashboard.tiktokConfig?.auditApproved && (
                        <p className="text-amber-800">
                          Pré-auditoria TikTok: visualização pode ficar restrita (ex.: privado/SELF_ONLY) e com limites até aprovação final.
                        </p>
                      )}
                    </div>
                  )}

                  {isDriveDisabled ? (
                    <div className="mt-2 rounded-lg border border-[#D8CEF0] bg-[#F4F2F8] px-3 py-2.5 text-xs text-[#1B1429]">
                      <p className="flex items-center gap-1.5 font-semibold text-[#5B21B6]">
                        <Info className="h-3.5 w-3.5 shrink-0" />
                        Como ativar a Google Drive API no Google Cloud (opcional):
                      </p>
                      <ol className="mt-1.5 list-decimal space-y-0.5 pl-4 text-[11px] text-[#584E6E]">
                        <li>Abra o Google Cloud Console do projeto OAuth do Avatix Post.</li>
                        <li>Acesse APIs e Serviços &gt; Biblioteca e busque &ldquo;Google Drive API&rdquo;.</li>
                        <li>Clique em Ativar e depois clique em &ldquo;Atualizar conta&rdquo; abaixo.</li>
                      </ol>
                    </div>
                  ) : acc.profileFetchError ? (
                    <div className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{acc.profileFetchError}</span>
                    </div>
                  ) : null}

                  {acc.provider === 'facebook' && acc.metaDiagnostic?.recommendedAction === 'choose_pages' && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#D8CEF0] bg-[#F4F2F8] px-3 py-2 text-xs text-[#140B24]">
                      <span>
                        <strong>{acc.metaDiagnostic.totalUniquePages} Páginas autorizadas.</strong> Confirme qual Página usar neste card sem misturar escopos com outros clientes.
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleRunMetaDiagnostic(acc.id)}
                        className="font-semibold text-[#5B21B6] underline"
                      >
                        Selecionar Página
                      </button>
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

                  {acc.mode === 'oauth' && isMetaPageProvider && (
                    <div className="mt-3 rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedDiagIds((prev) => ({ ...prev, [acc.id]: !prev[acc.id] }))
                          }
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5B21B6] hover:underline"
                        >
                          {isDiagOpen ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                          Diagnóstico Meta ({acc.metaDiagnostic?.diagnosisCode || 'Clique para ver'})
                        </button>
                        <button
                          type="button"
                          disabled={isTestingDiag}
                          onClick={() => void handleRunMetaDiagnostic(acc.id)}
                          className="font-mono text-[11px] font-semibold text-[#584E6E] hover:text-[#5B21B6] disabled:opacity-50"
                        >
                          {isTestingDiag ? 'Testando rotas...' : 'Re-testar descoberta'}
                        </button>
                      </div>

                      {isDiagOpen && acc.metaDiagnostic && (
                        <div className="mt-2.5 space-y-1.5 border-t border-[#E4DFEE] pt-2.5 font-mono text-[11px] text-[#584E6E]">
                          <p>
                            Fluxo: <strong className="text-[#140B24]">{acc.metaDiagnostic.authFlow}</strong> · Tipo token:{' '}
                            <strong className="text-[#140B24]">{acc.metaDiagnostic.tokenType || 'N/D'}</strong> · Long-lived:{' '}
                            <strong className="text-[#140B24]">
                              {acc.metaDiagnostic.longLivedExchanged ? 'Sim (60d)' : 'Curto/Não trocado'}
                            </strong>
                          </p>
                          <p>
                            Páginas descobertas: <strong className="text-[#140B24]">{acc.metaDiagnostic.totalUniquePages}</strong> · Com Instagram:{' '}
                            <strong className="text-[#140B24]">{acc.metaDiagnostic.pagesWithInstagram}</strong>
                          </p>
                          <p className="break-words">
                            Concedidas: {acc.metaDiagnostic.permissionsGranted.join(', ') || 'nenhuma'}
                          </p>
                          {acc.metaDiagnostic.permissionsDeclined.length > 0 && (
                            <p className="text-red-700 break-words">
                              Recusadas: {acc.metaDiagnostic.permissionsDeclined.join(', ')}
                            </p>
                          )}
                          {acc.metaDiagnostic.granularScopes.length > 0 && (
                            <div className="space-y-0.5">
                              {acc.metaDiagnostic.granularScopes.map((gs, i) => (
                                <p key={`${gs.scope}-${i}`}>
                                  {gs.scope}: {gs.targetCount} target(s){' '}
                                  {gs.targetIdsMasked.length > 0 ? `[${gs.targetIdsMasked.join(', ')}]` : ''}
                                </p>
                              ))}
                            </div>
                          )}
                          <div className="space-y-0.5 pt-1">
                            {acc.metaDiagnostic.routes.map((rt, i) => (
                              <p
                                key={`${rt.route}-${i}`}
                                className={rt.status === 'error' ? 'text-red-700' : ''}
                              >
                                {rt.route}: {rt.status} ({rt.count})
                                {rt.error ? ` — ${rt.error}` : ''}
                              </p>
                            ))}
                          </div>
                          {acc.metaDiagnostic.targetDiagnostics && acc.metaDiagnostic.targetDiagnostics.length > 0 && (
                            <div className="mt-2 border-t border-[#E4DFEE] pt-2">
                              <p className="mb-1 font-semibold text-[#140B24]">Targets avaliados:</p>
                              <div className="space-y-1">
                                {acc.metaDiagnostic.targetDiagnostics.map((td, idx) => (
                                  <p
                                    key={`${td.targetIdMasked}-${td.scopeOrRoute}-${idx}`}
                                    className={
                                      td.status === 'error'
                                        ? 'text-red-700'
                                        : td.status === 'pending_token'
                                          ? 'text-amber-800'
                                          : 'text-[#15803D]'
                                    }
                                  >
                                    {td.targetIdMasked} · {td.scopeOrRoute}
                                    {td.pageName ? ` · ${td.pageName}` : ''} · {td.status} · token:{' '}
                                    {td.hasPageToken ? 'sim' : 'pendente'} · virou card:{' '}
                                    {td.becameCard ? 'sim' : 'não'}
                                    {td.error ? ` — ${td.error}` : ''}
                                  </p>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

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

                    {showReconnectButton && (
                      <button
                        type="button"
                        onClick={() =>
                          void startConnectFlow(acc.provider, {
                            rerequest: true,
                            reconnectAccountId: acc.id,
                          })
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#A3E635] px-3 text-xs font-bold text-[#140B24] hover:bg-[#84CC16]"
                      >
                        {diagButtonLabel}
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
                    {key === 'tiktok'
                      ? (() => {
                          const tt = dashboard.tiktokConfig;
                          if (!tt || !tt.configured) {
                            return 'Modo demonstração ativo';
                          }
                          const envLabel = tt.environment === 'production' ? 'Production' : 'Sandbox';
                          if (tt.directPostEnabled) {
                            return `Direct Post habilitado (${envLabel}) · escopos: ${tt.requestedScopes.join(', ')}`;
                          }
                          return `Upload/rascunho (${envLabel}) · escopos: ${tt.requestedScopes.join(', ')}`;
                        })()
                      : info.configured
                        ? 'OAuth oficial configurado'
                        : 'Modo demonstração ativo'}
                  </p>
                  {key === 'tiktok' && dashboard.tiktokConfig?.configured && !dashboard.tiktokConfig.auditApproved && (
                    <p className="mt-1.5 text-[11px] leading-snug text-amber-800">
                      Pré-auditoria: o TikTok pode restringir a visualização (ex.: privado) e aplicar limites até a aprovação.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void startConnectFlow(key)}
                  className="mt-4 min-h-[44px] w-full rounded-xl bg-[#5B21B6] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4C1D95]"
                >
                  {key === 'tiktok'
                    ? dashboard.tiktokConfig?.directPostEnabled
                      ? `Autorizar TikTok (Direct Post · ${dashboard.tiktokConfig.environment === 'production' ? 'Production' : 'Sandbox'})`
                      : `Autorizar TikTok (rascunho · ${dashboard.tiktokConfig?.environment === 'production' ? 'Production' : 'Sandbox'})`
                    : `Vincular ${meta.shortName}`}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Secure Manual Facebook Page ID / Link Fallback */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
        <div className="flex items-start gap-3">
          <Link2 className="mt-0.5 h-5 w-5 shrink-0 text-[#5B21B6]" />
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-bold text-[#140B24]">Adicionar Página pelo ID ou link</h3>
            <p className="mt-1 text-sm text-[#584E6E]">
              Se uma Página autorizada não apareceu na lista automática, informe o ID numérico ou o
              link oficial facebook.com. Validamos na Meta com seu acesso já conectado antes de salvar.
            </p>
            <form onSubmit={(e) => void handleManualPreview(e)} className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={manualInput}
                onChange={(e) => {
                  setManualInput(e.target.value);
                  setManualError('');
                }}
                placeholder="Ex.: 123456789012345 ou https://www.facebook.com/suapagina"
                className="min-h-[44px] flex-1 rounded-xl border border-[#C9BEE0] px-3.5 text-sm text-[#140B24] focus:border-[#5B21B6] focus:outline-none"
              />
              <button
                type="submit"
                disabled={manualChecking}
                className="min-h-[44px] shrink-0 rounded-xl bg-[#5B21B6] px-4 text-sm font-semibold text-white hover:bg-[#4C1D95] disabled:opacity-60"
              >
                {manualChecking ? 'Validando...' : 'Validar na Meta'}
              </button>
            </form>

            {manualError && (
              <p role="alert" className="mt-2.5 rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {manualError}
              </p>
            )}

            {manualPreview && (
              <div className="mt-3 rounded-xl border border-[#D8CEF0] bg-[#F4F2F8] p-4">
                <div className="flex flex-wrap items-center gap-3">
                  {manualPreview.page.avatarUrl && (
                    <img
                      src={manualPreview.page.avatarUrl}
                      alt={manualPreview.page.pageName}
                      referrerPolicy="no-referrer"
                      className="h-11 w-11 shrink-0 rounded-full border border-[#E4DFEE] object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-[#140B24]">
                      {manualPreview.page.pageName}
                    </p>
                    <p className="font-mono text-xs text-[#584E6E] tabular-nums">
                      {manualPreview.page.username ? `@${manualPreview.page.username} · ` : ''}
                      ID: {manualPreview.page.pageIdMasked}
                      {manualPreview.alreadyLinked ? ' · Já vinculada' : ' · Nova Página'}
                    </p>
                    {manualPreview.page.instagramBusiness?.username && (
                      <p className="text-xs font-medium text-[#5B21B6]">
                        Instagram ligado: @{manualPreview.page.instagramBusiness.username}
                      </p>
                    )}
                  </div>
                </div>

                {manualPreview.page.pendingToken || !manualPreview.page.hasDedicatedPageToken ? (
                  <div className="mt-3 space-y-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
                    <p>
                      A Página foi encontrada, mas a Meta não liberou o token de publicação desta Página.
                      Reconecte incluindo a empresa dona dela.
                    </p>
                    <button
                      type="button"
                      onClick={() => void startConnectFlow('facebook', { rerequest: true, includeBusiness: true })}
                      className="min-h-[40px] rounded-lg bg-[#A3E635] px-3.5 text-xs font-bold text-[#140B24] hover:bg-[#84CC16]"
                    >
                      Reconectar incluindo a empresa desta Página
                    </button>
                  </div>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={manualSaving}
                      onClick={() => void handleManualConfirm()}
                      className="min-h-[44px] rounded-xl bg-[#A3E635] px-4 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
                    >
                      {manualSaving
                        ? 'Salvando...'
                        : manualPreview.alreadyLinked
                          ? 'Atualizar Página vinculada'
                          : 'Confirmar e vincular'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setManualPreview(null)}
                      className="min-h-[44px] rounded-xl border border-[#C9BEE0] bg-white px-4 text-sm font-semibold text-[#584E6E] hover:bg-[#FAFAFA]"
                    >
                      Cancelar
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Meta Authorized Pages Picker Modal */}
      {(pagePickerAccountId || pagePickerSelectionToken) && pagePickerProvider && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#140B24]/70 p-4">
          <form
            onSubmit={(e) => void handleSaveMetaPages(e)}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6"
          >
            <h3 className="text-xl font-bold text-[#140B24]">
              {pagePickerSelectionToken
                ? pagePickerProvider === 'facebook'
                  ? 'Vincular Página(s) do Facebook'
                  : 'Vincular Instagram(s) de cliente'
                : pagePickerProvider === 'facebook'
                  ? 'Escolher Página(s) do Facebook'
                  : 'Escolher Instagram Profissional pela Página'}
            </h3>
            <p className="mt-1.5 text-sm text-[#584E6E]">
              {pagePickerSelectionToken
                ? 'Marque apenas as novas Páginas que deseja adicionar como contas independentes. Suas contas já vinculadas permanecem intactas.'
                : pagePickerProvider === 'facebook'
                  ? 'Marque uma ou mais Páginas administradas. Cada Página selecionada será salva como conta independente com seu próprio Page Access Token.'
                  : 'A Meta vincula contas Instagram Profissionais através de uma Página do Facebook. Marque a(s) conta(s) abaixo.'}
            </p>

            {pagePickerLoading ? (
              <p className="mt-5 text-sm text-[#584E6E]">
                Consultando /me/accounts, Business Portfolio e granular_scopes...
              </p>
            ) : (
              <div className="mt-4 space-y-2.5">
                {pagePickerError && (
                  <div className="rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                    <p>{pagePickerError}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const targetProvider = pagePickerProvider;
                          const reconnectId = pagePickerSelectionToken ? undefined : pagePickerAccountId || undefined;
                          closeMetaPagePicker();
                          void startConnectFlow(targetProvider, {
                            rerequest: true,
                            reconnectAccountId: reconnectId,
                          });
                        }}
                        className="inline-flex min-h-[34px] items-center rounded-lg bg-[#A3E635] px-3 font-bold text-[#140B24] hover:bg-[#84CC16]"
                      >
                        {pagePickerSelectionToken
                          ? 'Autorizar escolhendo outra Página'
                          : 'Reconectar escolhendo Página'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const targetProvider = pagePickerProvider;
                          const reconnectId = pagePickerSelectionToken ? undefined : pagePickerAccountId || undefined;
                          closeMetaPagePicker();
                          void startConnectFlow(targetProvider, {
                            rerequest: true,
                            includeBusiness: true,
                            reconnectAccountId: reconnectId,
                          });
                        }}
                        className="inline-flex min-h-[34px] items-center rounded-lg border border-amber-300 bg-white px-3 font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        Incluir business_management
                      </button>
                    </div>
                  </div>
                )}

                {pagePickerDiagnostic && (
                  <div className="space-y-1 rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3.5 py-2.5 font-mono text-[11px] text-[#584E6E]">
                    {pagePickerDiagnostic.routes.length > 0 && (
                      <p>
                        Rotas verificadas:{' '}
                        {pagePickerDiagnostic.routes
                          .map((r) => `${r.route} (${r.status}:${r.count})`)
                          .join(' · ')}
                      </p>
                    )}
                    {pagePickerDiagnostic.granularScopes.length > 0 && (
                      <p className="break-words">
                        Targets:{' '}
                        {pagePickerDiagnostic.granularScopes
                          .map(
                            (g) =>
                              `${g.scope}(${g.targetCount}${g.targetIdsMasked.length > 0 ? `: ${g.targetIdsMasked.join(',')}` : ''})`,
                          )
                          .join(' · ')}
                      </p>
                    )}
                  </div>
                )}

                {pagePickerAlreadyLinkedOnly && pagePickerPages.length > 0 && (
                  <p className="text-xs font-medium text-[#584E6E]">
                    As Páginas abaixo já estão conectadas ao painel. Para adicionar a Página de outro cliente,
                    marque-a na tela de permissões da Meta ao clicar em &ldquo;Autorizar escolhendo outra Página&rdquo;.
                  </p>
                )}

                {pagePickerPages.map((pg) => {
                  const ig = pg.instagramBusiness;
                  const isPendingToken = pagePickerProvider === 'facebook' && Boolean(pg.pendingToken || !pg.hasDedicatedPageToken);
                  const disabledForIg = pagePickerProvider === 'instagram' && !ig?.id;
                  const disabled = disabledForIg || isPendingToken;
                  const alreadyLinked = isPickerPageAlreadyLinked(
                    pg,
                    pagePickerProvider,
                    pagePickerAlreadyLinkedPageIds,
                    pagePickerAlreadyLinkedIgIds,
                  );
                  const checked = !disabled && pagePickerSelectedIds.includes(pg.pageId);
                  return (
                    <label
                      key={pg.pageId}
                      className={`flex items-center gap-3 rounded-xl border p-3 transition-colors ${
                        disabled
                          ? 'cursor-not-allowed border-[#E4DFEE] bg-[#FAFAFA] opacity-75'
                          : checked
                            ? 'cursor-pointer border-[#5B21B6] bg-[#F4F2F8]'
                            : 'cursor-pointer border-[#E4DFEE] bg-white hover:bg-[#FAFAFA]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={disabled}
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
                            <div className="flex items-center justify-between gap-2">
                              <p className="truncate text-sm font-bold text-[#140B24]">{pg.pageName}</p>
                              <span
                                className={`shrink-0 font-mono text-[10px] font-bold uppercase ${
                                  isPendingToken
                                    ? 'text-amber-700'
                                    : alreadyLinked
                                      ? 'text-[#15803D]'
                                      : 'text-[#5B21B6]'
                                }`}
                              >
                                {isPendingToken ? 'Token pendente' : alreadyLinked ? 'Já vinculada' : 'Nova Página'}
                              </span>
                            </div>
                            <p className="truncate font-mono text-xs text-[#584E6E] tabular-nums">
                              {pg.username ? `@${pg.username} · ` : ''}
                              ID: {maskOfficialId(pg.pageId)} · {renderPageSourceLabel(pg.source)}
                            </p>
                            {isPendingToken && (
                              <div className="mt-1.5 space-y-1.5">
                                <p className="text-[11px] text-amber-800">
                                  Página encontrada, mas sem token de publicação da Meta.
                                </p>
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.preventDefault();
                                    const reconnectId = pagePickerSelectionToken ? undefined : pagePickerAccountId || undefined;
                                    closeMetaPagePicker();
                                    void startConnectFlow('facebook', {
                                      rerequest: true,
                                      includeBusiness: true,
                                      reconnectAccountId: reconnectId,
                                    });
                                  }}
                                  className="min-h-[34px] rounded-lg bg-[#A3E635] px-2.5 text-[11px] font-bold text-[#140B24] hover:bg-[#84CC16]"
                                >
                                  Reconectar incluindo a empresa desta Página
                                </button>
                              </div>
                            )}
                          </>
                        ) : (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <p className="truncate text-sm font-bold text-[#140B24]">
                                {ig?.name || ig?.username || pg.pageName}
                              </p>
                              {ig?.id && (
                                <span
                                  className={`shrink-0 font-mono text-[10px] font-bold uppercase ${
                                    alreadyLinked ? 'text-[#15803D]' : 'text-[#5B21B6]'
                                  }`}
                                >
                                  {alreadyLinked ? 'Já vinculada' : 'Nova conta'}
                                </span>
                              )}
                            </div>
                            <p className="truncate font-mono text-xs text-[#584E6E]">
                              {ig?.id
                                ? `${ig.username ? `@${ig.username} · ` : ''}IG ID: ${ig.id} (via ${pg.pageName} · ${renderPageSourceLabel(pg.source)})`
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
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const targetProvider = pagePickerProvider;
                    const reconnectId = pagePickerSelectionToken ? undefined : pagePickerAccountId || undefined;
                    closeMetaPagePicker();
                    void startConnectFlow(targetProvider, {
                      rerequest: true,
                      reconnectAccountId: reconnectId,
                    });
                  }}
                  className="min-h-[42px] rounded-xl border border-[#D8CEF0] bg-[#F4F2F8] px-3.5 py-2 text-xs font-semibold text-[#5B21B6] hover:bg-[#E4DFEE]"
                >
                  Autorizar outras Páginas na Meta
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targetProvider = pagePickerProvider;
                    const reconnectId = pagePickerSelectionToken ? undefined : pagePickerAccountId || undefined;
                    closeMetaPagePicker();
                    void startConnectFlow(targetProvider, {
                      rerequest: true,
                      includeBusiness: true,
                      reconnectAccountId: reconnectId,
                    });
                  }}
                  className="min-h-[42px] rounded-xl border border-[#E4DFEE] bg-white px-3 py-2 text-xs font-semibold text-[#584E6E] hover:bg-[#F4F2F8]"
                >
                  Com business_management
                </button>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={closeMetaPagePicker}
                  className="min-h-[42px] rounded-xl border border-[#E4DFEE] px-4 py-2 text-sm font-semibold text-[#140B24]"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={pagePickerSaving || pagePickerSelectedIds.length === 0}
                  className="min-h-[42px] rounded-xl bg-[#A3E635] px-5 py-2 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-50"
                >
                  {pagePickerSaving
                    ? 'Salvando...'
                    : pagePickerSelectionToken
                      ? 'Vincular Página(s) selecionada(s)'
                      : 'Usar Página(s) selecionada(s)'}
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
