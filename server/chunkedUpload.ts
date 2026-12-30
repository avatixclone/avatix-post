import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import { encryptFilesSequentiallyToFile, newId } from './crypto.ts';
import {
  MAX_VIDEO_DURATION_SEC,
  MEDIA_DIR,
  THUMBS_DIR,
  UPLOAD_CHUNK_SIZE_BYTES,
  UPLOADS_TMP_DIR,
  getDb,
  getUserMediaDir,
  getUserThumbsDir,
  getUserUploadTmpDir,
  safeResolveInside,
  type StoredMedia,
} from './store.ts';

export const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export const ALLOWED_VIDEO_MIMES = ['video/mp4', 'video/quicktime', 'video/webm'];
export const ALLOWED_MIMES = [...ALLOWED_IMAGE_MIMES, ...ALLOWED_VIDEO_MIMES];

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

const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000; // 24h for incomplete chunked uploads

export interface ChunkedUploadMeta {
  uploadId: string;
  userId: string;
  fingerprint: string;
  filename: string;
  mimeType: string;
  mediaType: 'image' | 'video';
  totalBytes: number;
  lastModified: number;
  chunkSizeBytes: number;
  totalChunks: number;
  uploadedChunks: Record<string, number>; // index -> exact byte size written
  thumbDataUrl?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  aspectRatioLabel?: string;
  isVertical916?: boolean;
  status: 'uploading' | 'completing' | 'completed';
  completedMediaId?: string;
  createdAt: string;
  updatedAt: string;
}

export function resolveSafeMimeType(filename: string, providedMime?: string): string | null {
  const cleanMime = String(providedMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (ALLOWED_MIMES.includes(cleanMime)) return cleanMime;
  const ext = path.extname(filename || '').toLowerCase();
  if (EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  return null;
}

export function buildUploadFingerprint(params: {
  userId: string;
  filename: string;
  totalBytes: number;
  lastModified: number;
  mimeType: string;
}): string {
  const raw = `${params.userId}|${path.basename(params.filename || '').slice(0, 140)}|${params.totalBytes}|${params.lastModified}|${params.mimeType}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

export function logUploadTechnicalEvent(event: {
  stage: 'init' | 'chunk' | 'complete' | 'legacy_upload' | 'abort' | 'cleanup';
  status: 'ok' | 'error' | 'rejected';
  uploadId?: string;
  userId?: string;
  sizeBytes?: number;
  mimeType?: string;
  durationSec?: number;
  chunkIndex?: number;
  totalChunks?: number;
  elapsedMs?: number;
  code?: string;
  message?: string;
}): void {
  // Structured log without any tokens, secrets, or raw cookies
  const safe = {
    ts: new Date().toISOString(),
    component: 'avatix_upload',
    stage: event.stage,
    status: event.status,
    ...(event.uploadId ? { uploadId: event.uploadId } : {}),
    ...(event.userId ? { userId: event.userId } : {}),
    ...(typeof event.sizeBytes === 'number' ? { sizeBytes: event.sizeBytes } : {}),
    ...(event.mimeType ? { mimeType: event.mimeType } : {}),
    ...(typeof event.durationSec === 'number' ? { durationSec: event.durationSec } : {}),
    ...(typeof event.chunkIndex === 'number' ? { chunkIndex: event.chunkIndex } : {}),
    ...(typeof event.totalChunks === 'number' ? { totalChunks: event.totalChunks } : {}),
    ...(typeof event.elapsedMs === 'number' ? { elapsedMs: event.elapsedMs } : {}),
    ...(event.code ? { code: event.code } : {}),
    ...(event.message ? { message: String(event.message).slice(0, 240) } : {}),
  };
  if (event.status === 'error') {
    console.error('[Avatix Upload]', JSON.stringify(safe));
  } else {
    console.log('[Avatix Upload]', JSON.stringify(safe));
  }
}

export function isValidUploadId(uploadId: string): boolean {
  return /^upl_[a-f0-9]{16}$/.test(uploadId);
}

export function getUploadSessionDir(userId: string, uploadId: string): string {
  if (!isValidUploadId(uploadId)) {
    throw new Error('Identificador de envio inválido');
  }
  const userTmp = getUserUploadTmpDir(userId);
  return safeResolveInside(userTmp, uploadId);
}

function getMetaPath(sessionDir: string): string {
  return safeResolveInside(sessionDir, 'meta.json');
}

export function writeUploadMeta(meta: ChunkedUploadMeta): void {
  const dir = getUploadSessionDir(meta.userId, meta.uploadId);
  fs.mkdirSync(dir, { recursive: true });
  const metaPath = getMetaPath(dir);
  const tmpPath = `${metaPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(meta), 'utf8');
  fs.renameSync(tmpPath, metaPath);
}

export function readUploadMeta(userId: string, uploadId: string): ChunkedUploadMeta | null {
  try {
    const dir = getUploadSessionDir(userId, uploadId);
    const metaPath = getMetaPath(dir);
    if (!fs.existsSync(metaPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ChunkedUploadMeta;
    if (parsed.userId !== userId || parsed.uploadId !== uploadId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function getChunkFilePath(userId: string, uploadId: string, index: number): string {
  const dir = getUploadSessionDir(userId, uploadId);
  return safeResolveInside(dir, `chunk_${index}.bin`);
}

export function findExistingUploadByFingerprint(
  userId: string,
  fingerprint: string,
): ChunkedUploadMeta | null {
  try {
    const userTmp = getUserUploadTmpDir(userId);
    const entries = fs.readdirSync(userTmp, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidUploadId(entry.name)) continue;
      const meta = readUploadMeta(userId, entry.name);
      if (!meta) continue;
      if (meta.fingerprint === fingerprint) {
        const age = Date.now() - (Date.parse(meta.updatedAt) || 0);
        if (age < UPLOAD_TTL_MS) {
          return meta;
        }
      }
    }
  } catch {
    // ignore missing dir
  }
  return null;
}

export function computeUploadedChunkSummary(meta: ChunkedUploadMeta): {
  uploadedChunks: number[];
  receivedBytes: number;
} {
  const indices: number[] = [];
  let bytes = 0;
  for (let i = 0; i < meta.totalChunks; i += 1) {
    const recordedSize = meta.uploadedChunks[String(i)];
    if (typeof recordedSize === 'number' && recordedSize > 0) {
      const chunkPath = getChunkFilePath(meta.userId, meta.uploadId, i);
      if (fs.existsSync(chunkPath)) {
        indices.push(i);
        bytes += recordedSize;
      }
    }
  }
  return { uploadedChunks: indices, receivedBytes: bytes };
}

export function createChunkedUploadSession(params: {
  userId: string;
  filename: string;
  mimeType: string;
  totalBytes: number;
  lastModified: number;
  thumbDataUrl?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  aspectRatioLabel?: string;
  isVertical916?: boolean;
}): { meta: ChunkedUploadMeta; resumed: boolean } {
  const fingerprint = buildUploadFingerprint({
    userId: params.userId,
    filename: params.filename,
    totalBytes: params.totalBytes,
    lastModified: params.lastModified,
    mimeType: params.mimeType,
  });

  const existing = findExistingUploadByFingerprint(params.userId, fingerprint);
  if (existing && existing.status === 'uploading') {
    if (params.thumbDataUrl && !existing.thumbDataUrl) {
      existing.thumbDataUrl = params.thumbDataUrl.slice(0, 200_000);
    }
    if (typeof params.width === 'number') existing.width = params.width;
    if (typeof params.height === 'number') existing.height = params.height;
    if (typeof params.durationSec === 'number') existing.durationSec = params.durationSec;
    if (params.aspectRatioLabel) existing.aspectRatioLabel = params.aspectRatioLabel.slice(0, 24);
    if (typeof params.isVertical916 === 'boolean') existing.isVertical916 = params.isVertical916;
    existing.updatedAt = new Date().toISOString();
    writeUploadMeta(existing);
    return { meta: existing, resumed: true };
  }
  if (existing && existing.status === 'completed' && existing.completedMediaId) {
    const stillExists = getDb().media.some(
      (m) => m.id === existing.completedMediaId && m.userId === params.userId,
    );
    if (stillExists) {
      return { meta: existing, resumed: true };
    }
  }

  const chunkSizeBytes = UPLOAD_CHUNK_SIZE_BYTES;
  const totalChunks = Math.max(1, Math.ceil(params.totalBytes / chunkSizeBytes));
  const nowIso = new Date().toISOString();
  const meta: ChunkedUploadMeta = {
    uploadId: newId('upl'),
    userId: params.userId,
    fingerprint,
    filename: path.basename(params.filename || 'midia').slice(0, 120),
    mimeType: params.mimeType,
    mediaType: params.mimeType.startsWith('video/') ? 'video' : 'image',
    totalBytes: params.totalBytes,
    lastModified: params.lastModified,
    chunkSizeBytes,
    totalChunks,
    uploadedChunks: {},
    thumbDataUrl:
      typeof params.thumbDataUrl === 'string' && params.thumbDataUrl.startsWith('data:image/')
        ? params.thumbDataUrl.slice(0, 200_000)
        : undefined,
    width: typeof params.width === 'number' && Number.isFinite(params.width) ? params.width : undefined,
    height: typeof params.height === 'number' && Number.isFinite(params.height) ? params.height : undefined,
    durationSec:
      typeof params.durationSec === 'number' && Number.isFinite(params.durationSec)
        ? Math.round(params.durationSec * 10) / 10
        : undefined,
    aspectRatioLabel:
      typeof params.aspectRatioLabel === 'string' ? params.aspectRatioLabel.slice(0, 24) : undefined,
    isVertical916: typeof params.isVertical916 === 'boolean' ? params.isVertical916 : undefined,
    status: 'uploading',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  writeUploadMeta(meta);
  return { meta, resumed: false };
}

export async function streamRequestToChunkFile(params: {
  req: Request;
  userId: string;
  uploadId: string;
  chunkIndex: number;
  expectedChunkBytes: number;
}): Promise<number> {
  const { req, userId, uploadId, chunkIndex, expectedChunkBytes } = params;
  const finalPath = getChunkFilePath(userId, uploadId, chunkIndex);
  const partPath = `${finalPath}.${newId('p')}.part`;
  const maxAllowedBytes = expectedChunkBytes;

  let written = 0;
  let aborted = false;

  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(partPath, { flags: 'w', mode: 0o600 });

    const fail = (err: Error) => {
      if (aborted) return;
      aborted = true;
      out.destroy();
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        // ignore cleanup error
      }
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      written += chunk.length;
      if (written > maxAllowedBytes) {
        fail(new Error(`CHUNK_TOO_LARGE: parte ${chunkIndex} excedeu ${maxAllowedBytes} bytes.`));
        req.pause();
        return;
      }
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });

    req.on('aborted', () => {
      fail(new Error('CLIENT_ABORTED: conexão interrompida antes do término da parte.'));
    });

    req.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    out.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    req.on('end', () => {
      if (aborted) return;
      if (written !== expectedChunkBytes) {
        fail(
          new Error(
            `CHUNK_SIZE_MISMATCH: parte ${chunkIndex} recebeu ${written} bytes (esperado ${expectedChunkBytes}).`,
          ),
        );
        return;
      }
      out.end(() => {
        if (!aborted) resolve();
      });
    });
  });

  await fs.promises.rename(partPath, finalPath);
  return written;
}

export async function finalizeChunkedUploadToMedia(params: {
  meta: ChunkedUploadMeta;
  buildFallbackThumbSvg: (filename: string, mediaType: 'image' | 'video') => string;
}): Promise<{ item: StoredMedia; encAbsolute: string; totalEncryptedBytes: number }> {
  const { meta, buildFallbackThumbSvg } = params;
  const chunkPaths: string[] = [];
  let sumBytes = 0;

  for (let i = 0; i < meta.totalChunks; i += 1) {
    const chunkPath = getChunkFilePath(meta.userId, meta.uploadId, i);
    if (!fs.existsSync(chunkPath)) {
      throw new Error(`MISSING_CHUNK:${i}`);
    }
    const stat = await fs.promises.stat(chunkPath);
    sumBytes += stat.size;
    chunkPaths.push(chunkPath);
  }

  if (sumBytes !== meta.totalBytes) {
    throw new Error(`TOTAL_SIZE_MISMATCH:${sumBytes}:${meta.totalBytes}`);
  }

  const db = getDb();
  const mediaId = newId('med');
  const userMediaDir = getUserMediaDir(meta.userId);
  const userThumbsDir = getUserThumbsDir(meta.userId);
  fs.mkdirSync(userMediaDir, { recursive: true });
  fs.mkdirSync(userThumbsDir, { recursive: true });

  const encRelative = path.join(meta.userId, `${mediaId}.enc`);
  const encAbsolute = safeResolveInside(MEDIA_DIR, encRelative);

  const { totalPlainBytes, totalEncryptedBytes } = await encryptFilesSequentiallyToFile(
    chunkPaths,
    encAbsolute,
  );

  // Save compact thumbnail separately (retained after original deletion)
  let thumbExt = 'svg';
  let thumbBuffer: Buffer;
  if (
    typeof meta.thumbDataUrl === 'string' &&
    meta.thumbDataUrl.startsWith('data:image/jpeg;base64,')
  ) {
    thumbExt = 'jpg';
    thumbBuffer = Buffer.from(meta.thumbDataUrl.replace('data:image/jpeg;base64,', ''), 'base64');
  } else {
    thumbExt = 'svg';
    thumbBuffer = Buffer.from(buildFallbackThumbSvg(meta.filename, meta.mediaType), 'utf8');
  }

  const thumbMime = thumbExt === 'jpg' ? 'image/jpeg' : 'image/svg+xml';
  const thumbDataUrl =
    thumbBuffer.length <= 140 * 1024
      ? `data:${thumbMime};base64,${thumbBuffer.toString('base64')}`
      : `data:image/svg+xml;base64,${Buffer.from(buildFallbackThumbSvg(meta.filename, meta.mediaType), 'utf8').toString('base64')}`;

  const thumbRelative = path.join(meta.userId, `${mediaId}.${thumbExt}`);
  const thumbAbsolute = safeResolveInside(THUMBS_DIR, thumbRelative);
  await fs.promises.writeFile(thumbAbsolute, thumbBuffer);

  const maxOrder = db.media
    .filter((m) => m.userId === meta.userId)
    .reduce((max, m) => Math.max(max, m.orderIndex), -1);

  const item: StoredMedia = {
    id: mediaId,
    userId: meta.userId,
    filename: meta.filename,
    mimeType: meta.mimeType,
    mediaType: meta.mediaType,
    originalSizeBytes: totalPlainBytes,
    thumbSizeBytes: thumbBuffer.length,
    source: 'upload',
    deleteFromDriveOnPublish: false,
    encryptedFilePath: encRelative,
    hasOriginalFile: true,
    thumbPath: thumbRelative,
    thumbDataUrl,
    width: meta.width,
    height: meta.height,
    aspectRatioLabel: meta.aspectRatioLabel,
    isVertical916: meta.isVertical916,
    durationSec: meta.durationSec,
    orderIndex: maxOrder + 1,
    createdAt: new Date().toISOString(),
  };

  // Clean up plaintext temp chunks immediately after encrypting to MEDIA_DIR
  for (const cp of chunkPaths) {
    try {
      await fs.promises.unlink(cp);
    } catch {
      // ignore
    }
  }

  return { item, encAbsolute, totalEncryptedBytes };
}

export function deleteUploadSessionDir(userId: string, uploadId: string): void {
  try {
    const dir = getUploadSessionDir(userId, uploadId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup failure
  }
}

export function cleanupStaleUploadSessions(maxAgeMs = UPLOAD_TTL_MS): number {
  let removed = 0;
  try {
    if (!fs.existsSync(UPLOADS_TMP_DIR)) return 0;
    const users = fs.readdirSync(UPLOADS_TMP_DIR, { withFileTypes: true });
    const now = Date.now();
    for (const u of users) {
      if (!u.isDirectory()) continue;
      const userDir = safeResolveInside(UPLOADS_TMP_DIR, u.name);
      const sessions = fs.readdirSync(userDir, { withFileTypes: true });
      for (const s of sessions) {
        const sPath = safeResolveInside(userDir, s.name);
        try {
          const stat = fs.statSync(sPath);
          if (now - stat.mtimeMs > maxAgeMs) {
            fs.rmSync(sPath, { recursive: true, force: true });
            removed += 1;
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  if (removed > 0) {
    logUploadTechnicalEvent({
      stage: 'cleanup',
      status: 'ok',
      message: `${removed} sessão(ões) temporária(s) expirada(s) removida(s).`,
    });
  }
  return removed;
}

export function validateVideoDurationServer(durationSec?: number): string | null {
  if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > MAX_VIDEO_DURATION_SEC) {
    const mins = Math.round(MAX_VIDEO_DURATION_SEC / 60);
    return `Vídeo excede a duração máxima permitida de ${mins} minutos (${Math.round(durationSec)}s enviados).`;
  }
  return null;
}

export function mapNodeFsError(err: unknown): { status: number; code: string; message: string } {
  const anyErr = err as { code?: string; message?: string };
  if (anyErr?.code === 'ENOSPC') {
    return {
      status: 507,
      code: 'DISK_FULL',
      message: 'Armazenamento temporário cheio no servidor. Tente novamente em instantes ou avise o suporte.',
    };
  }
  if (anyErr?.code === 'EMFILE' || anyErr?.code === 'ENFILE') {
    return {
      status: 503,
      code: 'SERVER_BUSY',
      message: 'Servidor ocupado recebendo outros arquivos. Clique em Retomar em alguns segundos.',
    };
  }
  return {
    status: 500,
    code: anyErr?.code || 'INTERNAL_ERROR',
    message: 'Falha interna ao gravar o arquivo no armazenamento temporário.',
  };
}
