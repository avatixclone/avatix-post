import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Pause,
  Play,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import {
  PROVIDER_META,
  type DashboardSnapshot,
  type PostResult,
  type PostStatus,
  type PublicPost,
  type TikTokDirectPostConfig,
} from '../../types';
import {
  apiRequest,
  formatDateTimePtBr,
  formatTimeOnlyPtBr,
  fromSaoPauloDateTimeLocal,
  toSaoPauloDateTimeLocal,
} from '../../lib/api';
import { formatSpDayKey, formatSpDayLabel } from '../../lib/accountGroups';
import { AccountBadge, formatAccountTypeLabel } from '../AccountBadge';
import { buildNetworkCaptionPreview, validateAndNormalizeHashtags } from '../../lib/captionUtils';
import { TikTokConfirmModal } from '../TikTokConfirmModal';

interface QueueTabProps {
  dashboard: DashboardSnapshot;
  onUpdate: (snap: DashboardSnapshot) => void;
  onGoToAccounts?: () => void;
}

const STATUS_LABELS: Record<PostStatus, { label: string; color: string }> = {
  draft: { label: 'Rascunho', color: 'text-[#584E6E]' },
  scheduled: { label: 'Agendado', color: 'text-[#5B21B6]' },
  paused: { label: 'Pausado', color: 'text-amber-700' },
  publishing: { label: 'Publicando', color: 'text-[#5B21B6]' },
  published: { label: 'Publicado', color: 'text-[#15803D]' },
  partial: { label: 'Parcial', color: 'text-amber-700' },
  failed: { label: 'Erro', color: 'text-red-700' },
};

const TIKTOK_PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Público',
  MUTUAL_FOLLOW_FRIENDS: 'Amigos mútuos',
  FOLLOWER_OF_CREATOR: 'Seguidores',
  SELF_ONLY: 'Somente eu (privado)',
};

export const QueueTab: React.FC<QueueTabProps> = ({ dashboard, onUpdate, onGoToAccounts }) => {
  const [filter, setFilter] = useState<'all' | 'scheduled' | 'published' | 'failed'>('all');
  const [viewMode, setViewMode] = useState<'grouped' | 'timeline'>('timeline');
  const [editingPost, setEditingPost] = useState<PublicPost | null>(null);
  const [editCaption, setEditCaption] = useState('');
  const [editHashtags, setEditHashtags] = useState('');
  const [editNetworkCaptions, setEditNetworkCaptions] = useState<Record<string, string>>({});
  const [editScheduledAt, setEditScheduledAt] = useState('');
  const [editAi, setEditAi] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [retryingKey, setRetryingKey] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [tiktokConfirmPost, setTikTokConfirmPost] = useState<{
    post: PublicPost;
    accountId: string;
  } | null>(null);

  const filtered = dashboard.posts.filter((p) => {
    if (filter === 'all') return true;
    if (filter === 'scheduled') return p.status === 'scheduled' || p.status === 'paused' || p.status === 'draft' || p.status === 'publishing';
    if (filter === 'failed') return p.status === 'failed' || p.status === 'partial' || Boolean(p.blockedByPermission);
    return p.status === filter;
  });

  const openEdit = (post: PublicPost) => {
    if (post.status === 'published') return;
    setEditingPost(post);
    setEditCaption(post.baseCaption);
    setEditHashtags((post.hashtags || []).join(' '));
    setEditNetworkCaptions({ ...post.networkCaptions });
    setEditScheduledAt(toSaoPauloDateTimeLocal(post.scheduledAt));
    setEditAi(post.aiGenerated);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPost) return;
    setError('');
    setBusyId(editingPost.id);
    try {
      const tagCheck = validateAndNormalizeHashtags(editHashtags);
      const res = await apiRequest<{ hashtagWarnings?: string[]; dashboard: DashboardSnapshot }>(`/api/posts/${editingPost.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          baseCaption: editCaption,
          hashtags: tagCheck.normalized,
          networkCaptions: editNetworkCaptions,
          scheduledAt: fromSaoPauloDateTimeLocal(editScheduledAt),
          aiGenerated: editAi,
        }),
      });
      onUpdate(res.dashboard);
      setEditingPost(null);
      const warnSuffix =
        res.hashtagWarnings && res.hashtagWarnings.length > 0
          ? ` ${res.hashtagWarnings.join(' ')}`
          : '';
      setNotice(`Alterações salvas (horário de Brasília).${warnSuffix}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar post.');
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePause = async (post: PublicPost) => {
    setError('');
    setBusyId(post.id);
    try {
      const nextStatus = post.status === 'paused' ? 'scheduled' : 'paused';
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/posts/${post.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      onUpdate(res.dashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (postId: string) => {
    setError('');
    setBusyId(postId);
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/posts/${postId}/duplicate`, {
        method: 'POST',
      });
      onUpdate(res.dashboard);
      setNotice('Post duplicado para o dia seguinte.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao duplicar.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (postId: string) => {
    setError('');
    setBusyId(postId);
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/posts/${postId}`, {
        method: 'DELETE',
      });
      onUpdate(res.dashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir.');
    } finally {
      setBusyId(null);
    }
  };

  const executePublishNow = async (
    post: PublicPost,
    simulateError: boolean,
    tiktokConfig?: TikTokDirectPostConfig,
  ) => {
    setError('');
    setNotice('');
    setBusyId(post.id);
    try {
      const res = await apiRequest<{ post: PublicPost; dashboard: DashboardSnapshot }>(
        `/api/posts/${post.id}/publish-now`,
        {
          method: 'POST',
          body: JSON.stringify({
            simulateError,
            ...(tiktokConfig ? { tiktokConfig } : {}),
          }),
        },
      );
      onUpdate(res.dashboard);
      if (simulateError) {
        setNotice('Erro simulado executado: o post e o arquivo original foram preservados.');
      } else if (res.post.status === 'published') {
        const hasRestrictedTikTok = res.post.results.some(
          (r) => r.provider === 'tiktok' && (r.tiktokStatus === 'private_restricted' || r.tiktokStatus === 'draft_sent' || r.tiktokStatus === 'publishing'),
        );
        setNotice(
          hasRestrictedTikTok
            ? 'Envio concluído! Confira o status individual do TikTok (rascunho, processando ou privado/restrito).'
            : 'Todas as redes publicaram! O arquivo original criptografado foi excluído e apenas a miniatura permaneceu.',
        );
      } else if (res.post.status === 'partial') {
        const okCount = res.post.results.filter((r) => r.status === 'published').length;
        setNotice(
          `Sucesso parcial (${okCount}/${res.post.results.length} redes publicadas). A mídia original foi preservada para nova tentativa nas redes com erro.`,
        );
      } else {
        setError(res.post.lastError || 'Falha ao publicar nas redes selecionadas.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao disparar publicação.');
    } finally {
      setBusyId(null);
    }
  };

  const handlePublishNow = async (post: PublicPost, simulateError: boolean) => {
    if (!simulateError) {
      const ttAcc = dashboard.accounts.find(
        (a) =>
          post.accountIds.includes(a.id) &&
          a.provider === 'tiktok' &&
          a.mode === 'oauth',
      );
      const alreadyConfirmed = Boolean(
        post.tiktokConfig?.mode === 'upload_draft' ||
          (post.tiktokConfig?.confirmedByOwner && post.tiktokConfig?.privacyLevel),
      );
      if (ttAcc && !alreadyConfirmed) {
        setTikTokConfirmPost({ post, accountId: ttAcc.id });
        return;
      }
    }
    await executePublishNow(post, simulateError);
  };

  const handleRetryNetwork = async (postId: string, accountId?: string) => {
    setError('');
    setNotice('');
    const lockKey = `${postId}:${accountId || 'all'}`;
    setRetryingKey(lockKey);
    try {
      const res = await apiRequest<{ post: PublicPost; dashboard: DashboardSnapshot }>(
        `/api/posts/${postId}/retry`,
        {
          method: 'POST',
          body: JSON.stringify(accountId ? { accountId } : {}),
        },
      );
      onUpdate(res.dashboard);
      if (res.post.status === 'published') {
        setNotice('Rede(s) restante(s) publicada(s)! Agora todas as contas foram concluídas e o arquivo original foi removido.');
      } else if (res.post.status === 'partial') {
        const okCount = res.post.results.filter((r) => r.status === 'published').length;
        setNotice(
          `Nova tentativa executada sem duplicar redes já publicadas (${okCount}/${res.post.results.length} concluídas). Arquivo original preservado.`,
        );
      } else {
        setError(res.post.lastError || 'A tentativa falhou novamente; arquivo original preservado.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao tentar novamente.');
    } finally {
      setRetryingKey(null);
    }
  };

  const handleDiscardOriginal = async (postId: string) => {
    setError('');
    setNotice('');
    setBusyId(postId);
    try {
      const res = await apiRequest<{ ok: boolean; dashboard: DashboardSnapshot }>(
        `/api/posts/${postId}/discard-media`,
        { method: 'POST' },
      );
      onUpdate(res.dashboard);
      setNotice('Arquivo original descartado manualmente; publicações já concluídas permanecem registradas.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao descartar mídia original.');
    } finally {
      setBusyId(null);
    }
  };

  const accountById = new Map(dashboard.accounts.map((a) => [a.id, a]));

  const buildNetworkRows = (post: PublicPost): PostResult[] => {
    const byAcc = new Map<string, PostResult>((post.results || []).map((r) => [r.accountId, r]));
    const rows: PostResult[] = [];
    for (const accId of post.accountIds) {
      const existing = byAcc.get(accId);
      const acc = accountById.get(accId);
      if (existing) {
        rows.push({
          ...existing,
          displayName: existing.displayName || acc?.displayName,
          avatarUrl: existing.avatarUrl || acc?.avatarUrl,
          accountType: existing.accountType || acc?.accountType,
        });
      } else if (acc) {
        rows.push({
          accountId: acc.id,
          provider: acc.provider,
          handle: acc.handle,
          displayName: acc.displayName,
          avatarUrl: acc.avatarUrl,
          accountType: acc.accountType,
          mode: acc.mode,
          status: post.status === 'publishing' ? 'publishing' : 'pending',
        });
      }
    }
    for (const r of post.results || []) {
      if (!post.accountIds.includes(r.accountId)) rows.push(r);
    }
    return rows;
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#140B24]">Fila e histórico de publicações</h2>
          <p className="text-sm text-[#584E6E]">
            Cada rede publica de forma independente: falhas isoladas não bloqueiam outras redes e permitem
            nova tentativa sem duplicação.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-xl bg-[#F4F2F8] p-1">
            <button
              type="button"
              onClick={() => setViewMode('grouped')}
              className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                viewMode === 'grouped'
                  ? 'bg-white text-[#140B24] shadow-sm'
                  : 'text-[#584E6E] hover:text-[#140B24]'
              }`}
            >
              Por cliente e dia
            </button>
            <button
              type="button"
              onClick={() => setViewMode('timeline')}
              className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                viewMode === 'timeline'
                  ? 'bg-white text-[#140B24] shadow-sm'
                  : 'text-[#584E6E] hover:text-[#140B24]'
              }`}
            >
              Linha do tempo
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[#F4F2F8] p-1">
            {[
              { id: 'all', label: 'Todos' },
              { id: 'scheduled', label: 'Agendados' },
              { id: 'published', label: 'Publicados' },
              { id: 'failed', label: 'Erros' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id as typeof filter)}
                className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  filter === tab.id
                    ? 'bg-white text-[#140B24] shadow-sm'
                    : 'text-[#584E6E] hover:text-[#140B24]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Auto-scheduler telemetry bar */}
      {dashboard.scheduler && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D8CEF0] bg-[#F4F2F8] px-4 py-2.5 text-xs text-[#584E6E]">
          <div className="flex flex-wrap items-center gap-2">
            <Clock className="h-3.5 w-3.5 text-[#5B21B6]" />
            <span className="font-semibold text-[#140B24]">Agendador automático (Brasília):</span>
            <span className="font-mono tabular-nums">
              próxima execução às {formatTimeOnlyPtBr(dashboard.scheduler.nextRunAt)}
            </span>
            <span className="text-[#C9BEE0]" aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {dashboard.scheduler.lastRunAt
                ? `última às ${formatTimeOnlyPtBr(dashboard.scheduler.lastRunAt)}`
                : 'iniciando'}
            </span>
          </div>
          {dashboard.scheduler.dueOverdueCount > 0 ? (
            <span className="font-semibold text-amber-800">
              {dashboard.scheduler.dueOverdueCount} post(s) vencido(s) aguardando disparo
            </span>
          ) : (
            <span className="font-mono text-[#15803D]">
              {dashboard.scheduler.pendingScheduledCount} agendado(s) na fila
            </span>
          )}
        </div>
      )}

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

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-[#E4DFEE] bg-white p-10 text-center">
          <p className="text-base font-semibold text-[#140B24]">Nenhum post nesta visualização.</p>
          <p className="mt-1 text-sm text-[#584E6E]">
            Agende suas mídias na aba Calendário para acompanhá-las aqui.
          </p>
        </div>
      ) : (() => {
        const renderPostCard = (post: PublicPost) => {
            const st = STATUS_LABELS[post.status] || STATUS_LABELS.scheduled;
            const isBusy = busyId === post.id;
            const rows = buildNetworkRows(post);
            const publishedCount = rows.filter((r) => r.status === 'published').length;
            const failedRows = rows.filter((r) => r.status === 'failed');
            const overdueMin = Math.floor((Date.now() - Date.parse(post.scheduledAt)) / 60_000);
            const isOverdueWaiting =
              !post.deadLetter &&
              ((post.status === 'scheduled' && post.accountIds.length > 0 && overdueMin >= 2) ||
                ((post.status === 'partial' || post.status === 'failed') &&
                  Boolean(post.nextRetryAt) &&
                  Date.parse(post.nextRetryAt || '') <= Date.now()));
            const publishedBeforeScheduled =
              post.status === 'published' &&
              post.publishedAt &&
              Math.abs(Date.parse(post.publishedAt) - Date.parse(post.scheduledAt)) >= 60_000;

            return (
              <article
                key={post.id}
                className="overflow-hidden rounded-2xl border border-[#E4DFEE] bg-white p-4 sm:p-5"
              >
                <div className="flex flex-col gap-4 sm:flex-row">
                  <div className="relative h-28 w-full shrink-0 overflow-hidden rounded-xl bg-[#140B24] sm:h-28 sm:w-36">
                    {post.media?.thumbUrl ? (
                      <img
                        src={post.media.thumbUrl}
                        alt={post.media.filename}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full flex-col items-center justify-center px-2 text-center text-[11px] text-white/80">
                        <span className="font-mono font-bold text-[#A3E635]">MÍDIA</span>
                        <span className="mt-1 line-clamp-2 break-all text-white/75">
                          {post.media?.filename || post.mediaId}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                        <span className={post.blockedByPermission ? 'text-red-700' : st.color}>
                          {post.blockedByPermission
                            ? 'Bloqueado (permissão)'
                            : post.status === 'partial'
                              ? `Parcial (${publishedCount}/${rows.length})`
                              : post.deadLetter
                                ? 'Erro definitivo'
                                : st.label}
                        </span>
                        <span className="text-[#C9BEE0]" aria-hidden="true">·</span>
                        <span className="font-mono text-[#584E6E] tabular-nums">
                          {post.status === 'published' && post.publishedAt
                            ? `Publicado em ${formatDateTimePtBr(post.publishedAt)}`
                            : formatDateTimePtBr(post.scheduledAt)}
                        </span>
                        {publishedBeforeScheduled && (
                          <span className="font-mono text-[11px] font-normal text-[#584E6E] tabular-nums">
                            (agendado: {formatDateTimePtBr(post.scheduledAt)})
                          </span>
                        )}
                        {post.aiGenerated && (
                          <>
                            <span className="text-[#C9BEE0]" aria-hidden="true">·</span>
                            <span className="text-[#5B21B6]">Declaração de IA</span>
                          </>
                        )}
                      </div>

                      {post.media && (
                        <span className="font-mono text-xs text-[#584E6E]">
                          {post.media.hasOriginalFile
                            ? post.status === 'partial'
                              ? 'Original preservado para rede pendente'
                              : 'Original criptografado aguardando'
                            : 'Original excluído · só miniatura mantida'}
                        </span>
                      )}
                    </div>

                    <p className="mt-2 line-clamp-2 text-sm text-[#1B1429]">
                      {post.baseCaption || <em className="text-[#584E6E]">Sem legenda definida</em>}
                    </p>

                    {post.tiktokConfig && (
                      <div className="mt-2.5 rounded-xl border border-[#D8CEF0] bg-[#FAFAFA] px-3 py-2 text-[11px] text-[#584E6E]">
                        <span className="font-bold text-[#140B24]">
                          TikTok ({post.tiktokConfig.mode === 'direct_post' ? 'Direct Post' : 'Rascunho'}):
                        </span>{' '}
                        {post.tiktokConfig.mode === 'direct_post' ? (
                          <>
                            <span>
                              Privacidade:{' '}
                              <strong className="text-[#140B24]">
                                {TIKTOK_PRIVACY_LABELS[post.tiktokConfig.privacyLevel] ||
                                  post.tiktokConfig.privacyLevel ||
                                  'Não definida'}
                              </strong>
                            </span>
                            {' · '}
                            <span>
                              Interações: Comentários {post.tiktokConfig.disableComment ? 'não' : 'sim'}, Dueto{' '}
                              {post.tiktokConfig.disableDuet ? 'não' : 'sim'}, Costura{' '}
                              {post.tiktokConfig.disableStitch ? 'não' : 'sim'}
                            </span>
                            {' · '}
                            <span>
                              Comercial:{' '}
                              <strong className="text-[#140B24]">
                                {post.tiktokConfig.brandOrganicToggle || post.tiktokConfig.brandContentToggle
                                  ? [
                                      post.tiktokConfig.brandOrganicToggle ? 'Sua marca' : '',
                                      post.tiktokConfig.brandContentToggle ? 'Conteúdo patrocinado' : '',
                                    ]
                                      .filter(Boolean)
                                      .join(' + ')
                                  : 'Não'}
                              </strong>
                            </span>
                            {' · '}
                          </>
                        ) : null}
                        <span>
                          IA (is_aigc):{' '}
                          <strong className="text-[#140B24]">
                            {post.tiktokConfig.isAigc ? 'Sim' : 'Não'}
                          </strong>
                        </span>
                      </div>
                    )}

                    {isOverdueWaiting && (
                      <div className="mt-2.5 flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
                        <Clock className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                        <span>
                          Post vencido há {overdueMin} min — aguardando disparo do agendador automático
                          {post.nextRetryAt ? ` (próxima tentativa às ${formatTimeOnlyPtBr(post.nextRetryAt)})` : ''}.
                        </span>
                      </div>
                    )}

                    {post.accountIds.length === 0 && post.status !== 'published' && (
                      <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                        <span>Sem conta vinculada — este post não será disparado até vincular uma conta.</span>
                      </div>
                    )}

                    {post.blockedByPermission && (
                      <div className="mt-3 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2.5 text-xs text-red-950">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                          <div>
                            <p className="font-bold">Post BLOQUEADO antes do envio por falta de permissão/token Meta.</p>
                            <p className="mt-0.5">
                              {post.lastError || 'Revincule a conta afetada em Contas para liberar sem duplicar este agendamento.'}
                            </p>
                          </div>
                        </div>
                        {onGoToAccounts && (
                          <button
                            type="button"
                            onClick={onGoToAccounts}
                            className="inline-flex min-h-[34px] shrink-0 items-center rounded-lg bg-[#5B21B6] px-3 text-xs font-bold text-white hover:bg-[#4C1D95]"
                          >
                            Revincular em Contas
                          </button>
                        )}
                      </div>
                    )}

                    {post.deadLetter && !post.blockedByPermission && (
                      <div className="mt-3 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                          <div>
                            <p className="font-bold">
                              Tentativas automáticas encerradas após {post.retryCount}/{post.maxRetries || 3} tentativas.
                            </p>
                            <p className="mt-0.5">
                              {post.lastError || 'Erro definitivo registrado. O agendador parou de tentar para evitar loop.'}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handlePublishNow(post, false)}
                          className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg bg-[#5B21B6] px-3 text-xs font-bold text-white hover:bg-[#4C1D95] disabled:opacity-60"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Tentar novamente
                        </button>
                      </div>
                    )}

                    {post.status === 'partial' && (
                      <div className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                        <div>
                          <p className="font-semibold">
                            Parcial: {publishedCount} de {rows.length} rede(s) publicada(s) com sucesso.
                          </p>
                          <p className="mt-0.5">
                            {post.media?.hasOriginalFile
                              ? 'A mídia original continua preservada para tentar novamente só a(s) rede(s) com erro, sem duplicar as que já publicaram.'
                              : 'Mídia original já descartada.'}
                          </p>
                        </div>
                      </div>
                    )}

                    {post.status === 'failed' && !post.deadLetter && post.lastError && rows.length === 0 && (
                      <div className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div>
                          <p className="font-semibold">Tentativa {post.retryCount}: {post.lastError}</p>
                          <p className="mt-0.5">
                            {post.nextRetryAt
                              ? `Nova tentativa automática às ${formatTimeOnlyPtBr(post.nextRetryAt)}.`
                              : 'Post e arquivo original continuam seguros.'}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Independent Per-Network Status Rows */}
                    {rows.length > 0 && (
                      <div className="mt-3 space-y-2 border-t border-[#E4DFEE] pt-3">
                        {rows.map((r) => {
                          const acc = accountById.get(r.accountId);
                          const displayName = r.displayName || acc?.displayName || r.handle;
                          const avatarUrl = r.avatarUrl || acc?.avatarUrl;
                          const accountType = r.accountType || acc?.accountType;
                          const isRetrying = retryingKey === `${post.id}:${r.accountId}`;

                          return (
                            <div
                              key={`${post.id}-${r.accountId}`}
                              className="flex flex-col gap-2 rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="min-w-0 flex-1">
                                <AccountBadge
                                  provider={r.provider}
                                  displayName={displayName}
                                  handle={r.handle}
                                  avatarUrl={avatarUrl}
                                  accountType={accountType}
                                  mode={r.mode}
                                  size="sm"
                                />
                                {(r.provider === 'facebook' || r.provider === 'instagram') && acc?.linkedPageName && (
                                  <p className="mt-1 font-mono text-[11px] text-[#5B21B6]">
                                    Página vinculada: {acc.linkedPageName}
                                  </p>
                                )}
                                {r.status === 'failed' && r.error && (
                                  <div className="mt-1.5 space-y-0.5 text-xs">
                                    <p className="text-red-700">
                                      {r.errorCode ? `[${r.errorCode}] ` : ''}
                                      {r.error}
                                    </p>
                                    {r.errorHint && (
                                      <p className="text-[11px] text-[#584E6E]">{r.errorHint}</p>
                                    )}
                                  </div>
                                )}
                                {r.transcodeNotice && (
                                  <p className="mt-1 text-[11px] text-[#5B21B6]">
                                    {r.transcodeNotice}
                                  </p>
                                )}
                                {r.status === 'published' && r.externalPostId && (
                                  <p className="mt-1 font-mono text-[11px] text-[#584E6E]">
                                    ID: {r.externalPostId}
                                    {r.provider === 'tiktok' && r.tiktokMode
                                      ? ` · ${r.tiktokMode === 'direct_post' ? 'Direct Post' : 'Rascunho'}`
                                      : ''}
                                    {r.provider === 'tiktok' && r.tiktokPrivacyLevel
                                      ? ` · ${r.tiktokPrivacyLevel}`
                                      : ''}
                                    {r.metrics
                                      ? ` · ${r.metrics.views} views · ${r.metrics.likes} curtidas`
                                      : ''}
                                  </p>
                                )}
                                {r.provider === 'tiktok' && r.status === 'failed' && r.tiktokPublishId && (
                                  <p className="mt-0.5 font-mono text-[10px] text-[#584E6E]">
                                    publish_id: {r.tiktokPublishId}
                                  </p>
                                )}
                              </div>

                              <div className="flex shrink-0 flex-wrap items-center gap-2">
                                {r.status === 'published' && (
                                  <>
                                    {r.provider === 'tiktok' && r.tiktokStatus === 'draft_sent' ? (
                                      <span className="inline-flex items-center gap-1 rounded-lg bg-[#F4F2F8] px-2.5 py-1 text-xs font-semibold text-[#5B21B6]">
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        Rascunho enviado
                                      </span>
                                    ) : r.provider === 'tiktok' && r.tiktokStatus === 'publishing' ? (
                                      <span className="inline-flex items-center gap-1 rounded-lg bg-[#F4F2F8] px-2.5 py-1 text-xs font-semibold text-[#5B21B6]">
                                        <Clock className="h-3.5 w-3.5" />
                                        Publicando
                                      </span>
                                    ) : r.provider === 'tiktok' && r.tiktokStatus === 'private_restricted' ? (
                                      <span className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">
                                        <AlertTriangle className="h-3.5 w-3.5" />
                                        Privado/restrito
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 rounded-lg bg-[#F0FDF4] px-2.5 py-1 text-xs font-semibold text-[#15803D]">
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        Publicado
                                      </span>
                                    )}
                                    {r.publicUrl && (
                                      <a
                                        href={r.publicUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 rounded-lg border border-[#D8CEF0] bg-white px-2.5 py-1 text-xs font-semibold text-[#5B21B6] hover:bg-[#F4F2F8]"
                                      >
                                        {r.mode === 'demo' ? 'Comprovante demo' : 'Abrir post'}
                                        <ExternalLink className="h-3 w-3" />
                                      </a>
                                    )}
                                  </>
                                )}

                                {(r.status === 'pending' || r.status === 'publishing') && (
                                  <span className="inline-flex items-center gap-1 rounded-lg bg-[#F4F2F8] px-2.5 py-1 text-xs font-semibold text-[#5B21B6]">
                                    <Clock className="h-3.5 w-3.5" />
                                    {r.status === 'publishing' ? 'Publicando...' : 'Aguardando'}
                                  </span>
                                )}

                                {r.status === 'failed' && (
                                  <>
                                    <span className="inline-flex items-center gap-1 rounded-lg bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700">
                                      <AlertTriangle className="h-3.5 w-3.5" />
                                      Erro
                                    </span>
                                    <button
                                      type="button"
                                      disabled={isRetrying || isBusy}
                                      onClick={() => void handleRetryNetwork(post.id, r.accountId)}
                                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-[#5B21B6] px-2.5 text-xs font-semibold text-white hover:bg-[#4C1D95] disabled:opacity-60"
                                    >
                                      <RefreshCw
                                        className={`h-3 w-3 ${isRetrying ? 'animate-spin' : ''}`}
                                      />
                                      {isRetrying ? 'Tentando...' : 'Tentar de novo'}
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Action Bar */}
                    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#E4DFEE] pt-3">
                      {post.status !== 'published' && (
                        <>
                          {failedRows.length > 0 ? (
                            <button
                              type="button"
                              disabled={isBusy || Boolean(retryingKey)}
                              onClick={() => void handleRetryNetwork(post.id)}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#A3E635] px-3 text-xs font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              Tentar só redes com erro ({failedRows.length})
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handlePublishNow(post, false)}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#A3E635] px-3 text-xs font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
                            >
                              <Send className="h-3.5 w-3.5" />
                              Publicar agora
                            </button>
                          )}

                          {post.status === 'partial' && post.media?.hasOriginalFile && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDiscardOriginal(post.id)}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-60"
                            >
                              Descartar mídia original
                            </button>
                          )}

                          {post.status !== 'partial' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleTogglePause(post)}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E4DFEE] px-3 text-xs font-semibold text-[#140B24] hover:bg-[#F4F2F8]"
                            >
                              {post.status === 'paused' ? (
                                <>
                                  <Play className="h-3.5 w-3.5" /> Retomar
                                </>
                              ) : (
                                <>
                                  <Pause className="h-3.5 w-3.5" /> Pausar
                                </>
                              )}
                            </button>
                          )}
                        </>
                      )}

                      {post.status !== 'published' && (
                        <button
                          type="button"
                          onClick={() => openEdit(post)}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E4DFEE] px-3 text-xs font-semibold text-[#140B24] hover:bg-[#F4F2F8]"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Editar
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isBusy || post.accountIds.length === 0}
                        onClick={() => void handleDuplicate(post.id)}
                        title={
                          post.accountIds.length === 0
                            ? 'Vincule uma conta antes de duplicar'
                            : 'Duplicar para o dia seguinte'
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E4DFEE] px-3 text-xs font-semibold text-[#140B24] hover:bg-[#F4F2F8] disabled:opacity-50"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        Duplicar
                      </button>

                      {post.status !== 'published' ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(post.id)}
                          aria-label="Excluir post"
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-red-200 px-3 text-xs font-semibold text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Excluir
                        </button>
                      ) : (
                        <span className="ml-auto font-mono text-[11px] text-[#584E6E]">
                          Histórico protegido
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
        };

        if (viewMode === 'timeline') {
          return <div className="space-y-4">{filtered.map(renderPostCard)}</div>;
        }

        const groups = new Map<string, { label: string; dayKey: string; clientName: string; posts: PublicPost[] }>();
        for (const post of filtered) {
          const dayKey = formatSpDayKey(post.scheduledAt);
          const firstAcc = post.accountIds.map((id) => accountById.get(id)).find(Boolean);
          const clientName =
            firstAcc?.linkedPageName ||
            firstAcc?.displayName ||
            firstAcc?.handle ||
            'Sem conta vinculada';
          const groupKey = `${dayKey}::${clientName.toLowerCase()}`;
          const existing = groups.get(groupKey);
          if (existing) {
            existing.posts.push(post);
          } else {
            groups.set(groupKey, {
              label: `${formatSpDayLabel(dayKey)} · ${clientName}`,
              dayKey,
              clientName,
              posts: [post],
            });
          }
        }
        const sortedGroups = Array.from(groups.values()).sort((a, b) => {
          if (a.dayKey !== b.dayKey) return a.dayKey.localeCompare(b.dayKey);
          return a.clientName.localeCompare(b.clientName, 'pt-BR');
        });
        return (
          <div className="space-y-6">
            {sortedGroups.map((g) => (
              <section key={`${g.dayKey}-${g.clientName}`} className="space-y-3">
                <div className="flex items-center justify-between border-b border-[#E4DFEE] pb-1.5">
                  <h3 className="text-sm font-bold text-[#140B24]">{g.label}</h3>
                  <span className="font-mono text-xs text-[#584E6E] tabular-nums">
                    {g.posts.length} post{g.posts.length > 1 ? 's' : ''}
                  </span>
                </div>
                <div className="space-y-3">{g.posts.map(renderPostCard)}</div>
              </section>
            ))}
          </div>
        );
      })()}

      {/* Edit Modal */}
      {editingPost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#140B24]/70 p-4">
          <form
            onSubmit={(e) => void handleSaveEdit(e)}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6"
          >
            <h3 className="text-xl font-bold text-[#140B24]">Editar post agendado</h3>
            <div className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#584E6E]">Data e horário</label>
                <input
                  type="datetime-local"
                  value={editScheduledAt}
                  onChange={(e) => setEditScheduledAt(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#584E6E]">Legenda geral</label>
                <textarea
                  rows={3}
                  value={editCaption}
                  onChange={(e) => setEditCaption(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E4DFEE] p-3 text-sm"
                />
              </div>

              {editingPost.accountIds.length > 0 && (
                <div className="space-y-2 border-t border-[#E4DFEE] pt-3">
                  <p className="text-xs font-semibold text-[#584E6E]">
                    Legenda específica por rede (opcional)
                  </p>
                  {editingPost.accountIds.map((id) => {
                    const acc = accountById.get(id);
                    if (!acc) return null;
                    return (
                      <div key={id}>
                        <label className="block text-xs font-medium text-[#140B24]">
                          {PROVIDER_META[acc.provider].shortName} · {acc.displayName} ({acc.handle} ·{' '}
                          {formatAccountTypeLabel(acc.accountType, acc.provider)}
                          {acc.linkedPageName ? ` · Página: ${acc.linkedPageName}` : ''})
                        </label>
                        <input
                          type="text"
                          value={editNetworkCaptions[id] ?? editNetworkCaptions[acc.provider] ?? ''}
                          onChange={(e) =>
                            setEditNetworkCaptions((prev) => ({
                              ...prev,
                              [id]: e.target.value,
                            }))
                          }
                          placeholder="Usa a legenda geral se ficar em branco"
                          className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 text-xs"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#584E6E]">Hashtags (sempre com #)</label>
                <input
                  type="text"
                  value={editHashtags}
                  onChange={(e) => setEditHashtags(e.target.value)}
                  placeholder="#AvatixImagine #VideoComIA"
                  className="mt-1 w-full rounded-xl border border-[#E4DFEE] px-3 py-2 text-xs"
                />
                {(() => {
                  const hc = validateAndNormalizeHashtags(editHashtags);
                  if (hc.autoFixed.length === 0) return null;
                  return (
                    <p className="mt-1 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                      {hc.warnings.join(' ')}
                    </p>
                  );
                })()}
              </div>

              {editingPost.accountIds.length > 0 && (
                <div className="space-y-2 border-t border-[#E4DFEE] pt-3">
                  <p className="text-xs font-semibold text-[#584E6E]">
                    Prévia final por rede (como será enviada)
                  </p>
                  <div className="max-h-48 space-y-2 overflow-y-auto">
                    {editingPost.accountIds.map((id) => {
                      const acc = accountById.get(id);
                      if (!acc) return null;
                      const preview = buildNetworkCaptionPreview({
                        baseCaption: editCaption,
                        networkCaptions: editNetworkCaptions,
                        hashtags: editHashtags,
                        provider: acc.provider,
                        accountId: acc.id,
                      });
                      return (
                        <div key={`prev-${id}`} className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2 font-semibold text-[#140B24]">
                            <span>
                              {PROVIDER_META[acc.provider].shortName} · {acc.handle}
                            </span>
                            <span
                              className={`font-mono text-[11px] tabular-nums ${
                                preview.wasTruncated ? 'text-amber-700' : 'text-[#584E6E]'
                              }`}
                            >
                              {preview.charCount}/{preview.limit}
                            </span>
                          </div>
                          <p className="mt-1 whitespace-pre-wrap break-words text-[#1B1429]">
                            {preview.text || <em className="text-[#584E6E]">Sem legenda</em>}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={editAi}
                  onChange={(e) => setEditAi(e.target.checked)}
                  className="h-4 w-4 accent-[#5B21B6]"
                />
                Declarar conteúdo gerado por IA
              </label>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingPost(null)}
                className="min-h-[44px] rounded-xl border border-[#E4DFEE] px-4 py-2 text-sm font-semibold text-[#140B24]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busyId === editingPost.id}
                className="min-h-[44px] rounded-xl bg-[#5B21B6] px-5 py-2 text-sm font-semibold text-white hover:bg-[#4C1D95]"
              >
                Salvar
              </button>
            </div>
          </form>
        </div>
      )}

      {tiktokConfirmPost && (() => {
        const ttAccount = dashboard.accounts.find((a) => a.id === tiktokConfirmPost.accountId);
        if (!ttAccount) return null;
        return (
          <TikTokConfirmModal
            open
            account={ttAccount}
            tiktokConfig={dashboard.tiktokConfig}
            initialCaption={tiktokConfirmPost.post.baseCaption || ''}
            initialAiGenerated={Boolean(tiktokConfirmPost.post.aiGenerated)}
            videoDurationSec={tiktokConfirmPost.post.media?.durationSec}
            existingConfig={tiktokConfirmPost.post.tiktokConfig}
            confirmButtonLabel="Confirmar e publicar"
            onCancel={() => setTikTokConfirmPost(null)}
            onConfirm={(cfg) => {
              const targetPost = tiktokConfirmPost.post;
              setTikTokConfirmPost(null);
              void executePublishNow(targetPost, false, cfg);
            }}
          />
        );
      })()}
    </div>
  );
};
