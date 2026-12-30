import React, { useState } from 'react';
import { AlertTriangle, RefreshCw, ShieldCheck, Unlink } from 'lucide-react';
import { PROVIDER_META, type DashboardSnapshot, type SocialProvider } from '../../types';
import { apiRequest, formatShortDatePtBr } from '../../lib/api';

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
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const socialCount = dashboard.accounts.filter(
    (a) => a.provider !== 'google_drive' && a.status !== 'revoked',
  ).length;

  const startConnectFlow = async (provider: SocialProvider) => {
    setError('');
    setNotice('');
    try {
      const oauthRes = await apiRequest<{
        mode: 'oauth' | 'demo';
        configured: boolean;
        url?: string;
        redirectUri: string;
        reason?: string;
      }>(`/api/oauth/${provider}/url`);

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
              setNotice(`Conta ${PROVIDER_META[provider].name} conectada via OAuth oficial.`);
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
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/accounts/${id}/refresh`, {
        method: 'POST',
      });
      onUpdate(res.dashboard);
      setNotice('Token renovado automaticamente com nova validade de 60 dias.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao renovar token.');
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
              Publicar em nome de clientes exige aprovação oficial de aplicativo da <strong>Meta</strong>{' '}
              (Instagram, Facebook e Threads), <strong>TikTok</strong> e <strong>Google</strong> (YouTube e Drive).
              Enquanto as chaves aprovadas não estão ativas no servidor, as contas funcionam em{' '}
              <strong>modo demonstração</strong> para você validar o fluxo completo.
            </p>
            <p className="mt-2 font-mono text-xs text-[#5B21B6] tabular-nums">
              Contas sociais usadas: {socialCount} /{' '}
              {dashboard.plan.maxAccounts >= 999 ? 'Ilimitado' : dashboard.plan.maxAccounts} ({dashboard.plan.name})
            </p>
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
          <h3 className="text-lg font-bold text-[#140B24]">Suas contas vinculadas</h3>
          <div className="grid gap-4 md:grid-cols-2">
            {dashboard.accounts.map((acc) => {
              const meta = PROVIDER_META[acc.provider];
              const isWarn = acc.status === 'expiring_soon' || acc.status === 'expired';
              return (
                <article
                  key={acc.id}
                  className="rounded-2xl border border-[#E4DFEE] bg-white p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h4 className="text-base font-bold text-[#140B24]">
                        {meta.name}
                      </h4>
                      <p className="text-sm text-[#584E6E]">{acc.handle}</p>
                    </div>
                    <span
                      className={`text-xs font-semibold ${
                        isWarn ? 'text-amber-700' : 'text-[#15803D]'
                      }`}
                    >
                      {acc.status === 'expired'
                        ? 'Token expirado'
                        : acc.status === 'expiring_soon'
                          ? 'Expira em breve'
                          : acc.mode === 'demo'
                            ? 'Ativa (demo)'
                            : 'Ativa (OAuth)'}
                    </span>
                  </div>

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
                    <button
                      type="button"
                      onClick={() => void handleRefresh(acc.id)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#F4F2F8] px-3 text-xs font-semibold text-[#140B24] hover:bg-[#E4DFEE]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Renovar token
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
                    {info.configured ? 'OAuth pronto' : 'Modo demonstração ativo'}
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

      {/* Connect OAuth / Demo Modal */}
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
                : 'Aprovação de app em andamento — conectando conta de teste em modo demonstração. Nenhuma senha é pedida.'}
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
