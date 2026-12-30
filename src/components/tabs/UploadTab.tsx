import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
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
  Send,
  Sparkles,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  PROVIDER_META,
  type DashboardSnapshot,
  type PublicMediaItem,
} from '../../types';
import { apiRequest, formatBytes, inspectAndThumbnailFile } from '../../lib/api';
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

export const UploadTab: React.FC<UploadTabProps> = ({
  dashboard,
  onUpdate,
  onGoToCalendar,
  onGoToQueue,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  // Batch items (auto-selected in upload order)
  const pendingMedia = useMemo(
    () => dashboard.media.filter((m) => m.hasOriginalFile),
    [dashboard.media],
  );
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>(() =>
    pendingMedia.map((m) => m.id),
  );
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [sharedCaption, setSharedCaption] = useState('');
  const [aiGenerated, setAiGenerated] = useState(false);

  // Schedule mode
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

  // Success state
  const [successInfo, setSuccessInfo] = useState<{
    count: number;
    nextDateLabel: string;
    publishedNow: boolean;
  } | null>(null);

  // Sync new pending uploads so all uploaded files are automatically selected in order
  useEffect(() => {
    const validSet = new Set(pendingMedia.map((m) => m.id));
    setSelectedOrderIds((prev) => {
      const kept = prev.filter((id) => validSet.has(id));
      const added = pendingMedia.map((m) => m.id).filter((id) => !kept.includes(id));
      if (kept.length === prev.length && added.length === 0) return prev;
      return [...kept, ...added];
    });
  }, [pendingMedia]);

  // Keep selectedAccountIds valid
  useEffect(() => {
    const validIds = new Set(socialAccounts.map((a) => a.id));
    setSelectedAccountIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [socialAccounts]);

  const mediaMap = useMemo(
    () => new Map(pendingMedia.map((m) => [m.id, m])),
    [pendingMedia],
  );
  const batchItems = useMemo(
    () => selectedOrderIds.map((id) => mediaMap.get(id)).filter((m): m is PublicMediaItem => Boolean(m)),
    [selectedOrderIds, mediaMap],
  );

  const storagePct = Math.min(
    100,
    dashboard.storage.limitBytes > 0
      ? Math.round((dashboard.storage.usedBytes / dashboard.storage.limitBytes) * 100)
      : 0,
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

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).slice(0, 100);
    if (files.length === 0) return;
    setError('');
    setMessage('');
    setSuccessInfo(null);
    setUploading(true);
    try {
      const inspected = await Promise.all(files.map((f) => inspectAndThumbnailFile(f)));
      const warnings = inspected
        .map((r, i) => (r.error ? `${files[i].name}: ${r.error}` : null))
        .filter((x): x is string => Boolean(x));

      const validIndices = inspected
        .map((r, i) => (!r.error ? i : -1))
        .filter((i) => i >= 0);

      if (validIndices.length === 0) {
        setError(`Nenhum arquivo pôde ser enviado. ${warnings.join(' · ')}`);
        return;
      }

      const validFiles = validIndices.map((i) => files[i]);
      const thumbs = validIndices.map((i) => inspected[i].thumb);
      const metas = validIndices.map((i) => ({
        width: inspected[i].width,
        height: inspected[i].height,
        durationSec: inspected[i].durationSec,
        aspectRatioLabel: inspected[i].aspectRatioLabel,
        isVertical916: inspected[i].isVertical916,
      }));

      const formData = new FormData();
      validFiles.forEach((f) => formData.append('files', f));
      formData.append('thumbnails', JSON.stringify(thumbs));
      formData.append('metas', JSON.stringify(metas));

      const res = await apiRequest<{ uploaded: PublicMediaItem[]; dashboard: DashboardSnapshot }>(
        '/api/media/upload',
        { method: 'POST', body: formData },
      );
      onUpdate(res.dashboard);
      // Automatically select newly uploaded items in upload order
      const uploadedIds = res.uploaded.map((u) => u.id);
      setSelectedOrderIds((prev) => {
        const merged = [...prev];
        for (const id of uploadedIds) {
          if (!merged.includes(id)) merged.push(id);
        }
        return merged;
      });
      setMessage(
        `${res.uploaded.length} arquivo(s) enviado(s) e já selecionado(s) na ordem abaixo.`,
      );
      if (warnings.length > 0) {
        setError(`Alguns arquivos foram ignorados: ${warnings.join(' · ')}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar arquivos.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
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
      setError(err instanceof Error ? err.message : 'Erro ao importar do Google Drive.');
    } finally {
      setImportingDrive(false);
    }
  };

  const persistOrder = async (nextIds: string[]) => {
    setSelectedOrderIds(nextIds);
    const otherIds = dashboard.media.map((m) => m.id).filter((id) => !nextIds.includes(id));
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>('/api/media/reorder', {
        method: 'POST',
        body: JSON.stringify({ orderedIds: [...nextIds, ...otherIds] }),
      });
      onUpdate(res.dashboard);
    } catch {
      // Keep local batch order even if reorder persistence fails transiently
    }
  };

  const moveBatchItem = (from: number, to: number) => {
    if (to < 0 || to >= selectedOrderIds.length || from === to) return;
    const list = [...selectedOrderIds];
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    void persistOrder(list);
  };

  const handleRemoveFromBatch = async (id: string, deleteFromServer = false) => {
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
    setScheduling(true);
    try {
      const items = batchItems.map((media, idx) => ({
        mediaId: media.id,
        scheduledAt: computeScheduledIsoForIndex(media.id, idx),
        baseCaption: (captions[media.id] ?? sharedCaption ?? '').trim(),
        accountIds: selectedAccountIds,
        aiGenerated,
      }));
      const res = await apiRequest<{ count: number; dashboard: DashboardSnapshot }>(
        '/api/posts/batch',
        {
          method: 'POST',
          body: JSON.stringify({ items }),
        },
      );
      let latestDashboard = res.dashboard;
      if (scheduleMode === 'now' && res.count > 0) {
        // Immediately trigger publishing for the just-created posts
        const newPosts = latestDashboard.posts
          .filter((p) => items.some((it) => it.mediaId === p.mediaId && p.status === 'scheduled'))
          .slice(-res.count);
        for (const p of newPosts) {
          try {
            const pubRes = await apiRequest<{ dashboard: DashboardSnapshot }>(
              `/api/posts/${p.id}/publish-now`,
              { method: 'POST', body: JSON.stringify({ simulateError: false }) },
            );
            latestDashboard = pubRes.dashboard;
          } catch {
            // Individual post failure stays isolated in queue
          }
        }
      }
      onUpdate(latestDashboard);
      setSuccessInfo({
        count: res.count,
        nextDateLabel: items[0] ? formatSpDateTimeShort(items[0].scheduledAt) : '—',
        publishedNow: scheduleMode === 'now',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao confirmar agendamento.');
    } finally {
      setScheduling(false);
    }
  };

  const selectedAccounts = socialAccounts.filter((a) => selectedAccountIds.includes(a.id));

  if (successInfo) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-[#D8CEF0] bg-white p-8 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#F0FDF4] text-[#15803D]">
          <CheckCircle2 className="h-8 w-8" />
        </div>
        <h2 className="mt-4 text-2xl font-bold text-[#140B24]">
          {successInfo.publishedNow
            ? `${successInfo.count} post(s) enviado(s) para publicação!`
            : `${successInfo.count} post(s) agendado(s) com sucesso!`}
        </h2>
        <p className="mt-2 text-sm text-[#584E6E]">
          {successInfo.publishedNow
            ? 'Cada rede publica de forma independente. Acompanhe os links e resultados na Fila.'
            : `Próxima publicação prevista para ${successInfo.nextDateLabel} (horário de Brasília).`}
        </p>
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
              Envie suas fotos ou vídeos, escolha as contas e confirme em 3 passos simples.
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

      {/* STEP 1: Upload + Auto-Selected Numbered Grid + Schedule Mode */}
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
                void handleUploadFiles(e.dataTransfer.files);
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
            <p className="mt-1 max-w-lg text-sm text-[#584E6E]">
              Tudo que você enviar já entra selecionado automaticamente na ordem 1, 2, 3...
              Aceita JPG, PNG, WEBP, GIF, MP4, MOV e WEBM (até 100 arquivos).
            </p>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,video/*"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleUploadFiles(e.target.files);
              }}
            />
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[48px] rounded-xl bg-[#A3E635] px-6 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
              >
                {uploading ? 'Enviando arquivos...' : 'Escolher fotos e vídeos'}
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
          </div>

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
                  {batchItems.length} mídia(s) selecionada(s)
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

          {/* Numbered Batch Grid */}
          {batchItems.length === 0 ? (
            <div className="rounded-2xl border border-[#E4DFEE] bg-white p-8 text-center">
              <p className="text-sm font-semibold text-[#140B24]">
                Nenhuma mídia no lote ainda.
              </p>
              <p className="mt-1 text-xs text-[#584E6E]">
                Envie fotos ou vídeos acima para começar. Elas já aparecem numeradas e prontas para agendar.
              </p>
            </div>
          ) : (
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[#140B24]">
                  Ordem de publicação ({batchItems.length})
                </h3>
                <p className="text-xs text-[#584E6E]">
                  Arraste os cards ou use as setas para mudar a ordem.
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
              <strong>{selectedAccounts.map((a) => `${PROVIDER_META[a.provider].shortName} (${a.handle})`).join(', ')}</strong>.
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
                      {scheduleMode === 'now' ? 'Publicar agora' : `${formatSpDateTimeShort(iso)} (Brasília)`}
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

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl bg-[#FAFAFA] px-3.5 py-2.5 text-sm text-[#140B24]">
            <input
              type="checkbox"
              checked={aiGenerated}
              onChange={(e) => setAiGenerated(e.target.checked)}
              className="h-4 w-4 accent-[#5B21B6]"
            />
            <span>Declarar que contém mídia gerada por IA (quando exigido pela rede)</span>
          </label>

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
              disabled={scheduling || batchItems.length === 0 || selectedAccountIds.length === 0}
              onClick={() => void handleConfirmBatch()}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#A3E635] px-6 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
            >
              <Check className="h-4 w-4" />
              {scheduling
                ? 'Agendando...'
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
