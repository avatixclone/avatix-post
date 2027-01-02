import React, { useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Play,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { DashboardSnapshot, McpScope, PublicMcpKey } from '../../types';
import { apiRequest, formatDateTimePtBr } from '../../lib/api';

interface McpTabProps {
  dashboard: DashboardSnapshot;
  onUpdate: (snap: DashboardSnapshot) => void;
  onRefreshDashboard: () => Promise<void>;
  onOpenDocs: () => void;
}

export const McpTab: React.FC<McpTabProps> = ({
  dashboard,
  onUpdate,
  onRefreshDashboard,
  onOpenDocs,
}) => {
  const [label, setLabel] = useState('Muse — Principal');
  const [assistantName, setAssistantName] = useState('Muse');
  const [scopeSchedule, setScopeSchedule] = useState(true);
  const [scopePublishNow, setScopePublishNow] = useState(false);
  const [requireConfirmPublish, setRequireConfirmPublish] = useState(true);
  const [requireConfirmBatchDelete, setRequireConfirmBatchDelete] = useState(true);
  const [allowAdsActions, setAllowAdsActions] = useState(false);

  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [testSecretInput, setTestSecretInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [testReport, setTestReport] = useState<{
    ok: boolean;
    endpointUrl: string;
    toolsCount: number;
    liveRpcTested: boolean;
    livePlanName?: string;
    latencyMs?: number;
    message: string;
  } | null>(null);

  const originEndpoint =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/mcp`
      : dashboard.mcpEndpointUrl;

  const activeKeys = dashboard.mcpKeys.filter((k) => !k.revokedAt);
  const revokedKeys = dashboard.mcpKeys.filter((k) => Boolean(k.revokedAt));
  const duplicateUnusedKeyIds = (() => {
    const byName = new Map<string, typeof activeKeys>();
    for (const k of activeKeys) {
      const keyName = `${k.label.trim().toLowerCase()}::${k.assistantName.trim().toLowerCase()}`;
      const list = byName.get(keyName) || [];
      list.push(k);
      byName.set(keyName, list);
    }
    const dups = new Set<string>();
    for (const list of byName.values()) {
      if (list.length <= 1) continue;
      const sorted = list.slice().sort((a, b) => {
        const aScore = a.lastUsedAt ? Date.parse(a.lastUsedAt) : Date.parse(a.createdAt);
        const bScore = b.lastUsedAt ? Date.parse(b.lastUsedAt) : Date.parse(b.createdAt);
        return bScore - aScore;
      });
      for (let i = 1; i < sorted.length; i += 1) {
        if (!sorted[i].lastUsedAt) dups.add(sorted[i].id);
      }
    }
    return dups;
  })();

  const handleCopy = async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(tag);
      setTimeout(() => setCopiedId((prev) => (prev === tag ? null : prev)), 2500);
    } catch {
      setError('Não foi possível copiar automaticamente. Selecione o texto e copie.');
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const scopes: McpScope[] = ['read'];
      if (scopeSchedule) scopes.push('schedule');
      if (scopePublishNow) scopes.push('publish_now');

      const res = await apiRequest<{
        secretKey: string;
        key: PublicMcpKey;
        dashboard: DashboardSnapshot;
      }>('/api/mcp/keys', {
        method: 'POST',
        body: JSON.stringify({
          label: label.trim() || 'Chave Muse',
          assistantName: assistantName.trim() || 'Muse',
          scopes,
          requireConfirmPublish,
          requireConfirmBatchDelete,
          allowAdsActions,
        }),
      });
      setNewSecret(res.secretKey);
      setTestSecretInput(res.secretKey);
      onUpdate(res.dashboard);
      setNotice('Chave MCP gerada. Copie agora — ela é exibida uma única vez.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar chave MCP.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleKeyScope = async (key: PublicMcpKey, targetScope: McpScope) => {
    if (targetScope === 'read') return;
    setError('');
    setBusy(true);
    try {
      const exists = key.scopes.includes(targetScope);
      const nextScopes: McpScope[] = exists
        ? key.scopes.filter((s) => s !== targetScope)
        : [...key.scopes, targetScope];
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/mcp/keys/${key.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ scopes: nextScopes }),
      });
      onUpdate(res.dashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar permissões da chave.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/mcp/keys/${keyId}`, {
        method: 'DELETE',
      });
      onUpdate(res.dashboard);
      setNotice('Chave MCP revogada imediatamente. Assistentes com ela perderam acesso na hora.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao revogar chave MCP.');
    } finally {
      setBusy(false);
    }
  };

  const handleCleanupDuplicateKeys = async () => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{ revokedCount: number; dashboard: DashboardSnapshot }>(
        '/api/mcp/keys/cleanup-duplicates',
        { method: 'POST' },
      );
      onUpdate(res.dashboard);
      setNotice(
        res.revokedCount > 0
          ? `${res.revokedCount} chave(s) MCP duplicada(s) sem uso revogada(s).`
          : 'Nenhuma chave duplicada sem uso encontrada.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao limpar chaves duplicadas.');
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async () => {
    setError('');
    setTestReport(null);
    setBusy(true);
    const t0 = performance.now();
    try {
      const serverCheck = await apiRequest<{
        ok: boolean;
        endpointUrl: string;
        toolsCount: number;
        hasActiveKey: boolean;
      }>('/api/mcp/test-connection', { method: 'POST' });

      const bearerToTest = (testSecretInput || newSecret || '').trim();
      if (bearerToTest.startsWith('avtx_mcp_')) {
        const initRes = await fetch('/api/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bearerToTest}`,
            'X-Assistant-Name': 'Teste Painel Avatix',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              clientInfo: { name: 'Teste Painel Avatix', version: '1.0.0' },
            },
          }),
        });
        if (!initRes.ok) {
          const errJson = (await initRes.json().catch(() => ({}))) as { error?: { message?: string } };
          throw new Error(errJson.error?.message || `Falha na autenticação MCP (HTTP ${initRes.status}).`);
        }

        const listRes = await fetch('/api/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bearerToTest}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
        });
        const listJson = (await listRes.json()) as {
          result?: { tools?: Array<{ name: string }> };
        };

        const usageRes = await fetch('/api/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bearerToTest}`,
            'X-Assistant-Name': 'Teste Painel Avatix',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'uso_plano', arguments: {} },
          }),
        });
        const usageJson = (await usageRes.json()) as {
          result?: { structuredContent?: { plan?: { name?: string } }; isError?: boolean };
        };

        await onRefreshDashboard();
        const elapsed = Math.round(performance.now() - t0);
        setTestReport({
          ok: !usageJson.result?.isError,
          endpointUrl: originEndpoint,
          toolsCount: listJson.result?.tools?.length ?? serverCheck.toolsCount,
          liveRpcTested: true,
          livePlanName: usageJson.result?.structuredContent?.plan?.name,
          latencyMs: elapsed,
          message: `Handshake JSON-RPC 2.0 concluído em ${elapsed} ms. Ferramentas descobertas e auditoria gravada.`,
        });
      } else {
        const elapsed = Math.round(performance.now() - t0);
        setTestReport({
          ok: true,
          endpointUrl: originEndpoint,
          toolsCount: serverCheck.toolsCount,
          liveRpcTested: false,
          latencyMs: elapsed,
          message: serverCheck.hasActiveKey
            ? 'Servidor MCP online. Cole ou gere uma chave acima se quiser executar um handshake autenticado ao vivo.'
            : 'Servidor MCP online e pronto. Gere sua primeira chave abaixo para conectar o Muse.',
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao testar conexão MCP.');
    } finally {
      setBusy(false);
    }
  };

  const museConfigJson = JSON.stringify(
    {
      mcpServers: {
        'avatix-post': {
          url: originEndpoint,
          headers: {
            Authorization: `Bearer ${newSecret || 'SUA_CHAVE_MCP_AQUI'}`,
          },
        },
      },
    },
    null,
    2,
  );

  return (
    <div className="space-y-6">
      {/* Honest Approval & Scope Banner */}
      <section className="rounded-2xl border border-[#D8CEF0] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold text-[#5B21B6]">
              Configurações &rarr; Assistentes de IA (MCP)
            </p>
            <h2 className="mt-1 text-2xl font-extrabold text-[#140B24]">
              Conecte o Muse e outros assistentes ao Avatix Post
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#584E6E]">
              Você vincula suas redes sociais uma vez aqui no aplicativo. Depois, pelo protocolo oficial
              MCP (Model Context Protocol), o assistente envia mídias, agenda posts em lote, consulta a fila,
              pausa ou confere o histórico usando exatamente os limites do seu plano.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenDocs}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[#E4DFEE] bg-[#F4F2F8] px-4 py-2 text-sm font-semibold text-[#5B21B6] hover:bg-[#EAE4F5] whitespace-nowrap shrink-0"
          >
            Ver guia público (/mcp)
            <ExternalLink className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          <p>
            <strong>Aviso importante:</strong> o servidor MCP só agenda e gerencia contas que já estão
            vinculadas e aprovadas na sua conta Avatix Post. Ele <strong>nunca</strong> pula aprovações de
            aplicativo da Meta, TikTok, Google ou LinkedIn, nem exibe senhas ou tokens OAuth.
          </p>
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

      {/* Step-by-step Connection & Sandbox Test */}
      <section className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6 lg:col-span-7">
          <h3 className="flex items-center gap-2 text-lg font-bold text-[#140B24]">
            <Bot className="h-5 w-5 text-[#5B21B6]" />
            Como conectar no Muse (3 passos)
          </h3>

          <ol className="mt-4 space-y-3 text-sm text-[#1B1429]">
            <li className="flex items-start gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#5B21B6] font-mono text-xs font-bold text-white">
                1
              </span>
              <div>
                <strong>Gere uma chave MCP exclusiva</strong> no formulário ao lado e escolha as
                permissões (publicação imediata vem desligada por padrão).
              </div>
            </li>
            <li className="flex items-start gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#5B21B6] font-mono text-xs font-bold text-white">
                2
              </span>
              <div>
                <strong>Copie o endereço oficial do servidor MCP:</strong>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <code className="rounded-lg bg-[#F4F2F8] px-3 py-1.5 font-mono text-xs text-[#140B24]">
                    {originEndpoint}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy(originEndpoint, 'endpoint')}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#E4DFEE] px-2.5 text-xs font-semibold text-[#5B21B6] hover:bg-[#F4F2F8]"
                  >
                    {copiedId === 'endpoint' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedId === 'endpoint' ? 'Copiado' : 'Copiar URL'}
                  </button>
                </div>
              </div>
            </li>
            <li className="flex items-start gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#5B21B6] font-mono text-xs font-bold text-white">
                3
              </span>
              <div className="w-full min-w-0">
                <strong>Adicione no Muse ou cliente MCP compatível</strong> usando Bearer Token:
                <div className="relative mt-2">
                  <pre className="overflow-x-auto rounded-xl bg-[#140B24] p-3.5 font-mono text-xs text-[#E4DFEE]">
                    {museConfigJson}
                  </pre>
                  <button
                    type="button"
                    onClick={() => void handleCopy(museConfigJson, 'json')}
                    className="mt-2 inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#E4DFEE] px-3 text-xs font-semibold text-[#140B24] hover:bg-[#F4F2F8]"
                  >
                    {copiedId === 'json' ? <Check className="h-3.5 w-3.5 text-[#15803D]" /> : <Copy className="h-3.5 w-3.5 text-[#5B21B6]" />}
                    {copiedId === 'json' ? 'Configuração copiada' : 'Copiar configuração JSON'}
                  </button>
                </div>
              </div>
            </li>
          </ol>

          {/* Connection Test */}
          <div className="mt-6 border-t border-[#E4DFEE] pt-5">
            <h4 className="text-sm font-bold text-[#140B24]">Testar conexão MCP</h4>
            <p className="mt-1 text-xs text-[#584E6E]">
              Execute um teste real de handshake e ferramentas disponíveis no servidor MCP.
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleTestConnection()}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#A3E635] px-4 py-2 text-xs font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5" />
                Testar conexão
              </button>
            </div>

            <div className="mt-3">
              <label htmlFor="mcp-test-secret" className="block text-xs font-medium text-[#584E6E]">
                Chave MCP opcional para testar handshake autenticado ao vivo:
              </label>
              <input
                id="mcp-test-secret"
                type="password"
                value={testSecretInput}
                onChange={(e) => setTestSecretInput(e.target.value)}
                placeholder="Cole avtx_mcp_... (opcional)"
                className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 font-mono text-xs text-[#140B24] focus:border-[#5B21B6] focus:outline-none"
              />
            </div>

            {testReport && (
              <div className="mt-3 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] p-3.5 text-xs text-[#14532D]">
                <p className="font-bold">
                  {testReport.liveRpcTested
                    ? `Conexão MCP autenticada OK (${testReport.toolsCount} ferramentas disponíveis)`
                    : `Servidor MCP respondendo (${testReport.toolsCount} ferramentas)`}
                </p>
                <p className="mt-1">{testReport.message}</p>
                {testReport.livePlanName && (
                  <p className="mt-1 font-mono">Plano validado via RPC: {testReport.livePlanName}</p>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Create New Key Form */}
        <div className="rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6 lg:col-span-5">
          <h3 className="flex items-center gap-2 text-lg font-bold text-[#140B24]">
            <KeyRound className="h-5 w-5 text-[#5B21B6]" />
            Gerar nova chave MCP
          </h3>
          <p className="mt-1 text-xs text-[#584E6E]">
            A chave completa aparece uma única vez e é salva com hash criptográfico SHA-256 no servidor.
          </p>

          <form onSubmit={(e) => void handleCreateKey(e)} className="mt-4 space-y-4">
            <div>
              <label htmlFor="mcp-key-label" className="block text-xs font-semibold text-[#140B24]">
                Nome da chave
              </label>
              <input
                id="mcp-key-label"
                type="text"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Ex: Muse - Notebook"
                className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2.5 text-sm text-[#140B24] focus:border-[#5B21B6] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="mcp-assistant-name" className="block text-xs font-semibold text-[#140B24]">
                Nome do assistente
              </label>
              <input
                id="mcp-assistant-name"
                type="text"
                required
                value={assistantName}
                onChange={(e) => setAssistantName(e.target.value)}
                placeholder="Muse"
                className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2.5 text-sm text-[#140B24] focus:border-[#5B21B6] focus:outline-none"
              />
            </div>

            <fieldset className="space-y-2.5 border-t border-[#E4DFEE] pt-3">
              <legend className="text-xs font-bold text-[#140B24]">Escopos permitidos</legend>
              <label className="flex items-start gap-2.5 text-xs text-[#584E6E]">
                <input type="checkbox" checked disabled className="mt-0.5 accent-[#5B21B6]" />
                <span>
                  <strong className="text-[#140B24]">Leitura</strong> — listar contas, fila, histórico e uso do plano (sempre ativo).
                </span>
              </label>
              <label className="flex items-start gap-2.5 text-xs text-[#584E6E]">
                <input
                  type="checkbox"
                  checked={scopeSchedule}
                  onChange={(e) => setScopeSchedule(e.target.checked)}
                  className="mt-0.5 accent-[#5B21B6]"
                />
                <span>
                  <strong className="text-[#140B24]">Agendamento</strong> — subir mídia, importar Drive, agendar (individual/lote), pausar, retomar, cancelar e duplicar.
                </span>
              </label>
              <label className="flex items-start gap-2.5 text-xs text-[#584E6E]">
                <input
                  type="checkbox"
                  checked={scopePublishNow}
                  onChange={(e) => setScopePublishNow(e.target.checked)}
                  className="mt-0.5 accent-[#5B21B6]"
                />
                <span>
                  <strong className="text-[#140B24]">Publicação imediata</strong> (desligada por padrão) — permite disparar publicação na hora sem aguardar o horário agendado.
                </span>
              </label>
            </fieldset>

            <fieldset className="space-y-2.5 border-t border-[#E4DFEE] pt-3">
              <legend className="text-xs font-bold text-[#140B24]">Travas de confirmação</legend>
              <label className="flex items-start gap-2.5 text-xs text-[#584E6E]">
                <input
                  type="checkbox"
                  checked={requireConfirmPublish}
                  onChange={(e) => setRequireConfirmPublish(e.target.checked)}
                  className="mt-0.5 accent-[#5B21B6]"
                />
                <span>Exigir confirmação explícita para publicar imediatamente</span>
              </label>
              <label className="flex items-start gap-2.5 text-xs text-[#584E6E]">
                <input
                  type="checkbox"
                  checked={requireConfirmBatchDelete}
                  onChange={(e) => setRequireConfirmBatchDelete(e.target.checked)}
                  className="mt-0.5 accent-[#5B21B6]"
                />
                <span>Exigir confirmação explícita antes de cancelar posts em lote</span>
              </label>
              <label className="flex items-start gap-2.5 text-xs text-[#584E6E]">
                <input
                  type="checkbox"
                  checked={allowAdsActions}
                  onChange={(e) => setAllowAdsActions(e.target.checked)}
                  className="mt-0.5 accent-[#5B21B6]"
                />
                <span>
                  <strong className="text-[#140B24]">Permitir ações de anúncios via MCP</strong> (desligado por padrão — mesmo ligado, exige confirmação explícita do dono)
                </span>
              </label>
            </fieldset>

            <button
              type="submit"
              disabled={busy}
              className="min-h-[46px] w-full rounded-xl bg-[#5B21B6] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#4C1D95] disabled:opacity-60"
            >
              Gerar chave MCP
            </button>
          </form>

          {newSecret && (
            <div className="mt-4 rounded-xl border-2 border-[#5B21B6] bg-[#F4F2F8] p-4">
              <p className="text-xs font-bold text-[#5B21B6]">
                Copie sua chave agora (exibida uma única vez):
              </p>
              <p className="mt-1.5 break-all rounded-lg bg-white p-2.5 font-mono text-xs text-[#140B24] border border-[#E4DFEE]">
                {newSecret}
              </p>
              <button
                type="button"
                onClick={() => void handleCopy(newSecret, 'newsecret')}
                className="mt-2.5 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#A3E635] px-3.5 text-xs font-bold text-[#140B24] hover:bg-[#84CC16]"
              >
                {copiedId === 'newsecret' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedId === 'newsecret' ? 'Chave copiada!' : 'Copiar chave MCP'}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Active & Revoked Keys List */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-lg font-bold text-[#140B24]">
            <ShieldCheck className="h-5 w-5 text-[#15803D]" />
            Chaves MCP emitidas ({activeKeys.length} ativa{activeKeys.length === 1 ? '' : 's'})
          </h3>
          <p className="text-xs text-[#584E6E]">
            Revogue qualquer chave imediatamente se trocar de assistente ou computador.
          </p>
        </div>

        {duplicateUnusedKeyIds.size > 0 && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950">
            <p>
              Detectamos <strong>{duplicateUnusedKeyIds.size}</strong> chave(s) MCP duplicada(s) com o
              mesmo nome e sem uso. Recomendamos revogar as excedentes por segurança.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCleanupDuplicateKeys()}
              className="min-h-[36px] rounded-lg bg-[#5B21B6] px-3 text-xs font-bold text-white hover:bg-[#4C1D95] disabled:opacity-60"
            >
              Revogar duplicadas sem uso
            </button>
          </div>
        )}

        {dashboard.mcpKeys.length === 0 ? (
          <p className="mt-4 text-sm text-[#584E6E]">
            Nenhuma chave gerada ainda. Crie sua primeira chave MCP acima para conectar o Muse.
          </p>
        ) : (
          <div className="mt-4 divide-y divide-[#E4DFEE]">
            {activeKeys.map((k) => (
              <div key={k.id} className="flex flex-wrap items-center justify-between gap-4 py-3.5">
                <div className="min-w-0">
                  <p className="font-semibold text-[#140B24]">
                    {k.label}{' '}
                    <span className="font-normal text-xs text-[#584E6E]">({k.assistantName})</span>
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-[#584E6E] tabular-nums">
                    Prefixo: {k.keyPrefix} · Criada em {formatDateTimePtBr(k.createdAt)}
                    {k.lastUsedAt ? ` · Último uso: ${formatDateTimePtBr(k.lastUsedAt)}` : ' · Ainda não usada'}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-3 text-xs text-[#584E6E]">
                    <span className="font-semibold text-[#140B24]">Escopos:</span>
                    <span>Leitura</span>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={k.scopes.includes('schedule')}
                        disabled={busy}
                        onChange={() => void handleToggleKeyScope(k, 'schedule')}
                        className="accent-[#5B21B6]"
                      />
                      Agendamento
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={k.scopes.includes('publish_now')}
                        disabled={busy}
                        onChange={() => void handleToggleKeyScope(k, 'publish_now')}
                        className="accent-[#5B21B6]"
                      />
                      Publicação imediata
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(k.allowAdsActions)}
                        disabled={busy}
                        onChange={async () => {
                          setError('');
                          setBusy(true);
                          try {
                            const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/mcp/keys/${k.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ allowAdsActions: !k.allowAdsActions }),
                            });
                            onUpdate(res.dashboard);
                            setNotice(
                              !k.allowAdsActions
                                ? 'Ações de anúncios liberadas nesta chave (ainda exigem confirmadoPeloDono: true).'
                                : 'Ações de anúncios desativadas nesta chave (somente leitura).',
                            );
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Erro ao atualizar permissão.');
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="accent-[#5B21B6]"
                      />
                      Ações de anúncios
                    </label>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRevokeKey(k.id)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-200 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Revogar chave
                </button>
              </div>
            ))}

            {revokedKeys.map((k) => (
              <div key={k.id} className="flex flex-wrap items-center justify-between gap-4 py-3 text-xs text-[#584E6E] opacity-75">
                <div>
                  <p className="font-semibold line-through">{k.label}</p>
                  <p className="font-mono tabular-nums">
                    {k.keyPrefix} · Revogada em {k.revokedAt ? formatDateTimePtBr(k.revokedAt) : ''}
                  </p>
                </div>
                <span className="font-semibold text-red-700">Revogada</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Assistant Audit Log */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6">
        <h3 className="text-lg font-bold text-[#140B24]">Auditoria recente de assistentes (MCP)</h3>
        <p className="mt-1 text-xs text-[#584E6E]">
          Toda chamada feita via MCP fica registrada com horário (America/Sao_Paulo), assistente, conta, mídia e resultado.
        </p>

        {dashboard.mcpLogs.length === 0 ? (
          <p className="mt-4 text-sm text-[#584E6E]">
            Nenhuma ação via assistente registrada ainda. Execute &ldquo;Testar conexão&rdquo; ou conecte o Muse.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead>
                <tr className="border-b border-[#E4DFEE] text-[#584E6E]">
                  <th className="py-2.5 pr-3 font-semibold">Data / Hora</th>
                  <th className="py-2.5 pr-3 font-semibold">Assistente</th>
                  <th className="py-2.5 pr-3 font-semibold">Ferramenta</th>
                  <th className="py-2.5 pr-3 font-semibold">Conta / Mídia</th>
                  <th className="py-2.5 pr-3 font-semibold">Resultado</th>
                  <th className="py-2.5 font-semibold">Detalhe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4DFEE]">
                {dashboard.mcpLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#FAFAFA]">
                    <td className="py-2.5 pr-3 font-mono text-[#584E6E] tabular-nums whitespace-nowrap">
                      {formatDateTimePtBr(log.createdAt)}
                    </td>
                    <td className="py-2.5 pr-3 font-medium text-[#140B24]">
                      {log.assistantName}
                      <span className="block text-[11px] text-[#584E6E]">{log.keyLabel}</span>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[#5B21B6]">{log.toolName}</td>
                    <td className="py-2.5 pr-3 text-[#584E6E]">
                      {[log.accountSummary, log.mediaSummary].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="py-2.5 pr-3 font-semibold">
                      {log.status === 'success' && <span className="text-[#15803D]">Sucesso</span>}
                      {log.status === 'blocked' && <span className="text-amber-700">Bloqueado</span>}
                      {log.status === 'error' && <span className="text-red-700">Erro</span>}
                    </td>
                    <td className="py-2.5 text-[#1B1429]">{log.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
