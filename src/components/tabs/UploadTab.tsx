import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Calendar,
  Check,
  CheckCircle2,
  FolderOpen,
  GripVertical,
  Image as ImageIcon,
  Loader2,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  PROVIDER_META,
  type DashboardSnapshot,
  type PostResult,
  type PublicMediaItem,
  type TikTokConfig,
  type TikTokCreatorInfo,
  type TikTokDirectPostConfig,
  type TikTokPublishMode,
} from '../../types';
import {
  ApiError,
  apiRequest,
  formatBytes,
  inspectAndThumbnailFile,
  type MediaInspectResult,
} from '../../lib/api';
import {
  clearBatchDraft,
  formatDurationPtBr,
  formatEtaPtBr,
  formatSpeedPtBr,
  getEffectiveUploadLimits,
  loadBatchDraft,
  saveBatchDraft,
  uploadFileChunkedResumable,
  validateFileBeforeUpload,
  type ResumableUploadRecord,
  type UploadProgressSnapshot,
} from '../../lib/chunkedUpload';
import {
  addDaysToDateStr,
  formatSpDateTimeShort,
  getTodayDateStr,
  getTomorrowDateStr,
  groupAccountsByClient,
  maskOfficialId,
  toIsoFromSaoPaulo,
} from '../../lib/accountGroups';
import { AccountBadge } from '../AccountBadge';

interface UploadTabProps {
  dashboard: DashboardSnapshot;
  onUpdate: (snap: DashboardSnapshot) => void;
  onGoToCalendar: () => void;
  onGoToQueue?: () => void;
}

type ScheduleMode = 'daily' | 'same_day' | 'manual' | 'now';

const SAME_DAY_TIMES = ['08:00', '11:00', '14:00', '17:00', '19:30', '21:00'];

const TIKTOK_PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Público (todos podem ver)',
  MUTUAL_FOLLOW_FRIENDS: 'Amigos mútuos',
  FOLLOWER_OF_CREATOR: 'Seguidores',
  SELF_ONLY: 'Somente eu (privado)',
};

interface UploadQueueItem {
  localId: string;
  file?: File;
  filename: string;
  size: number;
  lastModified: number;
  mimeType: string;
  meta: MediaInspectResult;
  status: 'validating' | 'queued' | 'uploading' | 'paused' | 'error' | 'rejected' | 'done';
  progress: UploadProgressSnapshot;
  error?: string;
  errorCode?: string;
  uploadId?: string;
  mediaId?: string;
}

function makeLocalUploadId(): string {
  return `uq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export const UploadTab: React.FC<UploadTabProps> = ({
  dashboard,
  onUpdate,
  onGoToCalendar,
  onGoToQueue,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pauseFlagsRef = useRef<Record<string, boolean>>({});
  const abortFnsRef = useRef<Record<string, (() => void) | null>>({});
  const draftLoadedRef = useRef(false);

  const userId = dashboard.user.id;
  const uploadLimits = useMemo(() => getEffectiveUploadLimits(dashboard), [dashboard]);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  // Active upload queue (chunked resumable per file)
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  // Server-confirmed incomplete uploads recovered after page reload
  const [recoveredResumables, setRecoveredResumables] = useState<ResumableUploadRecord[]>([]);

  // STRICT ISOLATION: protect media already tied to any scheduled/active/partial/failed post
  const scheduledMediaIds = useMemo(
    () =>
      new Set(
        dashboard.posts
          .filter((p) => p.status !== 'published')
          .map((p) => p.mediaId),
      ),
    [dashboard.posts],
  );
  const protectedScheduledCount = useMemo(
    () =>
      dashboard.media.filter((m) => m.hasOriginalFile && scheduledMediaIds.has(m.id)).length,
    [dashboard.media, scheduledMediaIds],
  );
  const unscheduledMedia = useMemo(
    () => dashboard.media.filter((m) => m.hasOriginalFile && !scheduledMediaIds.has(m.id)),
    [dashboard.media, scheduledMediaIds],
  );

  // New batch state (restored from localStorage draft after reload; zero tokens saved!)
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [sharedCaption, setSharedCaption] = useState('');
  const [aiGenerated, setAiGenerated] = useState(false);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>('daily');
  const [startDate, setStartDate] = useState(() => getTomorrowDateStr());
  const [dailyTime, setDailyTime] = useState('08:00');
  const [sameDayDate, setSameDayDate] = useState(() => getTodayDateStr());
  const [sameDayInterval, setSameDayInterval] = useState<'fixed' | '2h' | '3h'>('3h');
  const [manualDates, setManualDates] = useState<Record<string, { date: string; time: string }>>({});

  // Destination accounts
  const socialAccounts = useMemo(
    () => dashboard.accounts.filter((a) => a.provider !== 'google_drive' && a.status !== 'revoked'),
    [dashboard.accounts],
  );
  const accountGroups = useMemo(() => groupAccountsByClient(socialAccounts), [socialAccounts]);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);

  // Google Drive collapsible import
  const [showDriveImport, setShowDriveImport] = useState(false);
  const [driveFolder, setDriveFolder] = useState('Posts do Mês');
  const [deleteFromDrive, setDeleteFromDrive] = useState(false);
  const [importingDrive, setImportingDrive] = useState(false);

  // TikTok Direct Post state (loaded live from /api/accounts/:id/tiktok-creator-info on Step 3)
  const [ttLoading, setTtLoading] = useState(false);
  const [ttLoadError, setTtLoadError] = useState('');
  const [ttLoadErrorCode, setTtLoadErrorCode] = useState('');
  const [ttCreatorInfo, setTtCreatorInfo] = useState<TikTokCreatorInfo | null>(null);
  const [ttEffectiveCfg, setTtEffectiveCfg] = useState<TikTokConfig | undefined>(dashboard.tiktokConfig);
  const [ttGrantedScopes, setTtGrantedScopes] = useState<string[]>([]);
  const [ttDirectPostAvailable, setTtDirectPostAvailable] = useState(true);
  const [ttMode, setTtMode] = useState<TikTokPublishMode>(
    dashboard.tiktokConfig?.directPostEnabled === false ? 'upload_draft' : 'direct_post',
  );
  const [ttTitle, setTtTitle] = useState('');
  const [ttPrivacyLevel, setTtPrivacyLevel] = useState(''); // NEVER pre-select!
  const [ttAllowComment, setTtAllowComment] = useState(false);
  const [ttAllowDuet, setTtAllowDuet] = useState(false);
  const [ttAllowStitch, setTtAllowStitch] = useState(false);
  const [ttCommercialEnabled, setTtCommercialEnabled] = useState(false);
  const [ttBrandOrganic, setTtBrandOrganic] = useState(false);
  const [ttBrandContent, setTtBrandContent] = useState(false);
  const [ttOwnerConfirmed, setTtOwnerConfirmed] = useState(false);
  const [ttFetchAttempt, setTtFetchAttempt] = useState(0);

  // Success state
  const [successInfo, setSuccessInfo] = useState<{
    count: number;
    nextDateLabel: string;
    publishedNow: boolean;
    publishedResults?: Array<{
      postId: string;
      status: string;
      results: PostResult[];
      lastError?: string;
    }>;
  } | null>(null);

  // Load persisted draft once per user (preserves caption, accounts, dates, AI flag, and incomplete uploads across reload)
  useEffect(() => {
    if (draftLoadedRef.current || !userId) return;
    draftLoadedRef.current = true;
    const saved = loadBatchDraft(userId);
    if (saved) {
      if (typeof saved.sharedCaption === 'string') setSharedCaption(saved.sharedCaption);
      if (saved.captions && typeof saved.captions === 'object') setCaptions(saved.captions);
      if (typeof saved.aiGenerated === 'boolean') setAiGenerated(saved.aiGenerated);
      if (saved.scheduleMode) setScheduleMode(saved.scheduleMode);
      if (saved.startDate) setStartDate(saved.startDate);
      if (saved.dailyTime) setDailyTime(saved.dailyTime);
      if (saved.sameDayDate) setSameDayDate(saved.sameDayDate);
      if (saved.sameDayInterval) setSameDayInterval(saved.sameDayInterval);
      if (saved.manualDates && typeof saved.manualDates === 'object') setManualDates(saved.manualDates);
      if (Array.isArray(saved.selectedAccountIds)) {
        const validIds = new Set(socialAccounts.map((a) => a.id));
        setSelectedAccountIds(saved.selectedAccountIds.filter((id) => validIds.has(id)));
      }
      if (Array.isArray(saved.batchMediaIds) && saved.batchMediaIds.length > 0) {
        const validUnscheduled = new Set(unscheduledMedia.map((m) => m.id));
        const restored = saved.batchMediaIds.filter((id) => validUnscheduled.has(id));
        if (restored.length > 0) {
          setSelectedOrderIds(restored);
        }
      }
      if (Array.isArray(saved.pendingResumables) && saved.pendingResumables.length > 0) {
        void (async () => {
          const verified: ResumableUploadRecord[] = [];
          for (const rec of saved.pendingResumables) {
            try {
              const st = await apiRequest<{
                uploadId: string;
                status: 'uploading' | 'completing' | 'completed';
                uploadedChunks: number[];
                receivedBytes: number;
                totalBytes: number;
                totalChunks: number;
                media?: PublicMediaItem;
              }>(`/api/media/upload/${encodeURIComponent(rec.uploadId)}/status`);
              if (st.status === 'completed' && st.media) {
                setSelectedOrderIds((prev) =>
                  prev.includes(st.media!.id) ? prev : [...prev, st.media!.id],
                );
              } else if (st.status === 'uploading') {
                verified.push({
                  ...rec,
                  uploadedChunks: st.uploadedChunks,
                  receivedBytes: st.receivedBytes,
                  totalChunks: st.totalChunks,
                });
              }
            } catch {
              // Session expired or removed on server — skip silently
            }
          }
          if (verified.length > 0) {
            setRecoveredResumables(verified);
            setMessage(
              `${verified.length} envio(s) interrompido(s) encontrado(s) no servidor. Selecione o mesmo arquivo para retomar sem duplicar — legenda, contas e datas já foram restauradas.`,
            );
          }
        })();
      }
    } else if (unscheduledMedia.length > 0) {
      setSelectedOrderIds(unscheduledMedia.map((m) => m.id));
    }
  }, [userId, socialAccounts, unscheduledMedia]);

  // Keep selectedOrderIds strictly isolated to valid unscheduled media (never pull in already-scheduled posts!)
  useEffect(() => {
    const validSet = new Set(unscheduledMedia.map((m) => m.id));
    setSelectedOrderIds((prev) => {
      const kept = prev.filter((id) => validSet.has(id));
      const added = unscheduledMedia.map((m) => m.id).filter((id) => !kept.includes(id));
      if (kept.length === prev.length && added.length === 0) return prev;
      return [...kept, ...added];
    });
  }, [unscheduledMedia]);

  // Keep selectedAccountIds valid
  useEffect(() => {
    const validIds = new Set(socialAccounts.map((a) => a.id));
    setSelectedAccountIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [socialAccounts]);

  // Persist draft automatically whenever form fields or resumables change
  useEffect(() => {
    if (!draftLoadedRef.current || !userId || successInfo) return;
    const activeResumables: ResumableUploadRecord[] = [
      ...recoveredResumables,
      ...uploadQueue
        .filter((q) => q.uploadId && q.status !== 'done' && q.status !== 'rejected')
        .map((q) => ({
          uploadId: q.uploadId!,
          filename: q.filename,
          size: q.size,
          lastModified: q.lastModified,
          mimeType: q.mimeType,
          totalChunks: q.progress.totalChunks || 1,
          uploadedChunks: [],
          receivedBytes: q.progress.uploadedBytes || 0,
          meta: { ...q.meta, thumb: '' },
          updatedAt: new Date().toISOString(),
        })),
    ];
    const dedupResumables = Array.from(
      new Map(activeResumables.map((r) => [r.uploadId, r])).values(),
    );
    saveBatchDraft(userId, {
      sharedCaption,
      captions,
      aiGenerated,
      scheduleMode,
      startDate,
      dailyTime,
      sameDayDate,
      sameDayInterval,
      manualDates,
      selectedAccountIds,
      batchMediaIds: selectedOrderIds,
      pendingResumables: dedupResumables,
      updatedAt: new Date().toISOString(),
    });
  }, [
    userId,
    sharedCaption,
    captions,
    aiGenerated,
    scheduleMode,
    startDate,
    dailyTime,
    sameDayDate,
    sameDayInterval,
    manualDates,
    selectedAccountIds,
    selectedOrderIds,
    recoveredResumables,
    uploadQueue,
    successInfo,
  ]);

  const mediaMap = useMemo(
    () => new Map(unscheduledMedia.map((m) => [m.id, m])),
    [unscheduledMedia],
  );
  const batchItems = useMemo(
    () =>
      selectedOrderIds
        .map((id) => mediaMap.get(id))
        .filter((m): m is PublicMediaItem => Boolean(m)),
    [selectedOrderIds, mediaMap],
  );

  const storagePct = Math.min(
    100,
    dashboard.storage.limitBytes > 0
      ? Math.round((dashboard.storage.usedBytes / dashboard.storage.limitBytes) * 100)
      : 0,
  );

  const hasActiveUpload = uploadQueue.some(
    (q) => q.status === 'validating' || q.status === 'uploading',
  );

  const computeScheduledIsoForIndex = (mediaId: string, idx: number): string => {
    if (scheduleMode === 'now') {
      return new Date(Date.now() + 15_000 + idx * 5_000).toISOString();
    }
    if (scheduleMode === 'daily') {
      const dateStr = addDaysToDateStr(startDate, idx);
      return toIsoFromSaoPaulo(dateStr, dailyTime);
    }
    if (scheduleMode === 'same_day') {
      if (sameDayInterval === 'fixed') {
        const slot = SAME_DAY_TIMES[idx % SAME_DAY_TIMES.length];
        const dayOffset = Math.floor(idx / SAME_DAY_TIMES.length);
        return toIsoFromSaoPaulo(addDaysToDateStr(sameDayDate, dayOffset), slot);
      }
      const stepHours = sameDayInterval === '2h' ? 2 : 3;
      const base = new Date(toIsoFromSaoPaulo(sameDayDate, dailyTime));
      return new Date(base.getTime() + idx * stepHours * 60 * 60 * 1000).toISOString();
    }
    const manual = manualDates[mediaId];
    const fallbackDate = addDaysToDateStr(startDate, idx);
    return toIsoFromSaoPaulo(manual?.date || fallbackDate, manual?.time || dailyTime);
  };

  const runUploadForQueueItem = async (item: UploadQueueItem) => {
    if (!item.file) return;
    pauseFlagsRef.current[item.localId] = false;

    setUploadQueue((prev) =>
      prev.map((q) =>
        q.localId === item.localId
          ? {
              ...q,
              status: 'uploading',
              error: undefined,
              errorCode: undefined,
              progress: { ...q.progress, phase: 'uploading' },
            }
          : q,
      ),
    );

    try {
      const res = await uploadFileChunkedResumable({
        file: item.file,
        meta: item.meta,
        shouldPause: () => Boolean(pauseFlagsRef.current[item.localId]),
        setAbortFn: (fn) => {
          abortFnsRef.current[item.localId] = fn;
        },
        onSessionUpdate: (rec) => {
          setUploadQueue((prev) =>
            prev.map((q) =>
              q.localId === item.localId ? { ...q, uploadId: rec.uploadId } : q,
            ),
          );
          setRecoveredResumables((prev) =>
            prev.filter(
              (r) =>
                !(
                  r.uploadId === rec.uploadId ||
                  (r.filename === rec.filename && r.size === rec.size && r.lastModified === rec.lastModified)
                ),
            ),
          );
        },
        onProgress: (snap) => {
          setUploadQueue((prev) =>
            prev.map((q) =>
              q.localId === item.localId
                ? {
                    ...q,
                    uploadId: snap.uploadId || q.uploadId,
                    progress: snap,
                  }
                : q,
            ),
          );
        },
      });

      onUpdate(res.dashboard);
      setSelectedOrderIds((prev) =>
        prev.includes(res.uploaded.id) ? prev : [...prev, res.uploaded.id],
      );
      setUploadQueue((prev) =>
        prev.map((q) =>
          q.localId === item.localId
            ? {
                ...q,
                status: 'done',
                mediaId: res.uploaded.id,
                error: undefined,
                progress: {
                  ...q.progress,
                  percent: 100,
                  uploadedBytes: q.size,
                  etaSec: 0,
                  phase: 'done',
                },
              }
            : q,
        ),
      );
      setRecoveredResumables((prev) =>
        prev.filter((r) => r.uploadId !== item.uploadId && r.filename !== item.filename),
      );
      setMessage(
        `${item.filename} (${formatBytes(item.size)}) enviado e criptografado com segurança.`,
      );
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null;
      const isPaused = apiErr?.code === 'PAUSED' || Boolean(pauseFlagsRef.current[item.localId]);
      setUploadQueue((prev) =>
        prev.map((q) =>
          q.localId === item.localId
            ? {
                ...q,
                status: isPaused ? 'paused' : 'error',
                error: isPaused
                  ? 'Envio pausado. Clique em Retomar para continuar de onde parou.'
                  : err instanceof Error
                    ? err.message
                    : 'Falha ao enviar parte do arquivo.',
                errorCode: apiErr?.code || (isPaused ? 'PAUSED' : 'UPLOAD_ERROR'),
                progress: {
                  ...q.progress,
                  phase: isPaused ? 'paused' : 'error',
                  speedBytesPerSec: 0,
                  etaSec: null,
                },
              }
            : q,
        ),
      );
      if (!isPaused) {
        setError(
          `Falha em "${item.filename}": ${
            err instanceof Error ? err.message : 'verifique sua conexão.'
          } Sua legenda, contas e datas continuam salvas.`,
        );
      }
    } finally {
      abortFnsRef.current[item.localId] = null;
    }
  };

  const handleSelectFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).slice(0, uploadLimits.maxFilesPerBatch);
    if (files.length === 0) return;
    setError('');
    setMessage('');
    setSuccessInfo(null);

    const placeholders: UploadQueueItem[] = files.map((file) => ({
      localId: makeLocalUploadId(),
      file,
      filename: file.name,
      size: file.size,
      lastModified: file.lastModified || 0,
      mimeType: file.type || '',
      meta: { thumb: '' },
      status: 'validating',
      progress: {
        percent: 0,
        uploadedBytes: 0,
        totalBytes: file.size,
        speedBytesPerSec: 0,
        etaSec: null,
        currentChunk: 0,
        totalChunks: Math.max(1, Math.ceil(file.size / uploadLimits.chunkSizeBytes)),
        phase: 'init',
      },
    }));

    setUploadQueue((prev) => [...placeholders, ...prev]);

    let queuedExtraBytes = uploadQueue
      .filter((q) => q.status === 'uploading' || q.status === 'queued')
      .reduce((acc, q) => acc + Math.max(0, q.size - q.progress.uploadedBytes), 0);

    const readyToUpload: UploadQueueItem[] = [];

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const placeholder = placeholders[i];
      const inspected = await inspectAndThumbnailFile(file);
      const validation = validateFileBeforeUpload(
        file,
        inspected,
        uploadLimits,
        dashboard.plan.name,
        queuedExtraBytes,
      );

      if (!validation.ok) {
        setUploadQueue((prev) =>
          prev.map((q) =>
            q.localId === placeholder.localId
              ? {
                  ...q,
                  mimeType: validation.resolvedMime,
                  meta: inspected,
                  status: 'rejected',
                  error: validation.reason,
                  errorCode: validation.code,
                  progress: { ...q.progress, phase: 'error' },
                }
              : q,
          ),
        );
        continue;
      }

      queuedExtraBytes += file.size;
      const updatedItem: UploadQueueItem = {
        ...placeholder,
        mimeType: validation.resolvedMime,
        meta: inspected,
        status: 'queued',
      };
      readyToUpload.push(updatedItem);
      setUploadQueue((prev) =>
        prev.map((q) => (q.localId === placeholder.localId ? updatedItem : q)),
      );
    }

    if (fileInputRef.current) fileInputRef.current.value = '';

    // Upload sequentially so RAM and mobile bandwidth stay smooth and predictable
    for (const item of readyToUpload) {
      await runUploadForQueueItem(item);
    }
  };

  const handlePauseUpload = (localId: string) => {
    pauseFlagsRef.current[localId] = true;
    abortFnsRef.current[localId]?.();
  };

  const handleResumeUpload = (item: UploadQueueItem) => {
    setError('');
    if (!item.file) {
      fileInputRef.current?.click();
      return;
    }
    void runUploadForQueueItem(item);
  };

  const handleCancelUpload = async (item: UploadQueueItem) => {
    pauseFlagsRef.current[item.localId] = true;
    abortFnsRef.current[item.localId]?.();
    if (item.uploadId && item.status !== 'done') {
      try {
        await apiRequest(`/api/media/upload/${encodeURIComponent(item.uploadId)}`, {
          method: 'DELETE',
        });
      } catch {
        // ignore cancel error
      }
    }
    setUploadQueue((prev) => prev.filter((q) => q.localId !== item.localId));
  };

  const handleDismissRecovered = async (rec: ResumableUploadRecord) => {
    setRecoveredResumables((prev) => prev.filter((r) => r.uploadId !== rec.uploadId));
    try {
      await apiRequest(`/api/media/upload/${encodeURIComponent(rec.uploadId)}`, {
        method: 'DELETE',
      });
    } catch {
      // ignore
    }
  };

  const handleImportDrive = async () => {
    setError('');
    setMessage('');
    setSuccessInfo(null);
    setImportingDrive(true);
    try {
      const res = await apiRequest<{ imported: PublicMediaItem[]; dashboard: DashboardSnapshot }>(
        '/api/media/import-drive',
        {
          method: 'POST',
          body: JSON.stringify({
            folderName: driveFolder || 'Posts do Mês',
            deleteFromDriveOnPublish: deleteFromDrive,
          }),
        },
      );
      onUpdate(res.dashboard);
      setMessage(`${res.imported.length} mídia(s) importada(s) do Google Drive.`);
      setShowDriveImport(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao importar do Google Drive.');
    } finally {
      setImportingDrive(false);
    }
  };

  // Reorder ONLY inside this new batch — NEVER modify/reorder already-scheduled media!
  const moveBatchItem = (from: number, to: number) => {
    if (to < 0 || to >= selectedOrderIds.length || from === to) return;
    const list = [...selectedOrderIds];
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    setSelectedOrderIds(list);
  };

  const handleRemoveFromBatch = async (id: string, deleteFromServer = false) => {
    // Safety guard: never allow deleting a media item tied to an active scheduled post
    if (scheduledMediaIds.has(id)) {
      setError('Esta mídia pertence a um agendamento salvo e está protegida.');
      return;
    }
    setSelectedOrderIds((prev) => prev.filter((item) => item !== id));
    if (deleteFromServer) {
      setError('');
      try {
        const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/media/${id}`, {
          method: 'DELETE',
        });
        onUpdate(res.dashboard);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Erro ao excluir mídia.');
      }
    }
  };

  const handleApplyCaptionToAll = () => {
    const trimmed = sharedCaption;
    const next: Record<string, string> = {};
    for (const item of batchItems) {
      next[item.id] = trimmed;
    }
    setCaptions(next);
    setMessage('Legenda aplicada a todas as mídias do lote.');
  };

  const toggleAccount = (id: string) => {
    setSelectedAccountIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const selectedAccounts = socialAccounts.filter((a) => selectedAccountIds.includes(a.id));
  const selectedTikTokOAuthAccount = useMemo(
    () => selectedAccounts.find((a) => a.provider === 'tiktok' && a.mode === 'oauth') || null,
    [selectedAccounts],
  );

  // Fetch official TikTok creator_info whenever Step 3 opens with a TikTok OAuth account
  useEffect(() => {
    if (step !== 3 || !selectedTikTokOAuthAccount) return;
    let active = true;
    setTtLoading(true);
    setTtLoadError('');
    setTtLoadErrorCode('');
    setTtCreatorInfo(null);
    setTtPrivacyLevel(''); // Always require explicit manual choice!
    setTtOwnerConfirmed(false);
    setTtGrantedScopes(selectedTikTokOAuthAccount.metaPermissions || []);

    const firstMediaCaption =
      batchItems[0] ? (captions[batchItems[0].id] ?? sharedCaption ?? '').trim() : sharedCaption.trim();
    setTtTitle((prev) => (prev.trim() ? prev : firstMediaCaption));

    void apiRequest<{
      ok: boolean;
      tiktokConfig?: TikTokConfig;
      grantedScopes?: string[];
      directPostAvailable?: boolean;
      creatorInfo?: TikTokCreatorInfo;
      errorCode?: string;
      error?: string;
    }>(`/api/accounts/${selectedTikTokOAuthAccount.id}/tiktok-creator-info`)
      .then((res) => {
        if (!active) return;
        if (res.tiktokConfig) setTtEffectiveCfg(res.tiktokConfig);
        if (Array.isArray(res.grantedScopes)) setTtGrantedScopes(res.grantedScopes);
        if (typeof res.directPostAvailable === 'boolean') {
          setTtDirectPostAvailable(res.directPostAvailable);
        }
        if (res.ok && res.creatorInfo) {
          setTtCreatorInfo(res.creatorInfo);
          if (res.creatorInfo.commentDisabled) setTtAllowComment(false);
          if (res.creatorInfo.duetDisabled) setTtAllowDuet(false);
          if (res.creatorInfo.stitchDisabled) setTtAllowStitch(false);
        } else {
          setTtLoadErrorCode(res.errorCode || 'CREATOR_INFO_ERROR');
          setTtLoadError(
            res.error || 'A API do TikTok não retornou as opções reais da conta (creator_info).',
          );
          if (res.directPostAvailable === false) {
            setTtDirectPostAvailable(false);
          }
        }
      })
      .catch((err) => {
        if (!active) return;
        setTtLoadErrorCode(
          err instanceof ApiError && err.code ? err.code : 'CREATOR_INFO_FETCH_FAILED',
        );
        setTtLoadError(
          err instanceof Error
            ? err.message
            : 'Erro ao consultar creator_info no TikTok. Publicação direta bloqueada por segurança.',
        );
      })
      .finally(() => {
        if (active) setTtLoading(false);
      });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, selectedTikTokOAuthAccount?.id, ttFetchAttempt]);

  const ttIsDirectPost = ttMode === 'direct_post';
  const ttAuditApproved = Boolean(ttEffectiveCfg?.auditApproved ?? dashboard.tiktokConfig?.auditApproved);
  const ttPrivacyOptions = ttCreatorInfo?.privacyLevelOptions || [];
  const ttMaxDurationSec = ttCreatorInfo?.maxVideoPostDurationSec || 600;
  const ttLongestVideoSec = useMemo(
    () =>
      batchItems.reduce(
        (max, item) => (typeof item.durationSec === 'number' && item.durationSec > max ? item.durationSec : max),
        0,
      ),
    [batchItems],
  );
  const ttExceedsDuration = Boolean(
    selectedTikTokOAuthAccount && ttCreatorInfo && ttLongestVideoSec > ttMaxDurationSec,
  );
  const ttMissingCommercialChoice =
    Boolean(selectedTikTokOAuthAccount) &&
    ttIsDirectPost &&
    ttCommercialEnabled &&
    !ttBrandOrganic &&
    !ttBrandContent;
  const ttBrandedWithSelfOnly =
    Boolean(selectedTikTokOAuthAccount) &&
    ttIsDirectPost &&
    ttCommercialEnabled &&
    ttBrandContent &&
    ttPrivacyLevel === 'SELF_ONLY';
  const ttHasVideo = batchItems.every((m) => m.mediaType === 'video');
  const ttDirectPostBlocked = Boolean(
    selectedTikTokOAuthAccount &&
      ttIsDirectPost &&
      (ttLoading ||
        Boolean(ttLoadError) ||
        !ttCreatorInfo ||
        !ttDirectPostAvailable ||
        !ttPrivacyLevel.trim() ||
        ttExceedsDuration ||
        ttMissingCommercialChoice ||
        ttBrandedWithSelfOnly ||
        !ttHasVideo),
  );
  const ttConfirmationBlocked = Boolean(
    selectedTikTokOAuthAccount && (!ttOwnerConfirmed || ttDirectPostBlocked),
  );

  const handleConfirmBatch = async () => {
    setError('');
    setMessage('');
    if (batchItems.length === 0) {
      setError('Envie ao menos 1 foto ou vídeo no passo 1.');
      setStep(1);
      return;
    }
    if (selectedAccountIds.length === 0) {
      setError('Escolha ao menos 1 conta de destino no passo 2.');
      setStep(2);
      return;
    }

    let builtTikTokConfig: TikTokDirectPostConfig | undefined;
    if (selectedTikTokOAuthAccount) {
      if (!ttHasVideo) {
        setError('O TikTok exige arquivo de vídeo (.mp4/.mov/.webm).');
        return;
      }
      if (ttIsDirectPost) {
        if (ttLoading || ttLoadError || !ttCreatorInfo) {
          setError(
            ttLoadError
              ? `Publicação direta bloqueada: ${ttLoadError}`
              : 'Aguarde a consulta de creator_info do TikTok antes de confirmar.',
          );
          return;
        }
        if (!ttPrivacyLevel.trim()) {
          setError('Escolha manualmente quem pode ver o vídeo (privacidade) antes de confirmar.');
          return;
        }
        if (ttExceedsDuration) {
          setError(
            `O vídeo selecionado (${Math.round(ttLongestVideoSec)}s) ultrapassa o limite permitido pela conta TikTok (${ttMaxDurationSec}s).`,
          );
          return;
        }
        if (ttMissingCommercialChoice) {
          setError('Marque "Sua marca" e/ou "Conteúdo patrocinado" na divulgação comercial.');
          return;
        }
        if (ttBrandedWithSelfOnly) {
          setError('Conteúdo patrocinado de terceiros não pode ser publicado como "Somente eu".');
          return;
        }
      }
      if (!ttOwnerConfirmed) {
        setError('Marque a confirmação explícita do dono da conta TikTok para continuar.');
        return;
      }
      builtTikTokConfig = {
        mode: ttMode,
        title: (ttTitle.trim() || sharedCaption.trim() || '').slice(0, 2200),
        privacyLevel: ttIsDirectPost ? ttPrivacyLevel : '',
        disableComment: ttIsDirectPost
          ? ttCreatorInfo?.commentDisabled
            ? true
            : !ttAllowComment
          : true,
        disableDuet: ttIsDirectPost
          ? ttCreatorInfo?.duetDisabled
            ? true
            : !ttAllowDuet
          : true,
        disableStitch: ttIsDirectPost
          ? ttCreatorInfo?.stitchDisabled
            ? true
            : !ttAllowStitch
          : true,
        brandContentToggle: ttIsDirectPost && ttCommercialEnabled ? ttBrandContent : false,
        brandOrganicToggle: ttIsDirectPost && ttCommercialEnabled ? ttBrandOrganic : false,
        isAigc: aiGenerated,
        confirmedByOwner: ttOwnerConfirmed,
        confirmedAt: new Date().toISOString(),
        creatorUsername:
          ttCreatorInfo?.creatorUsername || selectedTikTokOAuthAccount.handle.replace(/^@/, ''),
        creatorMaxDurationSec: ttCreatorInfo?.maxVideoPostDurationSec,
      };
    }

    setScheduling(true);
    try {
      const items = batchItems.map((media, idx) => {
        const rawCaption = (captions[media.id] ?? sharedCaption ?? '').trim();
        const effectiveCaption =
          selectedTikTokOAuthAccount && batchItems.length === 1 && ttTitle.trim()
            ? ttTitle.trim()
            : rawCaption;
        return {
          mediaId: media.id,
          scheduledAt: computeScheduledIsoForIndex(media.id, idx),
          baseCaption: effectiveCaption,
          accountIds: selectedAccountIds,
          aiGenerated,
          ...(builtTikTokConfig ? { tiktokConfig: builtTikTokConfig } : {}),
        };
      });
      const res = await apiRequest<{
        count: number;
        postIds?: string[];
        dashboard: DashboardSnapshot;
      }>('/api/posts/batch', {
        method: 'POST',
        body: JSON.stringify({ items }),
      });
      let latestDashboard = res.dashboard;
      const publishedResults: Array<{
        postId: string;
        status: string;
        results: PostResult[];
        lastError?: string;
      }> = [];

      if (scheduleMode === 'now' && res.count > 0) {
        const createdIds = Array.isArray(res.postIds) && res.postIds.length > 0 ? res.postIds : [];
        const newPosts =
          createdIds.length > 0
            ? createdIds
                .map((id) => latestDashboard.posts.find((p) => p.id === id))
                .filter((p): p is NonNullable<typeof p> => Boolean(p))
            : latestDashboard.posts
                .filter((p) => items.some((it) => it.mediaId === p.mediaId && p.status === 'scheduled'))
                .slice(-res.count);

        for (const p of newPosts) {
          try {
            const pubRes = await apiRequest<{
              post: { id: string; status: string; results: PostResult[]; lastError?: string } | null;
              dashboard: DashboardSnapshot;
            }>(`/api/posts/${p.id}/publish-now`, {
              method: 'POST',
              body: JSON.stringify({
                simulateError: false,
                ...(builtTikTokConfig ? { tiktokConfig: builtTikTokConfig } : {}),
              }),
            });
            latestDashboard = pubRes.dashboard;
            if (pubRes.post) {
              publishedResults.push({
                postId: pubRes.post.id,
                status: pubRes.post.status,
                results: pubRes.post.results || [],
                lastError: pubRes.post.lastError,
              });
            }
          } catch (pubErr) {
            publishedResults.push({
              postId: p.id,
              status: 'failed',
              results: [],
              lastError: pubErr instanceof Error ? pubErr.message : 'Erro ao publicar agora.',
            });
          }
        }
      }
      onUpdate(latestDashboard);
      clearBatchDraft(userId);
      setUploadQueue([]);
      setRecoveredResumables([]);
      setTtPrivacyLevel('');
      setTtOwnerConfirmed(false);
      setTtTitle('');
      setSuccessInfo({
        count: res.count,
        nextDateLabel: items[0] ? formatSpDateTimeShort(items[0].scheduledAt) : '—',
        publishedNow: scheduleMode === 'now',
        publishedResults: publishedResults.length > 0 ? publishedResults : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao confirmar agendamento.');
    } finally {
      setScheduling(false);
    }
  };

  if (successInfo) {
    const anyFailed = Boolean(
      successInfo.publishedResults?.some((pr) => pr.status === 'failed'),
    );
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-[#D8CEF0] bg-white p-6 sm:p-8">
        <div className="text-center">
          <div
            className={`mx-auto flex h-14 w-14 items-center justify-center rounded-full ${
              anyFailed ? 'bg-red-50 text-red-700' : 'bg-[#F0FDF4] text-[#15803D]'
            }`}
          >
            {anyFailed ? <AlertTriangle className="h-8 w-8" /> : <CheckCircle2 className="h-8 w-8" />}
          </div>
          <h2 className="mt-4 text-2xl font-bold text-[#140B24]">
            {successInfo.publishedNow
              ? anyFailed
                ? 'Envio concluído com falha'
                : `${successInfo.count} post(s) enviado(s)!`
              : `${successInfo.count} post(s) agendado(s) com sucesso!`}
          </h2>
          <p className="mt-2 text-sm text-[#584E6E]">
            {successInfo.publishedNow
              ? 'Confira abaixo o status real retornado por cada rede (também salvo na Fila/Histórico).'
              : `Próxima publicação prevista para ${successInfo.nextDateLabel} (horário de Brasília).`}
          </p>
        </div>

        {successInfo.publishedResults && successInfo.publishedResults.length > 0 && (
          <div className="mt-5 space-y-2.5 text-left">
            {successInfo.publishedResults.map((pr) => (
              <div
                key={pr.postId}
                className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-3 text-xs"
              >
                {pr.results.length === 0 ? (
                  <p className="text-red-700">{pr.lastError || 'Erro ao enviar post.'}</p>
                ) : (
                  <div className="space-y-2">
                    {pr.results.map((r) => {
                      const ttLabel =
                        r.provider === 'tiktok' && r.status === 'published'
                          ? r.tiktokStatus === 'draft_sent'
                            ? 'Rascunho enviado'
                            : r.tiktokStatus === 'publishing'
                              ? 'Publicando'
                              : r.tiktokStatus === 'private_restricted'
                                ? 'Privado/restrito'
                                : 'Publicado'
                          : r.status === 'published'
                            ? 'Publicado'
                            : 'Erro';
                      return (
                        <div key={`${pr.postId}-${r.accountId}`} className="space-y-0.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-[#140B24]">
                              {PROVIDER_META[r.provider].shortName} {r.handle}
                            </span>
                            <span
                              className={`font-semibold ${
                                r.status === 'failed'
                                  ? 'text-red-700'
                                  : r.tiktokStatus === 'private_restricted'
                                    ? 'text-amber-800'
                                    : 'text-[#15803D]'
                              }`}
                            >
                              {ttLabel}
                            </span>
                          </div>
                          {r.provider === 'tiktok' && r.tiktokPrivacyLevel && (
                            <p className="font-mono text-[11px] text-[#584E6E]">
                              Privacidade: {TIKTOK_PRIVACY_LABELS[r.tiktokPrivacyLevel] || r.tiktokPrivacyLevel}
                            </p>
                          )}
                          {(r.tiktokPublishId || r.externalPostId) && (
                            <p className="font-mono text-[11px] text-[#584E6E] break-all">
                              ID: {r.externalPostId || r.tiktokPublishId}
                            </p>
                          )}
                          {r.transcodeNotice && (
                            <p className="text-[11px] text-[#5B21B6]">{r.transcodeNotice}</p>
                          )}
                          {r.status === 'failed' && r.error && (
                            <p className="text-red-700">
                              {r.errorCode ? `[${r.errorCode}] ` : ''}
                              {r.error}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
          {onGoToQueue && (
            <button
              type="button"
              onClick={onGoToQueue}
              className="min-h-[48px] rounded-xl bg-[#A3E635] px-6 text-sm font-bold text-[#140B24] hover:bg-[#84CC16]"
            >
              Ver fila
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSuccessInfo(null);
              setStep(1);
              setSharedCaption('');
              setCaptions({});
              setSelectedOrderIds([]);
              setTtTitle('');
              setTtPrivacyLevel('');
              setTtOwnerConfirmed(false);
              setMessage('');
            }}
            className="min-h-[48px] rounded-xl border border-[#C9BEE0] bg-white px-6 text-sm font-semibold text-[#5B21B6] hover:bg-[#F4F2F8]"
          >
            Criar novo lote
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header + 3-Step Indicator */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[#140B24]">Novo lote</h2>
            <p className="mt-0.5 text-sm text-[#584E6E]">
              Envie fotos ou vídeos em partes seguras (até{' '}
              <strong className="text-[#140B24]">{uploadLimits.maxFileSizeMb} MB por arquivo</strong>), escolha as contas e confirme em 3 passos.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-mono text-xs text-[#584E6E] tabular-nums">
              Espaço: {formatBytes(dashboard.storage.usedBytes)} / {formatBytes(dashboard.storage.limitBytes)}
            </span>
            <button
              type="button"
              onClick={onGoToCalendar}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#D8CEF0] bg-[#F4F2F8] px-3 text-xs font-semibold text-[#5B21B6] hover:bg-[#E4DFEE]"
            >
              <Calendar className="h-3.5 w-3.5" />
              Arrastar no Calendário
            </button>
          </div>
        </div>

        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#F4F2F8]">
          <div
            className="h-full rounded-full bg-[#5B21B6] transition-all"
            style={{ width: `${Math.max(storagePct, dashboard.storage.usedBytes > 0 ? 3 : 0)}%` }}
          />
        </div>

        {protectedScheduledCount > 0 && (
          <p className="mt-2.5 flex items-center gap-1.5 text-xs text-[#584E6E]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#15803D]" />
            <span>
              <strong>{protectedScheduledCount} mídia(s) já agendada(s)</strong> estão isoladas e protegidas na Fila e no Calendário — este novo lote não altera nenhum agendamento salvo.
            </span>
          </p>
        )}

        <div className="mt-4 grid grid-cols-3 gap-2">
          {[
            { num: 1 as const, title: '1. Enviar fotos/vídeos' },
            { num: 2 as const, title: '2. Escolher contas' },
            { num: 3 as const, title: '3. Revisar e agendar' },
          ].map((s) => {
            const active = step === s.num;
            const done = step > s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => setStep(s.num)}
                className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-2 text-center text-xs font-bold transition-colors sm:text-sm ${
                  active
                    ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                    : done
                      ? 'border-[#D8CEF0] bg-[#F4F2F8] text-[#5B21B6]'
                      : 'border-[#E4DFEE] bg-white text-[#584E6E] hover:bg-[#FAFAFA]'
                }`}
              >
                {done && <Check className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">{s.title}</span>
              </button>
            );
          })}
        </div>
      </section>

      {message && (
        <p className="rounded-xl bg-[#F0FDF4] px-4 py-3 text-sm font-medium text-[#15803D]">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </p>
      )}

      {/* Recovered incomplete uploads after page reload */}
      {recoveredResumables.length > 0 && (
        <section className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div className="flex-1">
              <p className="text-sm font-bold text-amber-950">
                Envio interrompido recuperado após recarregar a página
              </p>
              <p className="mt-0.5 text-xs text-amber-900">
                Sua legenda, contas e datas continuam salvas. Escolha o mesmo arquivo abaixo para retomar exatamente de onde parou, sem duplicar mídia.
              </p>
            </div>
          </div>
          <div className="space-y-2 pt-1">
            {recoveredResumables.map((rec) => {
              const pct = rec.size > 0 ? Math.min(99, Math.round((rec.receivedBytes / rec.size) * 100)) : 0;
              return (
                <div
                  key={rec.uploadId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-[#140B24]">{rec.filename}</p>
                    <p className="font-mono text-[11px] text-[#584E6E] tabular-nums">
                      {formatBytes(rec.receivedBytes)} / {formatBytes(rec.size)} ({pct}% salvo no servidor · {rec.uploadedChunks.length}/{rec.totalChunks} partes)
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#5B21B6] px-3 text-xs font-bold text-white hover:bg-[#4C1D95]"
                    >
                      <Play className="h-3.5 w-3.5" />
                      Selecionar para retomar
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDismissRecovered(rec)}
                      className="min-h-[36px] rounded-lg px-2 text-xs font-semibold text-[#584E6E] hover:bg-[#F4F2F8]"
                    >
                      Descartar
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* STEP 1: Upload + Chunked Queue + Auto-Selected Numbered Grid + Schedule Mode */}
      {step === 1 && (
        <div className="space-y-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDraggingFiles(true);
            }}
            onDragLeave={() => setDraggingFiles(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDraggingFiles(false);
              if (e.dataTransfer.files?.length) {
                void handleSelectFiles(e.dataTransfer.files);
              }
            }}
            className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-colors sm:p-8 ${
              draggingFiles
                ? 'border-[#5B21B6] bg-[#F4F2F8]'
                : 'border-[#C9BEE0] bg-white hover:border-[#5B21B6]'
            }`}
          >
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#140B24] text-[#A3E635]">
              <Upload className="h-6 w-6" />
            </div>
            <h3 className="mt-3 text-lg font-bold text-[#140B24]">
              Envie suas fotos ou vídeos
            </h3>
            <p className="mt-1 max-w-xl text-sm text-[#584E6E]">
              Envio retomável em partes de{' '}
              <strong>{(uploadLimits.chunkSizeBytes / (1024 * 1024)).toFixed(0)} MB</strong>{' '}
              (sem travar em vídeos grandes). Se a internet cair, você retoma do ponto onde parou.
            </p>
            <div className="mt-2.5 flex flex-wrap justify-center gap-x-4 gap-y-1 font-mono text-[11px] text-[#584E6E] tabular-nums">
              <span>Limite por arquivo ({dashboard.plan.name}): <strong>{uploadLimits.maxFileSizeMb} MB</strong></span>
              <span>Espaço livre: <strong>{formatBytes(uploadLimits.storageRemainingBytes)}</strong></span>
              <span>Duração máx.: <strong>{Math.round(uploadLimits.maxVideoDurationSec / 60)} min</strong></span>
              <span>Formatos: <strong>JPG, PNG, WEBP, GIF, MP4, MOV, WEBM</strong></span>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.jpg,.jpeg,.png,.webp,.gif"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleSelectFiles(e.target.files);
              }}
            />
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[48px] rounded-xl bg-[#A3E635] px-6 text-sm font-bold text-[#140B24] hover:bg-[#84CC16]"
              >
                {hasActiveUpload ? 'Adicionar mais arquivos' : 'Escolher fotos e vídeos'}
              </button>
              <button
                type="button"
                onClick={() => setShowDriveImport((v) => !v)}
                className="inline-flex min-h-[48px] items-center gap-1.5 rounded-xl border border-[#D8CEF0] bg-white px-4 text-sm font-semibold text-[#5B21B6] hover:bg-[#F4F2F8]"
              >
                <FolderOpen className="h-4 w-4" />
                Google Drive
              </button>
            </div>
            <p className="mt-3 max-w-xl text-[11px] text-[#584E6E]">
              {uploadLimits.storageLocationLabel}
            </p>
          </div>

          {/* Active & Failed Resumable Upload Queue */}
          {uploadQueue.length > 0 && (
            <section className="space-y-2.5 rounded-2xl border border-[#E4DFEE] bg-white p-4">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-bold text-[#140B24]">
                  Progresso dos envios ({uploadQueue.length})
                </h4>
                {uploadQueue.every((q) => q.status === 'done' || q.status === 'rejected') && (
                  <button
                    type="button"
                    onClick={() => setUploadQueue([])}
                    className="text-xs font-semibold text-[#5B21B6] hover:underline"
                  >
                    Limpar concluídos
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {uploadQueue.map((item) => {
                  const resLabel =
                    item.meta.width && item.meta.height
                      ? `${item.meta.width}×${item.meta.height}`
                      : undefined;
                  const isDone = item.status === 'done';
                  const isErr = item.status === 'error' || item.status === 'rejected';
                  const isPaused = item.status === 'paused';
                  const isUploading = item.status === 'uploading';
                  return (
                    <div
                      key={item.localId}
                      className={`rounded-xl border p-3 ${
                        isErr
                          ? 'border-red-200 bg-red-50/70'
                          : isDone
                            ? 'border-emerald-200 bg-[#F0FDF4]'
                            : isPaused
                              ? 'border-amber-200 bg-amber-50/60'
                              : 'border-[#E4DFEE] bg-[#FAFAFA]'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {item.mimeType.startsWith('video/') ? (
                              <Video className="h-4 w-4 shrink-0 text-[#5B21B6]" />
                            ) : (
                              <ImageIcon className="h-4 w-4 shrink-0 text-[#5B21B6]" />
                            )}
                            <p className="truncate text-xs font-bold text-[#140B24]" title={item.filename}>
                              {item.filename}
                            </p>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-[#584E6E] tabular-nums">
                            <span>{formatBytes(item.size)}</span>
                            {item.meta.durationSec ? (
                              <span>Duração: {formatDurationPtBr(item.meta.durationSec)}</span>
                            ) : null}
                            {resLabel ? <span>{resLabel}</span> : null}
                            {item.meta.aspectRatioLabel ? <span>{item.meta.aspectRatioLabel}</span> : null}
                            {item.progress.totalChunks > 1 && !isDone && item.status !== 'rejected' && (
                              <span>
                                Parte {Math.min(item.progress.currentChunk || 1, item.progress.totalChunks)}/
                                {item.progress.totalChunks}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isUploading && (
                            <button
                              type="button"
                              onClick={() => handlePauseUpload(item.localId)}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C9BEE0] bg-white px-2.5 text-xs font-semibold text-[#140B24] hover:bg-[#F4F2F8]"
                            >
                              <Pause className="h-3.5 w-3.5" />
                              Pausar
                            </button>
                          )}
                          {(isPaused || (item.status === 'error' && item.file)) && (
                            <button
                              type="button"
                              onClick={() => handleResumeUpload(item)}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#5B21B6] px-2.5 text-xs font-bold text-white hover:bg-[#4C1D95]"
                            >
                              {isPaused ? <Play className="h-3.5 w-3.5" /> : <RotateCcw className="h-3.5 w-3.5" />}
                              {isPaused ? 'Retomar' : 'Tentar de novo'}
                            </button>
                          )}
                          {!isDone && (
                            <button
                              type="button"
                              onClick={() => void handleCancelUpload(item)}
                              aria-label={`Remover ${item.filename}`}
                              className="flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg text-[#584E6E] hover:bg-white hover:text-red-700"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      {item.status !== 'rejected' && (
                        <div className="mt-2.5">
                          <div className="h-2 w-full overflow-hidden rounded-full bg-[#E4DFEE]">
                            <div
                              className={`h-full rounded-full transition-all ${
                                isDone
                                  ? 'bg-[#15803D]'
                                  : isErr
                                    ? 'bg-red-600'
                                    : isPaused
                                      ? 'bg-amber-500'
                                      : 'bg-[#5B21B6]'
                              }`}
                              style={{ width: `${Math.max(item.progress.percent, isUploading ? 2 : 0)}%` }}
                            />
                          </div>
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                            <span className="font-semibold text-[#140B24]">
                              {item.status === 'validating'
                                ? 'Validando arquivo...'
                                : item.status === 'queued'
                                  ? 'Na fila para envio'
                                  : item.progress.phase === 'completing'
                                    ? '99% · Finalizando e criptografando...'
                                    : isDone
                                      ? '100% · Enviado e criptografado'
                                      : isPaused
                                        ? `${item.progress.percent}% · Pausado (${formatBytes(item.progress.uploadedBytes)} salvos)`
                                        : isErr
                                          ? `${item.progress.percent}% · Interrompido`
                                          : `${item.progress.percent}% · ${formatBytes(item.progress.uploadedBytes)} / ${formatBytes(item.size)}`}
                            </span>
                            {isUploading && item.progress.phase === 'uploading' && (
                              <span className="text-[#584E6E]">
                                {formatSpeedPtBr(item.progress.speedBytesPerSec)} · Resta{' '}
                                {formatEtaPtBr(item.progress.etaSec)}
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {item.error && (
                        <p className="mt-2 text-xs font-medium text-red-700">{item.error}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {showDriveImport && (
            <div className="rounded-2xl border border-[#E4DFEE] bg-white p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <label htmlFor="drive-folder" className="block text-xs font-semibold text-[#584E6E]">
                    Pasta no Google Drive
                  </label>
                  <input
                    id="drive-folder"
                    type="text"
                    value={driveFolder}
                    onChange={(e) => setDriveFolder(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[#C9BEE0] px-3 text-sm"
                  />
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-[#584E6E]">
                  <input
                    type="checkbox"
                    checked={deleteFromDrive}
                    onChange={(e) => setDeleteFromDrive(e.target.checked)}
                    className="h-4 w-4 accent-[#5B21B6]"
                  />
                  Apagar no Drive após publicar
                </label>
                <button
                  type="button"
                  disabled={importingDrive}
                  onClick={() => void handleImportDrive()}
                  className="min-h-[44px] shrink-0 rounded-xl bg-[#5B21B6] px-4 text-sm font-semibold text-white hover:bg-[#4C1D95] disabled:opacity-60"
                >
                  {importingDrive ? 'Importando...' : 'Importar 3 exemplos'}
                </button>
              </div>
            </div>
          )}

          {/* Quick Schedule Mode + Shared Caption */}
          {batchItems.length > 0 && (
            <section className="space-y-4 rounded-2xl border border-[#E4DFEE] bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[#140B24]">
                  Como você quer agendar este lote?
                </h3>
                <span className="font-mono text-xs font-semibold text-[#5B21B6] tabular-nums">
                  {batchItems.length} mídia(s) nova(s) selecionada(s)
                </span>
              </div>

              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <button
                  type="button"
                  onClick={() => setScheduleMode('daily')}
                  className={`min-h-[48px] rounded-xl border px-3 py-2 text-left text-xs font-bold transition-colors ${
                    scheduleMode === 'daily'
                      ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                      : 'border-[#E4DFEE] bg-[#FAFAFA] text-[#140B24] hover:bg-[#F4F2F8]'
                  }`}
                >
                  <Sparkles className="mb-1 h-3.5 w-3.5" />
                  Agendar 1 por dia às {dailyTime}
                </button>
                <button
                  type="button"
                  onClick={() => setScheduleMode('now')}
                  className={`min-h-[48px] rounded-xl border px-3 py-2 text-left text-xs font-bold transition-colors ${
                    scheduleMode === 'now'
                      ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                      : 'border-[#E4DFEE] bg-[#FAFAFA] text-[#140B24] hover:bg-[#F4F2F8]'
                  }`}
                >
                  <Send className="mb-1 h-3.5 w-3.5" />
                  Postar agora
                </button>
                <button
                  type="button"
                  onClick={() => setScheduleMode('same_day')}
                  className={`min-h-[48px] rounded-xl border px-3 py-2 text-left text-xs font-bold transition-colors ${
                    scheduleMode === 'same_day'
                      ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                      : 'border-[#E4DFEE] bg-[#FAFAFA] text-[#140B24] hover:bg-[#F4F2F8]'
                  }`}
                >
                  <Calendar className="mb-1 h-3.5 w-3.5" />
                  Mesmo dia em horários diferentes
                </button>
                <button
                  type="button"
                  onClick={() => setScheduleMode('manual')}
                  className={`min-h-[48px] rounded-xl border px-3 py-2 text-left text-xs font-bold transition-colors ${
                    scheduleMode === 'manual'
                      ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                      : 'border-[#E4DFEE] bg-[#FAFAFA] text-[#140B24] hover:bg-[#F4F2F8]'
                  }`}
                >
                  Editar datas manualmente
                </button>
              </div>

              {scheduleMode === 'daily' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#584E6E]">
                      Data inicial
                    </label>
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-[#C9BEE0] px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#584E6E]">
                      Horário diário (Brasília)
                    </label>
                    <input
                      type="time"
                      value={dailyTime}
                      onChange={(e) => setDailyTime(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-[#C9BEE0] px-3 text-sm"
                    />
                  </div>
                </div>
              )}

              {scheduleMode === 'same_day' && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#584E6E]">Dia</label>
                    <input
                      type="date"
                      value={sameDayDate}
                      onChange={(e) => setSameDayDate(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-[#C9BEE0] px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#584E6E]">
                      Primeiro horário
                    </label>
                    <input
                      type="time"
                      value={dailyTime}
                      onChange={(e) => setDailyTime(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-[#C9BEE0] px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#584E6E]">Intervalo</label>
                    <select
                      value={sameDayInterval}
                      onChange={(e) => setSameDayInterval(e.target.value as typeof sameDayInterval)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-[#C9BEE0] bg-white px-3 text-sm"
                    >
                      <option value="2h">A cada 2 horas</option>
                      <option value="3h">A cada 3 horas</option>
                      <option value="fixed">Horários fixos (08h, 11h, 14h...)</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Shared caption */}
              <div className="border-t border-[#E4DFEE] pt-4">
                <label className="block text-xs font-semibold text-[#584E6E]">
                  Legenda padrão para o lote
                </label>
                <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
                  <textarea
                    rows={2}
                    value={sharedCaption}
                    onChange={(e) => setSharedCaption(e.target.value)}
                    placeholder="Escreva uma legenda para aplicar em todas as fotos ou edite cada uma abaixo."
                    className="flex-1 rounded-xl border border-[#C9BEE0] p-3 text-sm focus:border-[#5B21B6] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleApplyCaptionToAll}
                    className="min-h-[44px] shrink-0 rounded-xl border border-[#D8CEF0] bg-[#F4F2F8] px-4 text-xs font-bold text-[#5B21B6] hover:bg-[#E4DFEE]"
                  >
                    Aplicar legenda para todas
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Numbered Batch Grid (Strictly New / Unscheduled Media Only) */}
          {batchItems.length === 0 ? (
            <div className="rounded-2xl border border-[#E4DFEE] bg-white p-8 text-center">
              <p className="text-sm font-semibold text-[#140B24]">
                Nenhuma mídia nova neste lote ainda.
              </p>
              <p className="mt-1 text-xs text-[#584E6E]">
                Envie fotos ou vídeos acima — eles serão validados, enviados em partes de 4 MB e adicionados aqui sem mexer em agendamentos existentes.
              </p>
            </div>
          ) : (
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[#140B24]">
                  Ordem de publicação do novo lote ({batchItems.length})
                </h3>
                <p className="text-xs text-[#584E6E]">
                  Arraste os cards ou use as setas para mudar a ordem (isolado dos agendamentos salvos).
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {batchItems.map((item, idx) => {
                  const calcIso = computeScheduledIsoForIndex(item.id, idx);
                  const manual = manualDates[item.id] || {
                    date: addDaysToDateStr(startDate, idx),
                    time: dailyTime,
                  };
                  return (
                    <article
                      key={item.id}
                      draggable
                      onDragStart={() => setDragIndex(idx)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (dragIndex !== null && dragIndex !== idx) {
                          moveBatchItem(dragIndex, idx);
                        }
                        setDragIndex(null);
                      }}
                      className="flex flex-col overflow-hidden rounded-2xl border border-[#E4DFEE] bg-white"
                    >
                      <div className="relative aspect-[16/10] bg-[#140B24]">
                        <img
                          src={item.thumbUrl}
                          alt={item.filename}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute left-2 top-2 rounded-md bg-[#140B24]/85 px-2.5 py-1 font-mono text-xs font-bold text-[#A3E635] tabular-nums">
                          {idx + 1}
                        </span>
                        <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-[#140B24]/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-white tabular-nums">
                          {item.mediaType === 'video' ? (
                            <Video className="h-3 w-3" />
                          ) : (
                            <ImageIcon className="h-3 w-3" />
                          )}
                          {scheduleMode === 'now' ? 'Agora' : formatSpDateTimeShort(calcIso)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleRemoveFromBatch(item.id, true)}
                          aria-label={`Remover ${item.filename}`}
                          className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-lg bg-[#140B24]/80 text-white hover:bg-red-600"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="flex flex-1 flex-col gap-2.5 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <p className="truncate text-xs font-bold text-[#140B24]" title={item.filename}>
                            {item.filename}
                          </p>
                          <span className="shrink-0 font-mono text-[11px] text-[#584E6E] tabular-nums">
                            {formatBytes(item.originalSizeBytes)}
                          </span>
                        </div>
                        {(item.durationSec || (item.width && item.height)) && (
                          <p className="font-mono text-[10px] text-[#584E6E] tabular-nums">
                            {[
                              item.durationSec ? `Duração ${formatDurationPtBr(item.durationSec)}` : null,
                              item.width && item.height ? `${item.width}×${item.height}` : null,
                              item.aspectRatioLabel || null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}

                        {scheduleMode === 'manual' && (
                          <div className="grid grid-cols-2 gap-1.5">
                            <input
                              type="date"
                              value={manual.date}
                              onChange={(e) =>
                                setManualDates((prev) => ({
                                  ...prev,
                                  [item.id]: { date: e.target.value, time: manual.time },
                                }))
                              }
                              className="min-h-[38px] rounded-lg border border-[#C9BEE0] px-2 text-xs"
                            />
                            <input
                              type="time"
                              value={manual.time}
                              onChange={(e) =>
                                setManualDates((prev) => ({
                                  ...prev,
                                  [item.id]: { date: manual.date, time: e.target.value },
                                }))
                              }
                              className="min-h-[38px] rounded-lg border border-[#C9BEE0] px-2 text-xs"
                            />
                          </div>
                        )}

                        <textarea
                          rows={2}
                          value={captions[item.id] ?? sharedCaption}
                          onChange={(e) =>
                            setCaptions((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Legenda deste post..."
                          className="w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-2 text-xs text-[#140B24] focus:border-[#5B21B6] focus:bg-white focus:outline-none"
                        />

                        <div className="mt-auto flex items-center justify-between border-t border-[#E4DFEE] pt-2">
                          <div className="flex items-center gap-1">
                            <span className="hidden cursor-grab text-[#584E6E] sm:inline-flex">
                              <GripVertical className="h-4 w-4" />
                            </span>
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveBatchItem(idx, idx - 1)}
                              aria-label="Mover para antes"
                              className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[#584E6E] hover:bg-[#F4F2F8] disabled:opacity-30"
                            >
                              <ArrowUp className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === batchItems.length - 1}
                              onClick={() => moveBatchItem(idx, idx + 1)}
                              aria-label="Mover para depois"
                              className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[#584E6E] hover:bg-[#F4F2F8] disabled:opacity-30"
                            >
                              <ArrowDown className="h-4 w-4" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRemoveFromBatch(item.id, true)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 text-xs font-semibold text-red-700 hover:bg-red-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Excluir
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#A3E635] px-6 text-sm font-bold text-[#140B24] hover:bg-[#84CC16]"
                >
                  Próximo: escolher contas
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </section>
          )}
        </div>
      )}

      {/* STEP 2: Grouped Destination Accounts */}
      {step === 2 && (
        <section className="space-y-4 rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-lg font-bold text-[#140B24]">Onde este lote vai publicar?</h3>
              <p className="text-sm text-[#584E6E]">
                As contas estão agrupadas por cliente/Página. Cada rede publica de forma independente.
              </p>
            </div>
            {socialAccounts.length > 0 && (
              <div className="flex items-center gap-2 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setSelectedAccountIds(socialAccounts.map((a) => a.id))}
                  className="min-h-[36px] rounded-lg px-2 text-[#5B21B6] hover:bg-[#F4F2F8]"
                >
                  Marcar todas
                </button>
                <span className="text-[#C9BEE0]">·</span>
                <button
                  type="button"
                  onClick={() => setSelectedAccountIds([])}
                  className="min-h-[36px] rounded-lg px-2 text-[#584E6E] hover:bg-[#F4F2F8]"
                >
                  Limpar
                </button>
              </div>
            )}
          </div>

          {accountGroups.length === 0 ? (
            <div className="rounded-xl bg-[#F4F2F8] p-5 text-sm text-[#584E6E]">
              Nenhuma rede social vinculada ainda. Vá para a aba <strong>Contas</strong> para conectar suas Páginas e perfis.
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {accountGroups.map((group) => {
                const groupIds = group.accounts.map((a) => a.id);
                const allSelected = groupIds.every((id) => selectedAccountIds.includes(id));
                return (
                  <div
                    key={group.key}
                    className="rounded-2xl border border-[#E4DFEE] bg-[#FAFAFA] p-4"
                  >
                    <div className="mb-3 flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="truncate text-sm font-bold text-[#140B24]">{group.label}</h4>
                        {group.subtitle && (
                          <p className="font-mono text-[11px] text-[#584E6E]">{group.subtitle}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedAccountIds((prev) =>
                            allSelected
                              ? prev.filter((id) => !groupIds.includes(id))
                              : Array.from(new Set([...prev, ...groupIds])),
                          )
                        }
                        className="min-h-[34px] shrink-0 rounded-lg border border-[#D8CEF0] bg-white px-2.5 text-[11px] font-semibold text-[#5B21B6] hover:bg-[#F4F2F8]"
                      >
                        {allSelected ? 'Desmarcar grupo' : 'Só este grupo'}
                      </button>
                    </div>

                    <div className="space-y-2">
                      {group.accounts.map((acc) => {
                        const selected = selectedAccountIds.includes(acc.id);
                        return (
                          <button
                            key={acc.id}
                            type="button"
                            onClick={() => toggleAccount(acc.id)}
                            className={`flex min-h-[56px] w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition-colors ${
                              selected
                                ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                                : 'border-[#E4DFEE] bg-white text-[#140B24] hover:border-[#C9BEE0]'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <AccountBadge
                                provider={acc.provider}
                                displayName={acc.displayName}
                                handle={acc.handle}
                                avatarUrl={acc.avatarUrl}
                                accountType={acc.accountType}
                                mode={acc.mode}
                                size="sm"
                                inverted={selected}
                              />
                              <p
                                className={`mt-1 truncate pl-9 font-mono text-[10px] tabular-nums ${
                                  selected ? 'text-white/80' : 'text-[#584E6E]'
                                }`}
                              >
                                {PROVIDER_META[acc.provider].shortName} · ID: {maskOfficialId(acc.externalId)}
                              </p>
                            </div>
                            <span
                              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${
                                selected
                                  ? 'border-[#A3E635] bg-[#A3E635] text-[#140B24]'
                                  : 'border-[#C9BEE0] bg-white'
                              }`}
                            >
                              {selected && <Check className="h-4 w-4" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {selectedAccounts.length > 0 && (
            <div className="rounded-xl bg-[#F4F2F8] p-3.5 text-xs text-[#140B24]">
              <strong>Resumo do destino:</strong> {batchItems.length} post(s) serão publicados em{' '}
              <strong>
                {selectedAccounts
                  .map((a) => `${PROVIDER_META[a.provider].shortName} (${a.handle})`)
                  .join(', ')}
              </strong>
              .
            </div>
          )}

          <div className="flex flex-wrap justify-between gap-2 border-t border-[#E4DFEE] pt-4">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex min-h-[48px] items-center gap-1.5 rounded-xl border border-[#C9BEE0] bg-white px-5 text-sm font-semibold text-[#140B24] hover:bg-[#FAFAFA]"
            >
              <ArrowLeft className="h-4 w-4" />
              Voltar
            </button>
            <button
              type="button"
              disabled={selectedAccountIds.length === 0 || batchItems.length === 0}
              onClick={() => setStep(3)}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#A3E635] px-6 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-50"
            >
              Revisar e agendar
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </section>
      )}

      {/* STEP 3: Simple Final Review + Confirm */}
      {step === 3 && (
        <section className="space-y-4 rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6">
          <div>
            <h3 className="text-lg font-bold text-[#140B24]">Revisar e confirmar</h3>
            <p className="text-sm text-[#584E6E]">
              Confira data, horário, contas e legenda antes de confirmar os {batchItems.length} post(s).
            </p>
          </div>

          <div className="divide-y divide-[#E4DFEE] rounded-xl border border-[#E4DFEE]">
            {batchItems.map((item, idx) => {
              const iso = computeScheduledIsoForIndex(item.id, idx);
              const caption = (captions[item.id] ?? sharedCaption ?? '').trim();
              return (
                <div key={item.id} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs font-bold text-[#5B21B6] tabular-nums">
                      {idx + 1}.
                    </span>
                    <img
                      src={item.thumbUrl}
                      alt={item.filename}
                      referrerPolicy="no-referrer"
                      className="h-14 w-14 shrink-0 rounded-lg border border-[#E4DFEE] object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-xs font-bold text-[#140B24] tabular-nums">
                      {scheduleMode === 'now'
                        ? 'Publicar agora'
                        : `${formatSpDateTimeShort(iso)} (Brasília)`}
                      <span className="ml-2 font-normal text-[#584E6E]">
                        {formatBytes(item.originalSizeBytes)}
                        {item.durationSec ? ` · ${formatDurationPtBr(item.durationSec)}` : ''}
                      </span>
                    </p>
                    <p className="mt-0.5 truncate text-xs text-[#584E6E]">
                      {selectedAccounts
                        .map((a) => `${PROVIDER_META[a.provider].shortName} ${a.handle}`)
                        .join(' · ')}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-[#1B1429]">
                      {caption || <em className="text-[#584E6E]">Sem legenda</em>}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Mandatory TikTok Direct Post Configuration & creator_info */}
          {selectedTikTokOAuthAccount && (
            <div className="space-y-4 rounded-2xl border border-[#5B21B6] bg-[#FAFAFA] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-[#140B24]">
                    Configuração obrigatória — TikTok Direct Post
                  </h4>
                  <p className="text-xs text-[#584E6E]">
                    Opções carregadas diretamente de <code>creator_info/query/</code> da conta selecionada.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={ttLoading}
                  onClick={() => setTtFetchAttempt((n) => n + 1)}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#D8CEF0] bg-white px-3 text-xs font-semibold text-[#5B21B6] hover:bg-[#F4F2F8] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${ttLoading ? 'animate-spin' : ''}`} />
                  Atualizar opções
                </button>
              </div>

              {/* Creator identity */}
              <div className="flex items-center gap-3 rounded-xl border border-[#E4DFEE] bg-white p-3">
                {ttCreatorInfo?.creatorAvatarUrl || selectedTikTokOAuthAccount.avatarUrl ? (
                  <img
                    src={ttCreatorInfo?.creatorAvatarUrl || selectedTikTokOAuthAccount.avatarUrl}
                    alt={ttCreatorInfo?.creatorNickname || selectedTikTokOAuthAccount.displayName}
                    referrerPolicy="no-referrer"
                    className="h-11 w-11 rounded-full object-cover"
                  />
                ) : (
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#140B24] text-xs font-bold text-white">
                    TT
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-[#140B24]">
                    {ttCreatorInfo?.creatorNickname || selectedTikTokOAuthAccount.displayName}
                  </p>
                  <p className="truncate font-mono text-xs text-[#584E6E]">
                    @{ttCreatorInfo?.creatorUsername || selectedTikTokOAuthAccount.handle.replace(/^@/, '')}
                    {ttEffectiveCfg
                      ? ` · ${ttEffectiveCfg.environment === 'production' ? 'Production' : 'Sandbox'}`
                      : ''}
                    {ttCreatorInfo ? ` · Máx. ${ttMaxDurationSec}s` : ''}
                  </p>
                  {ttGrantedScopes.length > 0 && (
                    <p className="mt-0.5 truncate font-mono text-[10px] text-[#5B21B6]">
                      Escopos: {ttGrantedScopes.join(', ')}
                    </p>
                  )}
                </div>
              </div>

              {/* Pre-audit warning */}
              {!ttAuditApproved && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <p>
                    <strong>Pré-auditoria TikTok:</strong> antes da aprovação final da auditoria, o
                    TikTok pode restringir a visualização (ex.: privado / <code>SELF_ONLY</code>) e
                    aplicar limites de envio.
                  </p>
                </div>
              )}

              {/* Mode toggle */}
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={!ttDirectPostAvailable}
                  onClick={() => setTtMode('direct_post')}
                  className={`rounded-xl border p-3 text-left text-xs ${
                    ttIsDirectPost
                      ? 'border-[#5B21B6] bg-white text-[#140B24] ring-1 ring-[#5B21B6]'
                      : 'border-[#E4DFEE] bg-white text-[#584E6E]'
                  } disabled:opacity-50`}
                >
                  <p className="flex items-center gap-1.5 font-bold text-[#140B24]">
                    <Send className="h-3.5 w-3.5 text-[#5B21B6]" />
                    Publicar direto (Direct Post)
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#584E6E]">
                    Usa <code>video.publish</code> com as escolhas abaixo.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setTtMode('upload_draft')}
                  className={`rounded-xl border p-3 text-left text-xs ${
                    !ttIsDirectPost
                      ? 'border-[#5B21B6] bg-white text-[#140B24] ring-1 ring-[#5B21B6]'
                      : 'border-[#E4DFEE] bg-white text-[#584E6E]'
                  }`}
                >
                  <p className="flex items-center gap-1.5 font-bold text-[#140B24]">
                    <Lock className="h-3.5 w-3.5 text-[#5B21B6]" />
                    Enviar como rascunho
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#584E6E]">
                    Usa <code>video.upload</code> (caixa de entrada do app TikTok).
                  </p>
                </button>
              </div>

              {ttLoading && (
                <div className="flex items-center gap-2 rounded-xl bg-white p-3 text-xs text-[#5B21B6]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Consultando <code>creator_info/query/</code> oficial no TikTok...
                </div>
              )}

              {ttLoadError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-bold">
                      Falha ao consultar creator_info ({ttLoadErrorCode || 'ERRO'}) — Direct Post bloqueado
                    </p>
                    <p className="mt-0.5">{ttLoadError}</p>
                    <p className="mt-1 text-[11px]">
                      Nenhum valor padrão oculto é usado. Corrija o erro e clique em &ldquo;Atualizar opções&rdquo;.
                    </p>
                  </div>
                </div>
              )}

              {!ttHasVideo && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700"
                >
                  O TikTok exige arquivo de vídeo (.mp4/.mov/.webm). Remova imagens do lote para publicar no TikTok.
                </div>
              )}

              {ttExceedsDuration && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700"
                >
                  O vídeo ({Math.round(ttLongestVideoSec)}s) ultrapassa o limite permitido nesta conta
                  TikTok ({ttMaxDurationSec}s).
                </div>
              )}

              {/* Editable Caption / Title */}
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-[#140B24]" htmlFor="upload-tt-caption">
                    Legenda editável (TikTok)
                  </label>
                  <span className="font-mono text-[11px] text-[#584E6E] tabular-nums">
                    {ttTitle.length}/2200
                  </span>
                </div>
                <textarea
                  id="upload-tt-caption"
                  rows={2}
                  maxLength={2200}
                  value={ttTitle}
                  onChange={(e) => setTtTitle(e.target.value)}
                  placeholder="Digite a legenda e #hashtags do vídeo..."
                  className="mt-1 w-full rounded-xl border border-[#C9BEE0] bg-white px-3 py-2 text-sm text-[#140B24] focus:border-[#5B21B6] focus:outline-none"
                />
              </div>

              {/* Direct Post Options */}
              {ttIsDirectPost && (
                <div className="space-y-4">
                  {/* Privacy — NO pre-selection */}
                  <div>
                    <label className="text-xs font-bold text-[#140B24]" htmlFor="upload-tt-privacy">
                      Quem pode ver este vídeo? (obrigatório) <span className="text-red-600">*</span>
                    </label>
                    <select
                      id="upload-tt-privacy"
                      value={ttPrivacyLevel}
                      disabled={ttLoading || Boolean(ttLoadError) || ttPrivacyOptions.length === 0}
                      onChange={(e) => setTtPrivacyLevel(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-[#C9BEE0] bg-white px-3 text-sm text-[#140B24] focus:border-[#5B21B6] focus:outline-none disabled:bg-[#F3F4F6]"
                    >
                      <option value="">Selecione manualmente a privacidade...</option>
                      {ttPrivacyOptions.map((opt) => (
                        <option key={opt} value={opt}>
                          {TIKTOK_PRIVACY_LABELS[opt] || opt}
                        </option>
                      ))}
                    </select>
                    {!ttPrivacyLevel && !ttLoading && !ttLoadError && (
                      <p className="mt-1 text-[11px] font-semibold text-amber-800">
                        Nenhuma privacidade é pré-marcada. Escolha uma opção para liberar o envio.
                      </p>
                    )}
                  </div>

                  {/* Interactions */}
                  <div>
                    <p className="text-xs font-bold text-[#140B24]">Interações permitidas</p>
                    <div className="mt-1.5 grid gap-2 sm:grid-cols-3">
                      <label className="flex items-center gap-2 rounded-xl border border-[#E4DFEE] bg-white px-3 py-2.5 text-xs text-[#1B1429]">
                        <input
                          type="checkbox"
                          checked={ttAllowComment}
                          disabled={
                            Boolean(ttCreatorInfo?.commentDisabled) ||
                            ttLoading ||
                            Boolean(ttLoadError) ||
                            !ttCreatorInfo
                          }
                          onChange={(e) => setTtAllowComment(e.target.checked)}
                          className="h-4 w-4 accent-[#5B21B6]"
                        />
                        <span>Permitir comentários</span>
                      </label>
                      <label className="flex items-center gap-2 rounded-xl border border-[#E4DFEE] bg-white px-3 py-2.5 text-xs text-[#1B1429]">
                        <input
                          type="checkbox"
                          checked={ttAllowDuet}
                          disabled={
                            Boolean(ttCreatorInfo?.duetDisabled) ||
                            ttLoading ||
                            Boolean(ttLoadError) ||
                            !ttCreatorInfo
                          }
                          onChange={(e) => setTtAllowDuet(e.target.checked)}
                          className="h-4 w-4 accent-[#5B21B6]"
                        />
                        <span>Permitir dueto</span>
                      </label>
                      <label className="flex items-center gap-2 rounded-xl border border-[#E4DFEE] bg-white px-3 py-2.5 text-xs text-[#1B1429]">
                        <input
                          type="checkbox"
                          checked={ttAllowStitch}
                          disabled={
                            Boolean(ttCreatorInfo?.stitchDisabled) ||
                            ttLoading ||
                            Boolean(ttLoadError) ||
                            !ttCreatorInfo
                          }
                          onChange={(e) => setTtAllowStitch(e.target.checked)}
                          className="h-4 w-4 accent-[#5B21B6]"
                        />
                        <span>Permitir costura</span>
                      </label>
                    </div>
                    {(ttCreatorInfo?.commentDisabled ||
                      ttCreatorInfo?.duetDisabled ||
                      ttCreatorInfo?.stitchDisabled) && (
                      <p className="mt-1 text-[11px] text-[#584E6E]">
                        Itens bloqueados refletem as restrições atuais configuradas na própria conta TikTok.
                      </p>
                    )}
                  </div>

                  {/* Commercial Content Disclosure */}
                  <div className="rounded-xl border border-[#E4DFEE] bg-white p-3">
                    <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-bold text-[#140B24]">
                      <span>Divulgação comercial (promove marca, produto ou serviço?)</span>
                      <input
                        type="checkbox"
                        checked={ttCommercialEnabled}
                        disabled={ttLoading || Boolean(ttLoadError) || !ttCreatorInfo}
                        onChange={(e) => {
                          setTtCommercialEnabled(e.target.checked);
                          if (!e.target.checked) {
                            setTtBrandOrganic(false);
                            setTtBrandContent(false);
                          }
                        }}
                        className="h-4 w-4 accent-[#5B21B6]"
                      />
                    </label>
                    {ttCommercialEnabled && (
                      <div className="mt-2.5 space-y-2 border-t border-[#E4DFEE] pt-2.5 text-xs text-[#1B1429]">
                        <label className="flex cursor-pointer items-start gap-2">
                          <input
                            type="checkbox"
                            checked={ttBrandOrganic}
                            onChange={(e) => setTtBrandOrganic(e.target.checked)}
                            className="mt-0.5 h-4 w-4 accent-[#5B21B6]"
                          />
                          <span>
                            <strong>Sua marca</strong> — promove você ou seu próprio negócio.
                          </span>
                        </label>
                        <label className="flex cursor-pointer items-start gap-2">
                          <input
                            type="checkbox"
                            checked={ttBrandContent}
                            onChange={(e) => setTtBrandContent(e.target.checked)}
                            className="mt-0.5 h-4 w-4 accent-[#5B21B6]"
                          />
                          <span>
                            <strong>Conteúdo patrocinado</strong> — marca de terceiro / parceria paga.
                          </span>
                        </label>
                        {ttMissingCommercialChoice && (
                          <p className="text-[11px] font-semibold text-red-700">
                            Marque &ldquo;Sua marca&rdquo; e/ou &ldquo;Conteúdo patrocinado&rdquo;.
                          </p>
                        )}
                        {ttBrandedWithSelfOnly && (
                          <p className="text-[11px] font-semibold text-red-700">
                            Conteúdo patrocinado não pode usar privacidade &ldquo;Somente eu&rdquo;.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Summary of what will be sent to TikTok */}
              <div className="rounded-xl border border-[#D8CEF0] bg-white p-3 text-xs text-[#1B1429]">
                <p className="font-bold text-[#140B24]">Resumo do que será enviado ao TikTok</p>
                <ul className="mt-1.5 space-y-1 text-[11px] text-[#584E6E]">
                  <li>
                    Conta:{' '}
                    <strong className="text-[#140B24]">
                      {ttCreatorInfo?.creatorNickname || selectedTikTokOAuthAccount.displayName} (@
                      {ttCreatorInfo?.creatorUsername || selectedTikTokOAuthAccount.handle.replace(/^@/, '')})
                    </strong>
                  </li>
                  <li>
                    Modo:{' '}
                    <strong className="text-[#140B24]">
                      {ttIsDirectPost ? 'Direct Post (video.publish)' : 'Rascunho na caixa de entrada (video.upload)'}
                    </strong>
                  </li>
                  <li>
                    Legenda:{' '}
                    <strong className="text-[#140B24]">
                      {ttTitle.trim() || sharedCaption.trim() || '(vazia)'}
                    </strong>
                  </li>
                  {ttIsDirectPost && (
                    <>
                      <li>
                        Privacidade:{' '}
                        <strong className={ttPrivacyLevel ? 'text-[#140B24]' : 'text-amber-800'}>
                          {ttPrivacyLevel
                            ? TIKTOK_PRIVACY_LABELS[ttPrivacyLevel] || ttPrivacyLevel
                            : 'Não selecionada (obrigatória)'}
                        </strong>
                      </li>
                      <li>
                        Interações:{' '}
                        <strong className="text-[#140B24]">
                          Comentários {ttAllowComment ? 'sim' : 'não'} · Dueto{' '}
                          {ttAllowDuet ? 'sim' : 'não'} · Costura {ttAllowStitch ? 'sim' : 'não'}
                        </strong>
                      </li>
                      <li>
                        Divulgação comercial:{' '}
                        <strong className="text-[#140B24]">
                          {!ttCommercialEnabled
                            ? 'Não'
                            : [
                                ttBrandOrganic ? 'Sua marca' : '',
                                ttBrandContent ? 'Conteúdo patrocinado' : '',
                              ]
                                .filter(Boolean)
                                .join(' + ') || 'Pendente'}
                        </strong>
                      </li>
                    </>
                  )}
                  <li>
                    Mídia gerada por IA (is_aigc):{' '}
                    <strong className="text-[#140B24]">{aiGenerated ? 'Sim' : 'Não'}</strong>
                  </li>
                </ul>
              </div>
            </div>
          )}

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl bg-[#FAFAFA] px-3.5 py-2.5 text-sm text-[#140B24]">
            <input
              type="checkbox"
              checked={aiGenerated}
              onChange={(e) => setAiGenerated(e.target.checked)}
              className="h-4 w-4 accent-[#5B21B6]"
            />
            <span>Declarar que contém mídia gerada por IA (is_aigc / quando exigido pela rede)</span>
          </label>

          {selectedTikTokOAuthAccount && (
            <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-xl border border-[#140B24] bg-white px-3.5 py-3 text-xs text-[#140B24]">
              <input
                type="checkbox"
                checked={ttOwnerConfirmed}
                onChange={(e) => setTtOwnerConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#5B21B6]"
              />
              <span>
                <ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-[#5B21B6]" />
                Confirmo como dono da conta TikTok que revisei legenda, privacidade, interações,
                divulgação comercial e declaração de IA, e autorizo o envio{' '}
                <strong>{ttIsDirectPost ? 'via Direct Post' : 'como rascunho'}</strong>.
              </span>
            </label>
          )}

          <div className="flex flex-wrap justify-between gap-2 border-t border-[#E4DFEE] pt-4">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex min-h-[48px] items-center gap-1.5 rounded-xl border border-[#C9BEE0] bg-white px-5 text-sm font-semibold text-[#140B24] hover:bg-[#FAFAFA]"
            >
              <ArrowLeft className="h-4 w-4" />
              Voltar
            </button>
            <button
              type="button"
              disabled={
                scheduling ||
                batchItems.length === 0 ||
                selectedAccountIds.length === 0 ||
                ttConfirmationBlocked
              }
              onClick={() => void handleConfirmBatch()}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#A3E635] px-6 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Check className="h-4 w-4" />
              {scheduling
                ? scheduleMode === 'now'
                  ? 'Publicando...'
                  : 'Agendando...'
                : scheduleMode === 'now'
                  ? `Confirmar e publicar agora (${batchItems.length})`
                  : `Confirmar agendamento (${batchItems.length})`}
            </button>
          </div>
        </section>
      )}
    </div>
  );
};
