import type { DashboardSnapshot, PublicMediaItem, UploadLimits } from '../types';
import {
  ApiError,
  apiRequest,
  getBearerToken,
  mapHttpStatusToMessage,
  type MediaInspectResult,
} from './api';

export const DEFAULT_CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB
export const DEFAULT_ALLOWED_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.mov', '.webm'];
export const DEFAULT_ALLOWED_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
];

const EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};

export interface UploadProgressSnapshot {
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  etaSec: number | null;
  currentChunk: number;
  totalChunks: number;
  uploadId?: string;
  phase: 'init' | 'uploading' | 'completing' | 'paused' | 'done' | 'error';
  resumedChunks?: number;
}

export interface ResumableUploadRecord {
  uploadId: string;
  filename: string;
  size: number;
  lastModified: number;
  mimeType: string;
  totalChunks: number;
  uploadedChunks: number[];
  receivedBytes: number;
  meta: MediaInspectResult;
  updatedAt: string;
}

export interface BatchDraftState {
  sharedCaption: string;
  captions: Record<string, string>;
  aiGenerated: boolean;
  scheduleMode: 'daily' | 'same_day' | 'manual' | 'now';
  startDate: string;
  dailyTime: string;
  sameDayDate: string;
  sameDayInterval: 'fixed' | '2h' | '3h';
  manualDates: Record<string, { date: string; time: string }>;
  selectedAccountIds: string[];
  batchMediaIds: string[];
  pendingResumables: ResumableUploadRecord[];
  updatedAt: string;
}

export function resolveFileMimeClient(file: File): string {
  const raw = (file.type || '').split(';')[0].trim().toLowerCase();
  if (raw && DEFAULT_ALLOWED_MIMES.includes(raw)) return raw;
  const dot = file.name.lastIndexOf('.');
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : '';
  return EXT_TO_MIME[ext] || raw;
}

export function formatDurationPtBr(sec?: number): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return '—';
  if (sec < 60) {
    return `${sec.toFixed(sec % 1 === 0 ? 0 : 1).replace('.', ',')} s`;
  }
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

export function formatSpeedPtBr(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return 'calculando...';
  const mbps = bytesPerSec / (1024 * 1024);
  if (mbps >= 1) return `${mbps.toFixed(1).replace('.', ',')} MB/s`;
  const kbps = bytesPerSec / 1024;
  return `${Math.max(1, Math.round(kbps))} KB/s`;
}

export function formatEtaPtBr(etaSec: number | null): string {
  if (etaSec === null || !Number.isFinite(etaSec) || etaSec < 0) return 'calculando...';
  if (etaSec < 60) return `~${Math.max(1, Math.round(etaSec))} s`;
  const mins = Math.floor(etaSec / 60);
  const secs = Math.round(etaSec % 60);
  return `~${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function getEffectiveUploadLimits(dashboard: DashboardSnapshot): UploadLimits {
  if (dashboard.uploadLimits) return dashboard.uploadLimits;
  const fallbackMaxMb = Math.min(
    dashboard.plan.maxFileSizeMb || (dashboard.plan.id === 'agency' ? 200 : dashboard.plan.id === 'pro' ? 150 : 100),
    Math.max(10, Math.floor(dashboard.plan.maxStorageMb || 100)),
  );
  return {
    maxFileSizeMb: fallbackMaxMb,
    maxFileSizeBytes: fallbackMaxMb * 1024 * 1024,
    maxVideoDurationSec: 900,
    chunkSizeBytes: DEFAULT_CHUNK_SIZE_BYTES,
    maxFilesPerBatch: 100,
    allowedImageMimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
    allowedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
    allowedExtensions: DEFAULT_ALLOWED_EXT,
    storageLimitBytes: dashboard.storage.limitBytes,
    storageUsedBytes: dashboard.storage.usedBytes,
    storageRemainingBytes: Math.max(0, dashboard.storage.limitBytes - dashboard.storage.usedBytes),
    storageLocationLabel:
      'Armazenamento temporário criptografado (AES-256-GCM) no servidor em partes de 4 MB, removido após publicar em todas as redes selecionadas.',
  };
}

export interface FileValidationResult {
  ok: boolean;
  code?: string;
  reason?: string;
  resolvedMime: string;
}

export function validateFileBeforeUpload(
  file: File,
  meta: MediaInspectResult,
  limits: UploadLimits,
  planName: string,
  extraQueuedBytes = 0,
): FileValidationResult {
  const resolvedMime = resolveFileMimeClient(file);
  const allowedMimes = [...limits.allowedImageMimes, ...limits.allowedVideoMimes];

  if (!file.size || file.size <= 0) {
    return {
      ok: false,
      code: 'INVALID_FILE',
      reason: 'Arquivo vazio (0 bytes). Escolha uma foto ou vídeo válido.',
      resolvedMime,
    };
  }

  if (!allowedMimes.includes(resolvedMime)) {
    return {
      ok: false,
      code: 'FORMAT_NOT_SUPPORTED',
      reason: `Formato não aceito (${resolvedMime || 'desconhecido'}). Envie JPG, PNG, WEBP, GIF, MP4, MOV ou WEBM.`,
      resolvedMime,
    };
  }

  if (file.size > limits.maxFileSizeBytes) {
    const fileMb = (file.size / (1024 * 1024)).toFixed(1).replace('.', ',');
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      reason: `Arquivo grande demais (${fileMb} MB). O limite por arquivo no plano ${planName} é de ${limits.maxFileSizeMb} MB.`,
      resolvedMime,
    };
  }

  const remaining = Math.max(0, limits.storageRemainingBytes - extraQueuedBytes);
  if (file.size > remaining) {
    const fileMb = (file.size / (1024 * 1024)).toFixed(1).replace('.', ',');
    const freeMb = (remaining / (1024 * 1024)).toFixed(1).replace('.', ',');
    return {
      ok: false,
      code: 'STORAGE_FULL',
      reason: `Espaço livre insuficiente no plano ${planName}: arquivo tem ${fileMb} MB, restam ${freeMb} MB livres.`,
      resolvedMime,
    };
  }

  if (
    resolvedMime.startsWith('video/') &&
    typeof meta.durationSec === 'number' &&
    meta.durationSec > limits.maxVideoDurationSec
  ) {
    const maxMin = Math.round(limits.maxVideoDurationSec / 60);
    return {
      ok: false,
      code: 'DURATION_TOO_LONG',
      reason: `Duração de ${formatDurationPtBr(meta.durationSec)} excede o limite máximo de ${maxMin} minutos.`,
      resolvedMime,
    };
  }

  if (meta.error) {
    return {
      ok: false,
      code: 'READ_ERROR',
      reason: meta.error,
      resolvedMime,
    };
  }

  return { ok: true, resolvedMime };
}

function sendChunkWithXhr(params: {
  url: string;
  chunk: Blob;
  token: string | null;
  onChunkProgress: (loadedBytes: number) => void;
  abortRef: { abort: (() => void) | null };
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  receivedBytes?: number;
  uploadedChunksCount?: number;
  totalChunks?: number;
}> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    params.abortRef.abort = () => xhr.abort();

    xhr.open('PUT', params.url, true);
    xhr.withCredentials = true;
    xhr.timeout = params.timeoutMs ?? 90_000;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Requested-With', 'AvatixPost');
    if (params.token) {
      xhr.setRequestHeader('Authorization', `Bearer ${params.token}`);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        params.onChunkProgress(ev.loaded);
      }
    };

    xhr.onload = () => {
      params.abortRef.abort = null;
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          resolve(parsed);
        } catch {
          resolve({ ok: true });
        }
        return;
      }
      let message = mapHttpStatusToMessage(xhr.status, 'enviar parte do arquivo');
      let code: string | undefined;
      try {
        const parsed = JSON.parse(xhr.responseText || '{}') as { error?: string; code?: string };
        if (parsed.error) message = parsed.error;
        if (parsed.code) code = parsed.code;
      } catch {
        // non-JSON proxy error already translated by mapHttpStatusToMessage
      }
      reject(new ApiError(message, xhr.status, code));
    };

    xhr.onerror = () => {
      params.abortRef.abort = null;
      reject(
        new ApiError(
          'Conexão caiu durante o envio. Os pedaços já enviados estão salvos no servidor.',
          0,
          'NETWORK_ERROR',
        ),
      );
    };

    xhr.ontimeout = () => {
      params.abortRef.abort = null;
      reject(
        new ApiError(
          'Tempo esgotado nesta parte (internet lenta ou instável). Clique em Retomar para continuar.',
          408,
          'TIMEOUT',
        ),
      );
    };

    xhr.onabort = () => {
      params.abortRef.abort = null;
      reject(new ApiError('Envio pausado pelo usuário.', 0, 'PAUSED'));
    };

    xhr.send(params.chunk);
  });
}

export interface ChunkedUploadController {
  pause: () => void;
  cancel: () => void;
}

export async function uploadFileChunkedResumable(params: {
  file: File;
  meta: MediaInspectResult;
  onProgress: (snap: UploadProgressSnapshot) => void;
  onSessionUpdate?: (record: ResumableUploadRecord) => void;
  shouldPause: () => boolean;
  setAbortFn: (abortFn: (() => void) | null) => void;
}): Promise<{ uploaded: PublicMediaItem; dashboard: DashboardSnapshot }> {
  const { file, meta, onProgress, onSessionUpdate, shouldPause, setAbortFn } = params;
  const resolvedMime = resolveFileMimeClient(file);

  onProgress({
    percent: 0,
    uploadedBytes: 0,
    totalBytes: file.size,
    speedBytesPerSec: 0,
    etaSec: null,
    currentChunk: 0,
    totalChunks: 1,
    phase: 'init',
  });

  // Step 1: Init or resume idempotent session on server
  const initRes = await apiRequest<{
    uploadId: string;
    alreadyCompleted: boolean;
    resumed: boolean;
    chunkSizeBytes: number;
    totalChunks: number;
    uploadedChunks: number[];
    receivedBytes: number;
    media?: PublicMediaItem;
    dashboard?: DashboardSnapshot;
  }>('/api/media/upload/init', {
    method: 'POST',
    body: JSON.stringify({
      filename: file.name,
      mimeType: resolvedMime,
      totalBytes: file.size,
      lastModified: file.lastModified || 0,
      thumbDataUrl: meta.thumb || undefined,
      width: meta.width,
      height: meta.height,
      durationSec: meta.durationSec,
      aspectRatioLabel: meta.aspectRatioLabel,
      isVertical916: meta.isVertical916,
    }),
  });

  if (initRes.alreadyCompleted && initRes.media && initRes.dashboard) {
    onProgress({
      percent: 100,
      uploadedBytes: file.size,
      totalBytes: file.size,
      speedBytesPerSec: 0,
      etaSec: 0,
      currentChunk: initRes.totalChunks,
      totalChunks: initRes.totalChunks,
      uploadId: initRes.uploadId,
      phase: 'done',
    });
    return { uploaded: initRes.media, dashboard: initRes.dashboard };
  }

  const uploadedSet = new Set<number>(initRes.uploadedChunks || []);
  const chunkSizeBytes = initRes.chunkSizeBytes || DEFAULT_CHUNK_SIZE_BYTES;
  const totalChunks = initRes.totalChunks;

  let confirmedBytes = 0;
  for (const idx of uploadedSet) {
    const start = idx * chunkSizeBytes;
    confirmedBytes += Math.min(chunkSizeBytes, file.size - start);
  }

  const emitRecord = () => {
    onSessionUpdate?.({
      uploadId: initRes.uploadId,
      filename: file.name,
      size: file.size,
      lastModified: file.lastModified || 0,
      mimeType: resolvedMime,
      totalChunks,
      uploadedChunks: Array.from(uploadedSet).sort((a, b) => a - b),
      receivedBytes: confirmedBytes,
      meta,
      updatedAt: new Date().toISOString(),
    });
  };
  emitRecord();

  const startedAt = Date.now();
  const baseBytesAtStart = confirmedBytes;
  const abortRef: { abort: (() => void) | null } = { abort: null };
  setAbortFn(() => abortRef.abort?.());

  const computeSpeedAndEta = (totalSent: number) => {
    const elapsedSec = Math.max(0.25, (Date.now() - startedAt) / 1000);
    const sessionSent = Math.max(0, totalSent - baseBytesAtStart);
    const speed = sessionSent / elapsedSec;
    const remaining = Math.max(0, file.size - totalSent);
    const eta = speed > 0 ? remaining / speed : null;
    return { speed, eta };
  };

  for (let idx = 0; idx < totalChunks; idx += 1) {
    if (shouldPause()) {
      setAbortFn(null);
      emitRecord();
      onProgress({
        percent: Math.round((confirmedBytes / file.size) * 100),
        uploadedBytes: confirmedBytes,
        totalBytes: file.size,
        speedBytesPerSec: 0,
        etaSec: null,
        currentChunk: idx,
        totalChunks,
        uploadId: initRes.uploadId,
        phase: 'paused',
        resumedChunks: uploadedSet.size,
      });
      throw new ApiError('Envio pausado. Clique em Retomar para continuar de onde parou.', 0, 'PAUSED');
    }

    if (uploadedSet.has(idx)) {
      continue;
    }

    const start = idx * chunkSizeBytes;
    const end = Math.min(file.size, start + chunkSizeBytes);
    const blob = file.slice(start, end);
    const chunkLen = end - start;

    let attempt = 0;
    const maxAttempts = 3;
    let chunkOk = false;

    while (!chunkOk) {
      attempt += 1;
      try {
        const token = await getBearerToken();
        await sendChunkWithXhr({
          url: `/api/media/upload/${encodeURIComponent(initRes.uploadId)}/chunk/${idx}`,
          chunk: blob,
          token,
          abortRef,
          onChunkProgress: (loaded) => {
            const totalNow = Math.min(file.size, confirmedBytes + loaded);
            const { speed, eta } = computeSpeedAndEta(totalNow);
            onProgress({
              percent: Math.min(99, Math.round((totalNow / file.size) * 100)),
              uploadedBytes: totalNow,
              totalBytes: file.size,
              speedBytesPerSec: speed,
              etaSec: eta,
              currentChunk: idx + 1,
              totalChunks,
              uploadId: initRes.uploadId,
              phase: 'uploading',
              resumedChunks: uploadedSet.size,
            });
          },
        });
        chunkOk = true;
        uploadedSet.add(idx);
        confirmedBytes = Math.min(file.size, confirmedBytes + chunkLen);
        emitRecord();
      } catch (err) {
        const apiErr = err instanceof ApiError ? err : null;
        if (apiErr?.code === 'PAUSED' || shouldPause()) {
          setAbortFn(null);
          emitRecord();
          onProgress({
            percent: Math.round((confirmedBytes / file.size) * 100),
            uploadedBytes: confirmedBytes,
            totalBytes: file.size,
            speedBytesPerSec: 0,
            etaSec: null,
            currentChunk: idx + 1,
            totalChunks,
            uploadId: initRes.uploadId,
            phase: 'paused',
            resumedChunks: uploadedSet.size,
          });
          throw new ApiError('Envio pausado. Clique em Retomar para continuar de onde parou.', 0, 'PAUSED');
        }
        const retryable =
          apiErr?.code === 'NETWORK_ERROR' ||
          apiErr?.code === 'TIMEOUT' ||
          apiErr?.status === 408 ||
          apiErr?.status === 429 ||
          apiErr?.status === 502 ||
          apiErr?.status === 503 ||
          apiErr?.status === 504;

        if (retryable && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, attempt * 1200));
          continue;
        }
        setAbortFn(null);
        emitRecord();
        const friendlyMsg =
          apiErr?.status === 401
            ? 'Sua sessão expirou durante o envio. Faça login novamente e retome de onde parou.'
            : apiErr?.code === 'NETWORK_ERROR' || apiErr?.code === 'TIMEOUT'
              ? `Conexão caiu na parte ${idx + 1}/${totalChunks}. Os ${uploadedSet.size} pedaços anteriores estão salvos — clique em Retomar.`
              : apiErr?.message || `Falha na parte ${idx + 1}/${totalChunks}.`;
        throw new ApiError(friendlyMsg, apiErr?.status ?? 0, apiErr?.code || 'CHUNK_ERROR');
      }
    }
  }

  setAbortFn(null);
  onProgress({
    percent: 99,
    uploadedBytes: file.size,
    totalBytes: file.size,
    speedBytesPerSec: 0,
    etaSec: 1,
    currentChunk: totalChunks,
    totalChunks,
    uploadId: initRes.uploadId,
    phase: 'completing',
    resumedChunks: uploadedSet.size,
  });

  // Step 3: Finalize and encrypt sequentially on server
  const completeRes = await apiRequest<{
    uploaded: PublicMediaItem;
    alreadyCompleted: boolean;
    dashboard: DashboardSnapshot;
  }>(`/api/media/upload/${encodeURIComponent(initRes.uploadId)}/complete`, {
    method: 'POST',
    body: JSON.stringify({
      thumbDataUrl: meta.thumb || undefined,
    }),
  });

  onProgress({
    percent: 100,
    uploadedBytes: file.size,
    totalBytes: file.size,
    speedBytesPerSec: computeSpeedAndEta(file.size).speed,
    etaSec: 0,
    currentChunk: totalChunks,
    totalChunks,
    uploadId: initRes.uploadId,
    phase: 'done',
  });

  return {
    uploaded: completeRes.uploaded,
    dashboard: completeRes.dashboard,
  };
}

function getDraftKey(userId: string): string {
  return `avatix_batch_draft_v2_${userId}`;
}

export function saveBatchDraft(userId: string, draft: BatchDraftState): void {
  try {
    if (typeof window === 'undefined' || !userId) return;
    // Strip large thumbnails from resumable list before persisting in localStorage
    const compact: BatchDraftState = {
      ...draft,
      pendingResumables: draft.pendingResumables.slice(0, 12).map((r) => ({
        ...r,
        meta: { ...r.meta, thumb: '' },
      })),
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(getDraftKey(userId), JSON.stringify(compact));
  } catch {
    // ignore storage quota errors
  }
}

export function loadBatchDraft(userId: string): BatchDraftState | null {
  try {
    if (typeof window === 'undefined' || !userId) return null;
    const raw = window.localStorage.getItem(getDraftKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BatchDraftState;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearBatchDraft(userId: string): void {
  try {
    if (typeof window === 'undefined' || !userId) return;
    window.localStorage.removeItem(getDraftKey(userId));
  } catch {
    // ignore
  }
}
