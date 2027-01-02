import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar as CalendarIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Hash,
  Move,
  Sparkles,
  X,
} from 'lucide-react';
import {
  PROVIDER_META,
  type DashboardSnapshot,
  type PublicMediaItem,
  type PublicPost,
  type TikTokDirectPostConfig,
} from '../../types';
import { apiRequest, toSaoPauloDateKey } from '../../lib/api';
import {
  formatSpTime,
  groupAccountsByClient,
  maskOfficialId,
  toIsoFromSaoPaulo,
} from '../../lib/accountGroups';
import { AccountBadge } from '../AccountBadge';
import { buildNetworkCaptionPreview, validateAndNormalizeHashtags } from '../../lib/captionUtils';
import { TikTokConfirmModal } from '../TikTokConfirmModal';

interface CalendarTabProps {
  dashboard: DashboardSnapshot;
  onUpdate: (snap: DashboardSnapshot) => void;
  onGoToQueue: () => void;
  onGoToAccounts: () => void;
}

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

type DragPayload = { kind: 'media'; id: string } | { kind: 'post'; id: string };

export const CalendarTab: React.FC<CalendarTabProps> = ({
  dashboard,
  onUpdate,
  onGoToQueue,
  onGoToAccounts,
}) => {
  const today = new Date();
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());
  const [selectedDateStr, setSelectedDateStr] = useState(() => toSaoPauloDateKey(today));
  const [timeStr, setTimeStr] = useState('08:00');
  const [baseCaption, setBaseCaption] = useState('');
  const [aiGenerated, setAiGenerated] = useState(false);

  const socialAccounts = useMemo(
    () => dashboard.accounts.filter((a) => a.provider !== 'google_drive' && a.status !== 'revoked'),
    [dashboard.accounts],
  );
  const initializedAccountsRef = useRef(socialAccounts.length > 0);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>(() =>
    socialAccounts.map((a) => a.id),
  );

  // Drag & drop + mobile tap-to-schedule/move state
  const [dragPayload, setDragPayload] = useState<DragPayload | null>(null);
  const [hoverDayStr, setHoverDayStr] = useState<string | null>(null);
  const [pendingTikTokAction, setPendingTikTokAction] = useState<{
    accountId: string;
    initialCaption: string;
    initialAiGenerated: boolean;
    videoDurationSec?: number;
    execute: (ttCfg: TikTokDirectPostConfig) => Promise<void>;
  } | null>(null);
  const [tapSelectedMediaId, setTapSelectedMediaId] = useState<string | null>(null);
  const [tapSelectedPostId, setTapSelectedPostId] = useState<string | null>(null);

  // Quick-schedule modal when dropping/tapping media onto a day
  const [quickModal, setQuickModal] = useState<{
    media: PublicMediaItem;
    dateStr: string;
    time: string;
    caption: string;
    aiGenerated: boolean;
    accountIds: string[];
  } | null>(null);

  // Quick reschedule modal when tapping a scheduled post thumbnail
  const [movePostModal, setMovePostModal] = useState<{
    post: PublicPost;
    dateStr: string;
    time: string;
  } | null>(null);

  const [newHashtagName, setNewHashtagName] = useState('');
  const [newHashtagTags, setNewHashtagTags] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [showNetworkPreview, setShowNetworkPreview] = useState(false);

  const inlineHashtagWarnings = useMemo(() => {
    const warnings: string[] = [];
    const lines = baseCaption.split(/\r?\n/);
    for (const line of lines) {
      if (!line.includes('#')) continue;
      // Detect tag-like line where a word lost its leading "#" (e.g. "AvatixImagine #VideoComIA")
      const tokens = line.trim().split(/\s+/);
      if (tokens.length >= 2) {
        const hasHashToken = tokens.some((t) => /^#[\p{L}\p{N}_]+$/u.test(t));
        const barePascalOrTag = tokens.filter(
          (t) =>
            !t.startsWith('#') &&
            !t.startsWith('http') &&
            !t.startsWith('@') &&
            /^[A-Z][\p{L}\p{N}]{2,}$/u.test(t) &&
            /[A-Z].*[A-Z]/.test(t),
        );
        if (hasHashToken && barePascalOrTag.length > 0) {
          warnings.push(
            `Possível hashtag sem "#": ${barePascalOrTag.map((t) => `"${t}"`).join(', ')}. Use "#${barePascalOrTag[0]}" para garantir que saia clicável em todas as redes.`,
          );
        }
      }
    }
    return warnings;
  }, [baseCaption]);

  const savedTagCheck = useMemo(
    () => (newHashtagTags.trim() ? validateAndNormalizeHashtags(newHashtagTags) : null),
    [newHashtagTags],
  );

  useEffect(() => {
    const validIds = new Set(socialAccounts.map((a) => a.id));
    if (!initializedAccountsRef.current && socialAccounts.length > 0) {
      initializedAccountsRef.current = true;
      setSelectedAccountIds(socialAccounts.map((a) => a.id));
      return;
    }
    setSelectedAccountIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [socialAccounts]);

  const accountGroups = useMemo(() => groupAccountsByClient(socialAccounts), [socialAccounts]);

  const pendingMedia = useMemo(() => {
    const raw = dashboard.media.filter((m) => m.hasOriginalFile);
    const seen = new Set<string>();
    return raw.filter((m) => {
      const key = `${m.filename.trim().toLowerCase()}::${m.originalSizeBytes}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [dashboard.media]);
  const scheduledMediaIds = useMemo(
    () =>
      new Set(
        dashboard.posts.filter((p) => p.status !== 'published').map((p) => p.mediaId),
      ),
    [dashboard.posts],
  );
  const unscheduledMedia = useMemo(
    () => pendingMedia.filter((m) => !scheduledMediaIds.has(m.id)),
    [pendingMedia, scheduledMediaIds],
  );
  const mediaToUse = unscheduledMedia.length > 0 ? unscheduledMedia : pendingMedia;
  const activeSelectedMedia =
    (tapSelectedMediaId ? mediaToUse.find((m) => m.id === tapSelectedMediaId) : undefined) ||
    mediaToUse[0];
  const isImageActive = activeSelectedMedia?.mediaType === 'image';
  const [ytAutoRemovedNotice, setYtAutoRemovedNotice] = useState(false);

  useEffect(() => {
    if (!isImageActive) {
      setYtAutoRemovedNotice(false);
      return;
    }
    const ytIds = new Set(socialAccounts.filter((a) => a.provider === 'youtube').map((a) => a.id));
    if (ytIds.size === 0) return;
    setSelectedAccountIds((prev) => {
      const next = prev.filter((id) => !ytIds.has(id));
      if (next.length !== prev.length) {
        setYtAutoRemovedNotice(true);
        return next;
      }
      return prev;
    });
  }, [isImageActive, socialAccounts]);

  const daysInMonth = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1);
    const totalDays = new Date(viewYear, viewMonth + 1, 0).getDate();
    const startPad = firstDay.getDay();
    const cells: Array<{ dateStr: string; day: number } | null> = [];
    for (let i = 0; i < startPad; i += 1) cells.push(null);
    for (let d = 1; d <= totalDays; d += 1) {
      const dateStr = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ dateStr, day: d });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const postsListByDay = useMemo(() => {
    const map = new Map<string, PublicPost[]>();
    for (const post of dashboard.posts) {
      const key = toSaoPauloDateKey(post.scheduledAt);
      const list = map.get(key) || [];
      list.push(post);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
    }
    return map;
  }, [dashboard.posts]);

  const toggleAccount = (id: string) => {
    setSelectedAccountIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const openQuickScheduleForMedia = (mediaId: string, dateStr: string) => {
    const media = pendingMedia.find((m) => m.id === mediaId);
    if (!media) return;
    setTapSelectedMediaId(null);
    setTapSelectedPostId(null);
    setError('');
    setQuickModal({
      media,
      dateStr,
      time: timeStr || '08:00',
      caption: baseCaption,
      aiGenerated,
      accountIds: selectedAccountIds.length > 0 ? [...selectedAccountIds] : socialAccounts.map((a) => a.id),
    });
  };

  const handleReschedulePostToDay = async (postId: string, targetDateStr: string, targetTime?: string) => {
    const post = dashboard.posts.find((p) => p.id === postId);
    if (!post) return;
    if (post.status === 'published') {
      setError('Posts já publicados não podem ser reagendados.');
      return;
    }
    setError('');
    setFeedback('');
    setTapSelectedPostId(null);
    setBusy(true);
    try {
      const keepTime = targetTime || formatSpTime(post.scheduledAt);
      const newIso = toIsoFromSaoPaulo(targetDateStr, keepTime);
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/posts/${post.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ scheduledAt: newIso }),
      });
      onUpdate(res.dashboard);
      setMovePostModal(null);
      setFeedback(`Post reagendado para ${targetDateStr} às ${keepTime}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao reagendar post.');
    } finally {
      setBusy(false);
    }
  };

  const findTikTokOAuthAccount = (ids: string[]) =>
    socialAccounts.find((a) => ids.includes(a.id) && a.provider === 'tiktok' && a.mode === 'oauth');

  const submitQuickModalWithConfig = async (tiktokConfig?: TikTokDirectPostConfig) => {
    if (!quickModal) return;
    setError('');
    setFeedback('');
    setBusy(true);
    try {
      const scheduledAt = toIsoFromSaoPaulo(quickModal.dateStr, quickModal.time);
      const res = await apiRequest<{ count: number; dashboard: DashboardSnapshot }>(
        '/api/posts/batch',
        {
          method: 'POST',
          body: JSON.stringify({
            items: [
              {
                mediaId: quickModal.media.id,
                scheduledAt,
                baseCaption: quickModal.caption.trim(),
                accountIds: quickModal.accountIds,
                aiGenerated: quickModal.aiGenerated,
                ...(tiktokConfig ? { tiktokConfig } : {}),
              },
            ],
          }),
        },
      );
      onUpdate(res.dashboard);
      setSelectedDateStr(quickModal.dateStr);
      setFeedback(`Post agendado para ${quickModal.dateStr} às ${quickModal.time}.`);
      setQuickModal(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao agendar post.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmQuickModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickModal) return;
    if (quickModal.accountIds.length === 0) {
      setError('Escolha pelo menos uma conta de destino.');
      return;
    }
    const ttAcc = findTikTokOAuthAccount(quickModal.accountIds);
    if (ttAcc) {
      setPendingTikTokAction({
        accountId: ttAcc.id,
        initialCaption: quickModal.caption.trim(),
        initialAiGenerated: quickModal.aiGenerated,
        videoDurationSec: quickModal.media.durationSec,
        execute: async (ttCfg) => submitQuickModalWithConfig(ttCfg),
      });
      return;
    }
    await submitQuickModalWithConfig();
  };

  const handleDayDrop = (targetDateStr: string, e: React.DragEvent) => {
    e.preventDefault();
    setHoverDayStr(null);
    let payload: DragPayload | null = dragPayload;
    if (!payload) {
      try {
        const raw = e.dataTransfer.getData('application/json');
        if (raw) payload = JSON.parse(raw) as DragPayload;
      } catch {
        payload = null;
      }
    }
    setDragPayload(null);
    if (!payload) return;
    if (payload.kind === 'media') {
      openQuickScheduleForMedia(payload.id, targetDateStr);
    } else if (payload.kind === 'post') {
      void handleReschedulePostToDay(payload.id, targetDateStr);
    }
  };

  const handleDayClick = (targetDateStr: string) => {
    if (tapSelectedMediaId) {
      openQuickScheduleForMedia(tapSelectedMediaId, targetDateStr);
      return;
    }
    if (tapSelectedPostId) {
      void handleReschedulePostToDay(tapSelectedPostId, targetDateStr);
      return;
    }
    setSelectedDateStr(targetDateStr);
  };

  const submitSingleDayWithConfig = async (tiktokConfig?: TikTokDirectPostConfig) => {
    setBusy(true);
    try {
      const targetMedia = mediaToUse[0];
      const res = await apiRequest<{ count: number; dashboard: DashboardSnapshot }>(
        '/api/posts/batch',
        {
          method: 'POST',
          body: JSON.stringify({
            items: [
              {
                mediaId: targetMedia.id,
                scheduledAt: toIsoFromSaoPaulo(selectedDateStr, timeStr),
                baseCaption,
                accountIds: selectedAccountIds,
                aiGenerated,
                ...(tiktokConfig ? { tiktokConfig } : {}),
              },
            ],
          }),
        },
      );
      onUpdate(res.dashboard);
      setFeedback(`1 post agendado para ${selectedDateStr} às ${timeStr}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao agendar.');
    } finally {
      setBusy(false);
    }
  };

  const handleScheduleSingleDay = async () => {
    setError('');
    setFeedback('');
    if (mediaToUse.length === 0) {
      setError('Suba ao menos uma foto ou vídeo na aba Novo lote primeiro.');
      return;
    }
    if (selectedAccountIds.length === 0) {
      setError('Vincule e selecione pelo menos uma conta de rede social.');
      return;
    }
    const ttAcc = findTikTokOAuthAccount(selectedAccountIds);
    if (ttAcc) {
      setPendingTikTokAction({
        accountId: ttAcc.id,
        initialCaption: baseCaption,
        initialAiGenerated: aiGenerated,
        videoDurationSec: mediaToUse[0]?.durationSec,
        execute: async (ttCfg) => submitSingleDayWithConfig(ttCfg),
      });
      return;
    }
    await submitSingleDayWithConfig();
  };

  const submitAutoFillWithConfig = async (tiktokConfig?: TikTokDirectPostConfig) => {
    setBusy(true);
    try {
      const start = new Date(toIsoFromSaoPaulo(selectedDateStr, timeStr));
      const slice = mediaToUse.slice(0, 30);
      const items = slice.map((media, idx) => ({
        mediaId: media.id,
        scheduledAt: new Date(start.getTime() + idx * 24 * 60 * 60 * 1000).toISOString(),
        baseCaption,
        accountIds: selectedAccountIds,
        aiGenerated,
        ...(tiktokConfig ? { tiktokConfig } : {}),
      }));
      const res = await apiRequest<{ count: number; dashboard: DashboardSnapshot }>(
        '/api/posts/batch',
        {
          method: 'POST',
          body: JSON.stringify({ items }),
        },
      );
      onUpdate(res.dashboard);
      setFeedback(
        `${res.count} post(s) agendado(s) — 1 por dia às ${timeStr} a partir de ${selectedDateStr}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao preencher automaticamente.');
    } finally {
      setBusy(false);
    }
  };

  const handleAutoFill30Days = async () => {
    setError('');
    setFeedback('');
    if (mediaToUse.length === 0) {
      setError('Envie fotos ou vídeos na aba Novo lote antes de preencher o calendário.');
      return;
    }
    if (selectedAccountIds.length === 0) {
      setError('Vincule e selecione ao menos uma conta de rede social.');
      return;
    }
    const ttAcc = findTikTokOAuthAccount(selectedAccountIds);
    if (ttAcc) {
      setPendingTikTokAction({
        accountId: ttAcc.id,
        initialCaption: baseCaption,
        initialAiGenerated: aiGenerated,
        videoDurationSec: mediaToUse[0]?.durationSec,
        execute: async (ttCfg) => submitAutoFillWithConfig(ttCfg),
      });
      return;
    }
    await submitAutoFillWithConfig();
  };

  const handleSaveHashtag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHashtagName.trim() || !newHashtagTags.trim()) return;
    const tagCheck = validateAndNormalizeHashtags(newHashtagTags);
    const normalizedTags = tagCheck.normalized.join(' ');
    if (!normalizedTags) {
      setError('Informe ao menos uma hashtag válida.');
      return;
    }
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>('/api/hashtags', {
        method: 'POST',
        body: JSON.stringify({ name: newHashtagName.trim(), tags: normalizedTags }),
      });
      onUpdate(res.dashboard);
      setNewHashtagName('');
      setNewHashtagTags('');
      if (tagCheck.autoFixed.length > 0) {
        setFeedback(`Grupo salvo com hashtags corrigidas: ${normalizedTags}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar hashtags.');
    }
  };

  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString('pt-BR', {
    month: 'long',
    year: 'numeric',
  });

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const hasImageSelected = mediaToUse[0]?.mediaType === 'image';
  const hasYouTubeSelected = socialAccounts
    .filter((a) => selectedAccountIds.includes(a.id))
    .some((a) => a.provider === 'youtube');

  return (
    <div className="space-y-5">
      {/* Pending Photos Tray (Drag to Calendar OR tap photo then tap day) */}
      <section className="rounded-2xl border border-[#D8CEF0] bg-[#F4F2F8] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#140B24]">
              Fotos e vídeos prontos para arrastar ({mediaToUse.length})
            </h2>
            <p className="text-xs text-[#584E6E]">
              {tapSelectedMediaId
                ? 'Agora toque no dia do calendário para agendar esta mídia.'
                : tapSelectedPostId
                  ? 'Agora toque no novo dia para mover o post agendado.'
                  : 'Arraste para um dia no calendário — ou no celular, toque na foto e depois no dia.'}
            </p>
          </div>
          {(tapSelectedMediaId || tapSelectedPostId) && (
            <button
              type="button"
              onClick={() => {
                setTapSelectedMediaId(null);
                setTapSelectedPostId(null);
              }}
              className="min-h-[36px] rounded-lg bg-white px-3 text-xs font-semibold text-[#5B21B6] hover:bg-[#E4DFEE]"
            >
              Cancelar seleção
            </button>
          )}
        </div>

        {mediaToUse.length === 0 ? (
          <p className="mt-2 text-xs text-[#584E6E]">
            Envie mídias em <strong>Novo lote</strong> para arrastar direto no calendário.
          </p>
        ) : (
          <div className="mt-3 flex gap-2.5 overflow-x-auto pb-1">
            {mediaToUse.slice(0, 20).map((item, idx) => {
              const selected = tapSelectedMediaId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  draggable
                  onDragStart={(e) => {
                    const payload: DragPayload = { kind: 'media', id: item.id };
                    setDragPayload(payload);
                    e.dataTransfer.setData('application/json', JSON.stringify(payload));
                  }}
                  onDragEnd={() => {
                    setDragPayload(null);
                    setHoverDayStr(null);
                  }}
                  onClick={() => {
                    setTapSelectedPostId(null);
                    setTapSelectedMediaId((prev) => (prev === item.id ? null : item.id));
                  }}
                  className={`group relative h-20 w-20 shrink-0 overflow-hidden rounded-xl border-2 bg-[#140B24] transition-all ${
                    selected
                      ? 'border-[#A3E635] ring-2 ring-[#5B21B6]'
                      : 'border-white hover:border-[#5B21B6]'
                  }`}
                  title={`Arraste ou toque para agendar: ${item.filename}`}
                >
                  <img
                    src={item.thumbUrl}
                    alt={item.filename}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute left-1 top-1 rounded bg-[#140B24]/85 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#A3E635] tabular-nums">
                    {idx + 1}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {feedback && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F0FDF4] px-4 py-3 text-sm font-medium text-[#15803D]">
          <span>{feedback}</span>
          <button
            type="button"
            onClick={onGoToQueue}
            className="font-bold text-[#5B21B6] underline"
          >
            Ver fila
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Interactive Visual Calendar */}
        <section className="rounded-2xl border border-[#E4DFEE] bg-white p-4 sm:p-5 lg:col-span-8">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-xl font-bold capitalize text-[#140B24]">{monthLabel}</h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => shiftMonth(-1)}
                aria-label="Mês anterior"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[#E4DFEE] text-[#140B24] hover:bg-[#F4F2F8]"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => shiftMonth(1)}
                aria-label="Próximo mês"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[#E4DFEE] text-[#140B24] hover:bg-[#F4F2F8]"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-7 gap-1 text-center text-xs font-semibold text-[#584E6E]">
            {WEEKDAYS.map((wd) => (
              <div key={wd} className="py-1">
                {wd}
              </div>
            ))}
          </div>

          <div className="mt-1 grid grid-cols-7 gap-1">
            {daysInMonth.map((cell, idx) => {
              if (!cell) return <div key={`empty-${idx}`} />;
              const isSelected = cell.dateStr === selectedDateStr;
              const isHovered = hoverDayStr === cell.dateStr;
              const dayPosts = postsListByDay.get(cell.dateStr) || [];
              const isDropTarget = Boolean(tapSelectedMediaId || tapSelectedPostId);

              return (
                <div
                  key={cell.dateStr}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (hoverDayStr !== cell.dateStr) setHoverDayStr(cell.dateStr);
                  }}
                  onDragLeave={() => {
                    if (hoverDayStr === cell.dateStr) setHoverDayStr(null);
                  }}
                  onDrop={(e) => handleDayDrop(cell.dateStr, e)}
                  onClick={() => handleDayClick(cell.dateStr)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleDayClick(cell.dateStr);
                    }
                  }}
                  className={`flex min-h-[76px] cursor-pointer flex-col rounded-xl border p-1 transition-colors sm:min-h-[96px] sm:p-1.5 ${
                    isHovered
                      ? 'border-[#5B21B6] bg-[#EDE9FE] ring-2 ring-[#A3E635]'
                      : isSelected
                        ? 'border-[#5B21B6] bg-[#F4F2F8]'
                        : isDropTarget
                          ? 'border-dashed border-[#5B21B6]/60 bg-white hover:bg-[#F4F2F8]'
                          : 'border-[#E4DFEE] bg-white hover:bg-[#FAFAFA]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`font-mono text-xs font-bold tabular-nums ${
                        isSelected ? 'text-[#5B21B6]' : 'text-[#140B24]'
                      }`}
                    >
                      {cell.day}
                    </span>
                    {dayPosts.length > 0 && (
                      <span className="font-mono text-[10px] font-bold text-[#5B21B6] tabular-nums">
                        {dayPosts.length}
                      </span>
                    )}
                  </div>

                  {/* Scheduled Post Thumbnails + Time */}
                  <div className="mt-1 space-y-1">
                    {dayPosts.slice(0, 2).map((post) => {
                      const canMove = post.status !== 'published';
                      const selectedMove = tapSelectedPostId === post.id;
                      return (
                        <div
                          key={post.id}
                          draggable={canMove}
                          onDragStart={(e) => {
                            if (!canMove) return;
                            e.stopPropagation();
                            const payload: DragPayload = { kind: 'post', id: post.id };
                            setDragPayload(payload);
                            e.dataTransfer.setData('application/json', JSON.stringify(payload));
                          }}
                          onDragEnd={() => {
                            setDragPayload(null);
                            setHoverDayStr(null);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!canMove) return;
                            setMovePostModal({
                              post,
                              dateStr: cell.dateStr,
                              time: formatSpTime(post.scheduledAt),
                            });
                          }}
                          className={`flex items-center gap-1 rounded-md border p-0.5 text-[10px] ${
                            selectedMove
                              ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                              : post.status === 'published'
                                ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
                                : 'border-[#D8CEF0] bg-white text-[#140B24] hover:border-[#5B21B6]'
                          }`}
                          title={
                            canMove
                              ? 'Arraste para outro dia ou clique para mover'
                              : 'Post já publicado'
                          }
                        >
                          {post.media?.thumbUrl && (
                            <img
                              src={post.media.thumbUrl}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="h-5 w-5 shrink-0 rounded object-cover"
                            />
                          )}
                          <span className="truncate font-mono font-semibold tabular-nums">
                            {formatSpTime(post.scheduledAt)}
                          </span>
                        </div>
                      );
                    })}
                    {dayPosts.length > 2 && (
                      <p className="font-mono text-[9px] font-semibold text-[#584E6E] tabular-nums">
                        +{dayPosts.length - 2} mais
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Right: Quick Batch Form & Hashtags */}
        <section className="space-y-4 lg:col-span-4">
          <div className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
            <h3 className="text-base font-bold text-[#140B24]">Agendar lote rápido</h3>
            <p className="mt-1 font-mono text-[11px] text-[#584E6E] tabular-nums">
              {dashboard.usage.currentMonthLabel}: {dashboard.usage.currentMonthCount}/
              {dashboard.plan.maxPostsPerMonth} neste mês
            </p>

            <div className="mt-3 grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold text-[#584E6E]">Dia inicial</label>
                <input
                  type="date"
                  value={selectedDateStr}
                  onChange={(e) => setSelectedDateStr(e.target.value)}
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-2.5 text-xs font-medium"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#584E6E]">Horário</label>
                <input
                  type="time"
                  value={timeStr}
                  onChange={(e) => setTimeStr(e.target.value)}
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-2.5 text-xs font-medium"
                />
              </div>
            </div>

            <div className="mt-3">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#584E6E]">
                <span>Contas ({selectedAccountIds.length}/{socialAccounts.length})</span>
                {socialAccounts.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedAccountIds(
                        selectedAccountIds.length === socialAccounts.length
                          ? []
                          : socialAccounts.map((a) => a.id),
                      )
                    }
                    className="text-[#5B21B6] hover:underline"
                  >
                    {selectedAccountIds.length === socialAccounts.length ? 'Limpar' : 'Todas'}
                  </button>
                )}
              </div>

              {socialAccounts.length === 0 ? (
                <button
                  type="button"
                  onClick={onGoToAccounts}
                  className="mt-2 min-h-[40px] w-full rounded-xl bg-[#F4F2F8] text-xs font-bold text-[#5B21B6]"
                >
                  Vincular contas primeiro
                </button>
              ) : (
                <div className="mt-2 max-h-56 space-y-2 overflow-y-auto pr-1">
                  {accountGroups.map((group) => (
                    <div key={group.key} className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-2">
                      <p className="mb-1 truncate text-[11px] font-bold text-[#140B24]">{group.label}</p>
                      <div className="space-y-1">
                        {group.accounts.map((acc) => {
                          const active = selectedAccountIds.includes(acc.id);
                          return (
                            <button
                              key={acc.id}
                              type="button"
                              onClick={() => toggleAccount(acc.id)}
                              className={`w-full rounded-lg border px-2 py-1.5 text-left transition-colors ${
                                active
                                  ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                                  : 'border-[#E4DFEE] bg-white text-[#140B24]'
                              }`}
                            >
                              <AccountBadge
                                provider={acc.provider}
                                displayName={acc.displayName}
                                handle={acc.handle}
                                avatarUrl={acc.avatarUrl}
                                accountType={acc.accountType}
                                mode={acc.mode}
                                size="sm"
                                inverted={active}
                              />
                              <p
                                className={`mt-0.5 pl-9 font-mono text-[10px] tabular-nums ${
                                  active ? 'text-white/80' : 'text-[#584E6E]'
                                }`}
                              >
                                {PROVIDER_META[acc.provider].shortName} · ID: {maskOfficialId(acc.externalId)}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {(hasImageSelected && hasYouTubeSelected) || ytAutoRemovedNotice ? (
                <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-amber-50 p-2 text-[11px] text-amber-800">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  YouTube aceita apenas vídeo — YouTube foi desmarcado automaticamente para a foto selecionada.
                </p>
              ) : null}
            </div>

            <div className="mt-3">
              <textarea
                rows={2}
                value={baseCaption}
                onChange={(e) => setBaseCaption(e.target.value)}
                placeholder="Legenda padrão..."
                className="w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-2.5 text-xs"
              />
              {dashboard.hashtags.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {dashboard.hashtags.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => setBaseCaption((prev) => (prev ? `${prev}\n${g.tags}` : g.tags))}
                      className="inline-flex items-center gap-1 rounded-md bg-[#F4F2F8] px-2 py-0.5 text-[11px] font-semibold text-[#5B21B6]"
                    >
                      <Hash className="h-3 w-3" />
                      {g.name}
                    </button>
                  ))}
                </div>
              )}
              {inlineHashtagWarnings.length > 0 && (
                <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                  <p className="font-semibold">Revise suas hashtags antes de agendar:</p>
                  {inlineHashtagWarnings.map((w, i) => (
                    <p key={i} className="mt-0.5">{w}</p>
                  ))}
                </div>
              )}

              {selectedAccountIds.length > 0 && (
                <div className="mt-2 rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-2">
                  <button
                    type="button"
                    onClick={() => setShowNetworkPreview((v) => !v)}
                    className="w-full text-left text-[11px] font-bold text-[#5B21B6] hover:underline"
                  >
                    {showNetworkPreview
                      ? 'Ocultar prévia por rede'
                      : `Ver prévia por rede (${selectedAccountIds.length})`}
                  </button>
                  {showNetworkPreview && (
                    <div className="mt-2 max-h-48 space-y-2 overflow-y-auto border-t border-[#E4DFEE] pt-2">
                      {selectedAccountIds.map((accId) => {
                        const acc = socialAccounts.find((a) => a.id === accId);
                        if (!acc) return null;
                        const prev = buildNetworkCaptionPreview({
                          baseCaption,
                          provider: acc.provider,
                          accountId: acc.id,
                        });
                        return (
                          <div key={acc.id} className="rounded-lg border border-[#E4DFEE] bg-white p-2 text-[11px]">
                            <div className="flex items-center justify-between gap-2 font-semibold text-[#140B24]">
                              <span className="truncate">
                                {PROVIDER_META[acc.provider].shortName} · {acc.handle}
                              </span>
                              <span
                                className={`shrink-0 font-mono tabular-nums ${
                                  prev.wasTruncated ? 'text-amber-700' : 'text-[#584E6E]'
                                }`}
                              >
                                {prev.charCount}/{prev.limit}
                              </span>
                            </div>
                            <p className="mt-1 whitespace-pre-wrap break-words text-[#1B1429]">
                              {prev.text || <em className="text-[#584E6E]">Legenda vazia</em>}
                            </p>
                            {prev.wasTruncated && (
                              <p className="mt-1 text-[10px] font-semibold text-amber-800">
                                Limite de caracteres atingido — texto será ajustado no espaço sem cortar hashtag.
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-[#1B1429]">
              <input
                type="checkbox"
                checked={aiGenerated}
                onChange={(e) => setAiGenerated(e.target.checked)}
                className="h-4 w-4 accent-[#5B21B6]"
              />
              Declarar mídia gerada por IA
            </label>

            {selectedAccountIds.length === 0 && (
              <p className="mt-3 rounded-lg bg-red-50 px-2.5 py-2 text-[11px] font-semibold text-red-700">
                Selecione ao menos uma conta vinculada para liberar o agendamento.
              </p>
            )}

            <div className="mt-4 space-y-2">
              <button
                type="button"
                disabled={busy || selectedAccountIds.length === 0}
                onClick={() => void handleAutoFill30Days()}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#A3E635] px-4 text-xs font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
              >
                <Sparkles className="h-4 w-4" />
                Agendar 1/dia às {timeStr}
              </button>
              <button
                type="button"
                disabled={busy || selectedAccountIds.length === 0}
                onClick={() => void handleScheduleSingleDay()}
                className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-[#E4DFEE] bg-[#F4F2F8] px-4 text-xs font-bold text-[#140B24] hover:bg-[#E4DFEE] disabled:opacity-60"
              >
                <CalendarIcon className="h-4 w-4 text-[#5B21B6]" />
                Só neste dia ({selectedDateStr})
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => void handleSaveHashtag(e)}
            className="rounded-2xl border border-[#E4DFEE] bg-white p-4"
          >
            <h4 className="text-xs font-bold text-[#140B24]">Salvar grupo de hashtags</h4>
            <div className="mt-2 grid gap-2">
              <input
                type="text"
                placeholder="Nome (ex.: Promoções)"
                value={newHashtagName}
                onChange={(e) => setNewHashtagName(e.target.value)}
                className="min-h-[38px] rounded-lg border border-[#E4DFEE] bg-[#FAFAFA] px-2.5 text-xs"
              />
              <input
                type="text"
                placeholder="#promocao #oferta"
                value={newHashtagTags}
                onChange={(e) => setNewHashtagTags(e.target.value)}
                className="min-h-[38px] rounded-lg border border-[#E4DFEE] bg-[#FAFAFA] px-2.5 text-xs"
              />
              {savedTagCheck && savedTagCheck.autoFixed.length > 0 && (
                <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                  Será corrigido automaticamente para: <strong>{savedTagCheck.normalized.join(' ')}</strong>
                </p>
              )}
            </div>
            <button
              type="submit"
              className="mt-2 min-h-[38px] rounded-lg bg-[#5B21B6] px-3 text-xs font-semibold text-white"
            >
              Salvar grupo
            </button>
          </form>
        </section>
      </div>

      {/* Quick Schedule Modal (triggered by Drag-and-Drop or Tap-Photo-Then-Day) */}
      {quickModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#140B24]/70 p-4">
          <form
            onSubmit={(e) => void handleConfirmQuickModal(e)}
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-5"
          >
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-bold text-[#140B24]">Agendar no dia {quickModal.dateStr}</h3>
              <button
                type="button"
                onClick={() => setQuickModal(null)}
                aria-label="Fechar"
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-[#F4F2F8]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-3 flex items-center gap-3 rounded-xl bg-[#F4F2F8] p-2.5">
              <img
                src={quickModal.media.thumbUrl}
                alt={quickModal.media.filename}
                referrerPolicy="no-referrer"
                className="h-14 w-14 shrink-0 rounded-lg object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-bold text-[#140B24]">{quickModal.media.filename}</p>
                <input
                  type="time"
                  value={quickModal.time}
                  onChange={(e) => setQuickModal((prev) => (prev ? { ...prev, time: e.target.value } : null))}
                  className="mt-1 min-h-[36px] rounded-lg border border-[#C9BEE0] bg-white px-2 text-xs font-semibold"
                />
              </div>
            </div>

            <textarea
              rows={3}
              value={quickModal.caption}
              onChange={(e) => setQuickModal((prev) => (prev ? { ...prev, caption: e.target.value } : null))}
              placeholder="Escreva a legenda..."
              className="mt-3 w-full rounded-xl border border-[#C9BEE0] p-2.5 text-sm"
            />

            <div className="mt-3">
              <p className="mb-1.5 text-xs font-semibold text-[#584E6E]">
                Contas de destino ({quickModal.accountIds.length})
              </p>
              <div className="max-h-44 space-y-2 overflow-y-auto pr-1">
                {accountGroups.map((group) => (
                  <div key={group.key} className="space-y-1">
                    <p className="text-[10px] font-bold uppercase text-[#584E6E]">{group.label}</p>
                    {group.accounts.map((acc) => {
                      const active = quickModal.accountIds.includes(acc.id);
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          onClick={() =>
                            setQuickModal((prev) => {
                              if (!prev) return null;
                              const nextIds = prev.accountIds.includes(acc.id)
                                ? prev.accountIds.filter((id) => id !== acc.id)
                                : [...prev.accountIds, acc.id];
                              return { ...prev, accountIds: nextIds };
                            })
                          }
                          className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-left ${
                            active
                              ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                              : 'border-[#E4DFEE] bg-white text-[#140B24]'
                          }`}
                        >
                          <div className="min-w-0 truncate text-xs font-semibold">
                            {PROVIDER_META[acc.provider].shortName} · {acc.handle}{' '}
                            <span className={active ? 'text-white/75' : 'text-[#584E6E]'}>
                              ({maskOfficialId(acc.externalId)})
                            </span>
                          </div>
                          {active && <Check className="h-4 w-4 shrink-0 text-[#A3E635]" />}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-[#140B24]">
              <input
                type="checkbox"
                checked={quickModal.aiGenerated}
                onChange={(e) =>
                  setQuickModal((prev) => (prev ? { ...prev, aiGenerated: e.target.checked } : null))
                }
                className="h-4 w-4 accent-[#5B21B6]"
              />
              Declarar mídia gerada por IA
            </label>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setQuickModal(null)}
                className="min-h-[44px] rounded-xl border border-[#E4DFEE] px-4 text-sm font-semibold"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busy || quickModal.accountIds.length === 0}
                className="min-h-[44px] rounded-xl bg-[#A3E635] px-5 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
              >
                {busy ? 'Agendando...' : 'Agendar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Move Scheduled Post Modal (tap scheduled thumbnail on calendar) */}
      {movePostModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#140B24]/70 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5">
            <div className="flex items-start justify-between gap-2">
              <h3 className="flex items-center gap-2 text-base font-bold text-[#140B24]">
                <Move className="h-4 w-4 text-[#5B21B6]" />
                Mover agendamento
              </h3>
              <button
                type="button"
                onClick={() => setMovePostModal(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-[#F4F2F8]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 flex items-center gap-3 rounded-xl bg-[#FAFAFA] p-2.5">
              {movePostModal.post.media?.thumbUrl && (
                <img
                  src={movePostModal.post.media.thumbUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-12 w-12 rounded-lg object-cover"
                />
              )}
              <p className="line-clamp-2 text-xs text-[#1B1429]">
                {movePostModal.post.baseCaption || 'Post agendado'}
              </p>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-[#584E6E]">Novo dia</label>
                <input
                  type="date"
                  value={movePostModal.dateStr}
                  onChange={(e) =>
                    setMovePostModal((prev) => (prev ? { ...prev, dateStr: e.target.value } : null))
                  }
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[#C9BEE0] px-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#584E6E]">Horário</label>
                <input
                  type="time"
                  value={movePostModal.time}
                  onChange={(e) =>
                    setMovePostModal((prev) => (prev ? { ...prev, time: e.target.value } : null))
                  }
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[#C9BEE0] px-2 text-xs"
                />
              </div>
            </div>
            <div className="mt-4 flex flex-wrap justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setTapSelectedPostId(movePostModal.post.id);
                  setMovePostModal(null);
                }}
                className="min-h-[42px] rounded-xl border border-[#D8CEF0] px-3 text-xs font-semibold text-[#5B21B6]"
              >
                Tocar no dia
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void handleReschedulePostToDay(
                    movePostModal.post.id,
                    movePostModal.dateStr,
                    movePostModal.time,
                  )
                }
                className="min-h-[42px] rounded-xl bg-[#A3E635] px-4 text-xs font-bold text-[#140B24]"
              >
                {busy ? 'Movendo...' : 'Salvar nova data'}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingTikTokAction && (() => {
        const ttAccount = socialAccounts.find((a) => a.id === pendingTikTokAction.accountId);
        if (!ttAccount) return null;
        return (
          <TikTokConfirmModal
            open
            account={ttAccount}
            tiktokConfig={dashboard.tiktokConfig}
            initialCaption={pendingTikTokAction.initialCaption}
            initialAiGenerated={pendingTikTokAction.initialAiGenerated}
            videoDurationSec={pendingTikTokAction.videoDurationSec}
            confirmButtonLabel="Confirmar e agendar"
            onCancel={() => setPendingTikTokAction(null)}
            onConfirm={(cfg) => {
              const fn = pendingTikTokAction.execute;
              setPendingTikTokAction(null);
              void fn(cfg);
            }}
          />
        );
      })()}
    </div>
  );
};
