import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createDecryptedFileStream, decryptBuffer } from './crypto.ts';
import { loadEncryptedMediaFromCloud } from './firestoreSync.ts';
import { MEDIA_DIR, UPLOADS_TMP_DIR, safeResolveInside, type StoredMedia } from './store.ts';

const execFileAsync = promisify(execFile);

export const DELIVERY_CACHE_DIR = path.join(UPLOADS_TMP_DIR, '_delivery');
const DELIVERY_TTL_MS = 45 * 60 * 1000;
const META_MAX_RECOMMENDED_BITRATE_BPS = 14_000_000; // 14 Mbps safe ceiling for IG Reels & Threads
const META_MAX_WIDTH = 1080;
const META_MAX_HEIGHT = 1920;
const META_MAX_FILE_BYTES = 300 * 1024 * 1024;
const META_MAX_FPS = 60;

export interface VideoProbeResult {
  formatName: string;
  sizeBytes: number;
  durationSec: number;
  bitRateBps: number;
  hasVideo: boolean;
  videoCodec: string;
  pixFmt: string;
  profile: string;
  level: number;
  width: number;
  height: number;
  fps: number;
  rotationDeg: number;
  hasAudio: boolean;
  audioCodec: string;
  audioSampleRate: number;
  audioChannels: number;
  hasFaststart: boolean;
  moovOffset: number | null;
  mdatOffset: number | null;
}

export interface MetaDeliveryCompliance {
  action: 'copy' | 'remux_faststart' | 'transcode';
  reasons: string[];
}

export type MetaTranscodeProfile = 'default' | 'threads_720p';

export interface PreparedMetaDeliveryAsset {
  mediaId: string;
  userId: string;
  filePath: string;
  coverPath?: string;
  mimeType: string;
  filename: string;
  rawSizeBytes: number;
  rawSha256: string;
  deliveredSizeBytes: number;
  deliveredSha256: string;
  integrityVerified: boolean;
  isVideo: boolean;
  action: 'copy' | 'remux_faststart' | 'transcode';
  profile?: MetaTranscodeProfile;
  reasons: string[];
  transcodeNotice?: string;
  probe?: VideoProbeResult;
  preparedAt: string;
  expiresAt: number;
  prepElapsedMs: number;
}

const deliveryRegistry = new Map<string, PreparedMetaDeliveryAsset>();
const inFlightPrep = new Map<string, Promise<PreparedMetaDeliveryAsset>>();

function ensureDeliveryDir(): void {
  if (!fs.existsSync(DELIVERY_CACHE_DIR)) {
    fs.mkdirSync(DELIVERY_CACHE_DIR, { recursive: true });
  }
}

export function sanitizeForDeliveryLog(raw: string): string {
  return String(raw || '')
    .replace(/([?&](?:sig|exp|access_token|refresh_token|client_secret|token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-~+/=]+/gi, '$1[REDACTED]')
    .slice(0, 420);
}

export function logMetaDeliveryEvent(event: Record<string, unknown>): void {
  const safe: Record<string, unknown> = {
    ts: new Date().toISOString(),
    component: 'meta_media_delivery',
  };
  for (const [k, v] of Object.entries(event)) {
    if (v === undefined || v === null) continue;
    const lowerKey = k.toLowerCase();
    if (
      lowerKey.includes('token') ||
      lowerKey.includes('secret') ||
      lowerKey === 'sig' ||
      lowerKey === 'signedurl' ||
      lowerKey === 'mediaurl' ||
      lowerKey === 'coverurl'
    ) {
      continue;
    }
    safe[k] = typeof v === 'string' ? sanitizeForDeliveryLog(v) : v;
  }
  console.log('[MetaMediaDelivery]', JSON.stringify(safe));
}

function getRegistryKey(mediaId: string, profile: MetaTranscodeProfile = 'default'): string {
  return profile === 'threads_720p' ? `${mediaId}:threads_720p` : mediaId;
}

function getSidecarPath(mediaId: string, profile: MetaTranscodeProfile = 'default'): string {
  const cleanId = mediaId.replace(/[^a-zA-Z0-9_-]/g, '');
  const suffix = profile === 'threads_720p' ? '.threads_720p.meta.json' : '.meta.json';
  return safeResolveInside(DELIVERY_CACHE_DIR, `${cleanId}${suffix}`);
}

function getAssetBasePrefix(mediaId: string): string {
  return mediaId.replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * Computes exact SHA-256 and byte length of a file by streaming in 256 KB chunks.
 */
export async function computeFileSha256(filePath: string): Promise<{ sizeBytes: number; sha256: string }> {
  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;
  await new Promise<void>((resolve, reject) => {
    const rs = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    rs.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += buf.length;
      hash.update(buf);
    });
    rs.on('end', () => resolve());
    rs.on('error', reject);
  });
  return { sizeBytes, sha256: hash.digest('hex') };
}

/**
 * Stream-decrypts an AES-256-GCM `.enc` file straight to disk without buffering the whole video in RAM.
 * Verifies GCM authentication tag at EOF and returns exact byte length + SHA-256 digest.
 */
export async function decryptEncryptedFileToTempFile(
  encFilePath: string,
  destFilePath: string,
): Promise<{ sizeBytes: number; sha256: string }> {
  const tmpPath = `${destFilePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const { stream, plaintextSize } = await createDecryptedFileStream(encFilePath);
  const hash = crypto.createHash('sha256');
  const writeStream = fs.createWriteStream(tmpPath, { mode: 0o600, highWaterMark: 256 * 1024 });

  let writtenBytes = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      let failed = false;
      const fail = (err: unknown) => {
        if (failed) return;
        failed = true;
        writeStream.destroy();
        reject(err instanceof Error ? err : new Error(String(err)));
      };

      stream.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        writtenBytes += buf.length;
        hash.update(buf);
        if (!writeStream.write(buf)) {
          const rs = stream as NodeJS.ReadableStream & { pause?: () => void };
          rs.pause?.();
          writeStream.once('drain', () => {
            const r = stream as NodeJS.ReadableStream & { resume?: () => void };
            r.resume?.();
          });
        }
      });
      stream.on('error', fail);
      writeStream.on('error', fail);
      stream.on('end', () => {
        if (!failed) {
          writeStream.end(() => resolve());
        }
      });
    });

    if (writtenBytes !== plaintextSize) {
      throw new Error(
        `Tamanho descriptografado divergente (esperado ${plaintextSize} bytes, obtido ${writtenBytes} bytes).`,
      );
    }

    await fs.promises.rename(tmpPath, destFilePath);
    return { sizeBytes: writtenBytes, sha256: hash.digest('hex') };
  } catch (err) {
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

/**
 * Inspects top-level MP4/MOV ISO BMFF boxes directly on disk to detect whether `moov`
 * appears BEFORE `mdat` (faststart / progressive streaming ready).
 */
export async function inspectMp4BoxOffsets(filePath: string): Promise<{
  moovOffset: number | null;
  mdatOffset: number | null;
  hasFaststart: boolean;
}> {
  let fd: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.stat(filePath);
    fd = await fs.promises.open(filePath, 'r');
    const hdr = Buffer.alloc(16);
    let offset = 0;
    let moovOffset: number | null = null;
    let mdatOffset: number | null = null;
    let loops = 0;

    while (offset + 8 <= stat.size && loops < 128) {
      loops += 1;
      const { bytesRead } = await fd.read(hdr, 0, 16, offset);
      if (bytesRead < 8) break;
      let boxSize = hdr.readUInt32BE(0);
      const boxType = hdr.subarray(4, 8).toString('ascii');
      if (boxSize === 1) {
        if (bytesRead < 16) break;
        const big = hdr.readBigUInt64BE(8);
        boxSize = Number(big);
      } else if (boxSize === 0) {
        boxSize = stat.size - offset;
      }
      if (!Number.isFinite(boxSize) || boxSize < 8) break;

      if (boxType === 'moov' && moovOffset === null) moovOffset = offset;
      if (boxType === 'mdat' && mdatOffset === null) mdatOffset = offset;
      if (moovOffset !== null && mdatOffset !== null) break;

      offset += boxSize;
    }

    const hasFaststart = moovOffset !== null && (mdatOffset === null || moovOffset < mdatOffset);
    return { moovOffset, mdatOffset, hasFaststart };
  } catch {
    return { moovOffset: null, mdatOffset: null, hasFaststart: false };
  } finally {
    await fd?.close().catch(() => undefined);
  }
}

function parseFractionFps(raw?: string): number {
  if (!raw) return 0;
  const parts = String(raw).split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(3));
    }
  }
  const v = Number(raw);
  return Number.isFinite(v) ? Number(v.toFixed(3)) : 0;
}

export async function probeVideoFile(filePath: string): Promise<VideoProbeResult> {
  const stat = await fs.promises.stat(filePath);
  const boxInfo = await inspectMp4BoxOffsets(filePath);

  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
  );

  const parsed = JSON.parse(stdout) as {
    format?: {
      format_name?: string;
      duration?: string;
      size?: string;
      bit_rate?: string;
    };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      pix_fmt?: string;
      profile?: string;
      level?: number;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      sample_rate?: string;
      channels?: number;
      tags?: { rotate?: string };
      side_data_list?: Array<{ rotation?: number }>;
    }>;
  };

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const vStream = streams.find((s) => s.codec_type === 'video');
  const aStream = streams.find((s) => s.codec_type === 'audio');

  let rotationDeg = 0;
  if (vStream?.tags?.rotate) {
    rotationDeg = Math.abs(Number(vStream.tags.rotate) || 0) % 360;
  } else if (Array.isArray(vStream?.side_data_list)) {
    const sd = vStream.side_data_list.find((d) => typeof d.rotation === 'number');
    if (sd && typeof sd.rotation === 'number') {
      rotationDeg = Math.abs(sd.rotation) % 360;
    }
  }

  let width = Number(vStream?.width || 0);
  let height = Number(vStream?.height || 0);
  if (rotationDeg === 90 || rotationDeg === 270) {
    const tmp = width;
    width = height;
    height = tmp;
  }

  const fps = parseFractionFps(vStream?.avg_frame_rate) || parseFractionFps(vStream?.r_frame_rate);
  const durationSec = Number(parsed.format?.duration || 0);
  const bitRateBps = Number(parsed.format?.bit_rate || 0) ||
    (durationSec > 0 ? Math.round((stat.size * 8) / durationSec) : 0);

  return {
    formatName: String(parsed.format?.format_name || '').toLowerCase(),
    sizeBytes: stat.size,
    durationSec: Number.isFinite(durationSec) ? Number(durationSec.toFixed(2)) : 0,
    bitRateBps,
    hasVideo: Boolean(vStream),
    videoCodec: String(vStream?.codec_name || '').toLowerCase(),
    pixFmt: String(vStream?.pix_fmt || '').toLowerCase(),
    profile: String(vStream?.profile || '').toLowerCase(),
    level: Number(vStream?.level || 0),
    width,
    height,
    fps,
    rotationDeg,
    hasAudio: Boolean(aStream),
    audioCodec: String(aStream?.codec_name || '').toLowerCase(),
    audioSampleRate: Number(aStream?.sample_rate || 0),
    audioChannels: Number(aStream?.channels || 0),
    hasFaststart: boxInfo.hasFaststart,
    moovOffset: boxInfo.moovOffset,
    mdatOffset: boxInfo.mdatOffset,
  };
}

export function assessMetaVideoCompliance(
  probe: VideoProbeResult,
  forceTranscode = false,
): MetaDeliveryCompliance {
  const reasons: string[] = [];

  if (forceTranscode) {
    reasons.push('reprocessamento compatível solicitado após falha na Meta');
    return { action: 'transcode', reasons };
  }

  if (!probe.hasVideo) {
    return { action: 'copy', reasons: ['sem trilha de vídeo detectada'] };
  }

  const isMp4Container = probe.formatName.includes('mp4') || probe.formatName.includes('mov');
  const needsVideoTranscode =
    probe.videoCodec !== 'h264' ||
    probe.pixFmt !== 'yuv420p' ||
    probe.width <= 0 ||
    probe.height <= 0 ||
    probe.width % 2 !== 0 ||
    probe.height % 2 !== 0 ||
    Math.max(probe.width, probe.height) > META_MAX_HEIGHT ||
    Math.min(probe.width, probe.height) > META_MAX_WIDTH ||
    probe.fps > META_MAX_FPS ||
    (probe.fps > 0 && probe.fps < 20) ||
    probe.level > 42 ||
    probe.bitRateBps > META_MAX_RECOMMENDED_BITRATE_BPS ||
    probe.sizeBytes > META_MAX_FILE_BYTES;

  const needsAudioTranscode =
    probe.hasAudio &&
    (probe.audioCodec !== 'aac' ||
      (probe.audioSampleRate > 0 && probe.audioSampleRate > 48_000) ||
      probe.audioChannels > 2);

  if (probe.videoCodec !== 'h264') reasons.push(`codec de vídeo ${probe.videoCodec || 'desconhecido'} → H.264`);
  if (probe.pixFmt !== 'yuv420p') reasons.push(`formato de pixel ${probe.pixFmt || 'desconhecido'} → yuv420p`);
  if (probe.width % 2 !== 0 || probe.height % 2 !== 0) reasons.push(`dimensões ímpares (${probe.width}x${probe.height})`);
  if (Math.max(probe.width, probe.height) > META_MAX_HEIGHT || Math.min(probe.width, probe.height) > META_MAX_WIDTH) {
    reasons.push(`resolução acima de 1080p (${probe.width}x${probe.height})`);
  }
  if (probe.fps > META_MAX_FPS || (probe.fps > 0 && probe.fps < 20)) reasons.push(`fps fora da faixa aceita (${probe.fps})`);
  if (probe.level > 42) reasons.push(`nível H.264 alto (${probe.level / 10})`);
  if (probe.bitRateBps > META_MAX_RECOMMENDED_BITRATE_BPS) {
    reasons.push(`bitrate alto (${(probe.bitRateBps / 1_000_000).toFixed(1)} Mbps)`);
  }
  if (needsAudioTranscode) {
    reasons.push(`áudio ${probe.audioCodec || 'desconhecido'} ${probe.audioSampleRate}Hz/${probe.audioChannels}ch → AAC estéreo 48kHz`);
  }

  if (needsVideoTranscode || needsAudioTranscode || !isMp4Container) {
    if (!isMp4Container) reasons.push(`contêiner ${probe.formatName || 'desconhecido'} → MP4`);
    if (!probe.hasFaststart) reasons.push('moov no final → faststart');
    return { action: 'transcode', reasons };
  }

  if (!probe.hasFaststart) {
    reasons.push('moov no final do arquivo → movido para o início (faststart sem perda)');
    return { action: 'remux_faststart', reasons };
  }

  return { action: 'copy', reasons: [] };
}

function buildTranscodeScaleFilter(
  probe: VideoProbeResult,
  profile: MetaTranscodeProfile = 'default',
): string {
  const isVertical = probe.height >= probe.width;
  if (profile === 'threads_720p') {
    const maxW = isVertical ? 720 : 1280;
    const maxH = isVertical ? 1280 : 720;
    return `scale='min(${maxW},trunc(iw/2)*2)':'min(${maxH},trunc(ih/2)*2)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
  }
  const maxW = isVertical ? 1080 : 1920;
  const maxH = isVertical ? 1920 : 1080;
  return `scale='min(${maxW},trunc(iw/2)*2)':'min(${maxH},trunc(ih/2)*2)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
}

async function runRemuxFaststart(inputPath: string, outputPath: string): Promise<void> {
  const tmpOut = `${outputPath}.${crypto.randomBytes(4).toString('hex')}.tmp.mp4`;
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        inputPath,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        tmpOut,
      ],
      { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 },
    );
    await fs.promises.rename(tmpOut, outputPath);
  } catch (err) {
    await fs.promises.unlink(tmpOut).catch(() => undefined);
    throw err;
  }
}

async function runMetaCompliantTranscode(
  inputPath: string,
  outputPath: string,
  probe: VideoProbeResult,
  aggressive = false,
  profile: MetaTranscodeProfile = 'default',
): Promise<void> {
  const tmpOut = `${outputPath}.${crypto.randomBytes(4).toString('hex')}.tmp.mp4`;
  const isThreads720p = profile === 'threads_720p';
  const targetFps = probe.fps > 30 ? '30' : probe.fps >= 20 ? String(Math.min(30, Math.round(probe.fps))) : '30';
  const h264Profile = isThreads720p ? 'main' : 'high';
  const h264Level = isThreads720p ? '3.1' : '4.1';
  const maxrate = isThreads720p ? '4M' : aggressive ? '5M' : '8M';
  const bufsize = isThreads720p ? '8M' : aggressive ? '10M' : '16M';
  const crf = isThreads720p ? '23' : aggressive ? '23' : '21';

  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    inputPath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-c:v',
    'libx264',
    '-profile:v',
    h264Profile,
    '-level',
    h264Level,
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'veryfast',
    '-crf',
    crf,
    '-maxrate',
    maxrate,
    '-bufsize',
    bufsize,
    '-vsync',
    'cfr',
    '-r',
    targetFps,
    '-vf',
    buildTranscodeScaleFilter(probe, profile),
    '-g',
    String(Number(targetFps) * 2),
    '-keyint_min',
    targetFps,
    '-sc_threshold',
    '0',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    tmpOut,
  ];

  try {
    await execFileAsync('ffmpeg', args, {
      timeout: 5 * 60 * 1000,
      maxBuffer: 4 * 1024 * 1024,
    });
    await fs.promises.rename(tmpOut, outputPath);
  } catch (err) {
    await fs.promises.unlink(tmpOut).catch(() => undefined);
    throw err;
  }
}

async function generateVideoCoverJpeg(videoPath: string, coverPath: string, durationSec: number): Promise<boolean> {
  const seekSec = durationSec > 2 ? '1.0' : durationSec > 0.6 ? '0.3' : '0';
  const tmpCover = `${coverPath}.${crypto.randomBytes(4).toString('hex')}.tmp.jpg`;
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        seekSec,
        '-i',
        videoPath,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(1080,iw)':-2",
        '-q:v',
        '3',
        '-f',
        'image2',
        tmpCover,
      ],
      { timeout: 30_000, maxBuffer: 1024 * 1024 },
    );
    const stat = await fs.promises.stat(tmpCover);
    if (stat.size <= 0) {
      await fs.promises.unlink(tmpCover).catch(() => undefined);
      return false;
    }
    await fs.promises.rename(tmpCover, coverPath);
    return true;
  } catch {
    await fs.promises.unlink(tmpCover).catch(() => undefined);
    return false;
  }
}

async function resolveEncryptedSourcePath(
  media: StoredMedia,
  firebaseIdToken?: string,
): Promise<string | null> {
  if (media.encryptedFilePath) {
    try {
      const resolved = safeResolveInside(MEDIA_DIR, media.encryptedFilePath);
      if (fs.existsSync(resolved)) {
        return resolved;
      }
    } catch {
      // fall through
    }
  }

  if (firebaseIdToken) {
    const cloudEncrypted = await loadEncryptedMediaFromCloud(firebaseIdToken, media);
    if (cloudEncrypted && cloudEncrypted.length > 28) {
      ensureDeliveryDir();
      const userDir = safeResolveInside(MEDIA_DIR, media.userId);
      if (!fs.existsSync(userDir)) {
        fs.mkdirSync(userDir, { recursive: true });
      }
      const fallbackPath = safeResolveInside(userDir, `${getAssetBasePrefix(media.id)}.enc`);
      await fs.promises.writeFile(fallbackPath, cloudEncrypted, { mode: 0o600 });
      media.encryptedFilePath = path.relative(MEDIA_DIR, fallbackPath);
      return fallbackPath;
    }
  }

  // Last resort: check if encrypted file is already present under standard user folder
  try {
    const guess = safeResolveInside(MEDIA_DIR, path.join(media.userId, `${getAssetBasePrefix(media.id)}.enc`));
    if (fs.existsSync(guess)) return guess;
  } catch {
    // ignore
  }

  return null;
}

function saveSidecar(asset: PreparedMetaDeliveryAsset): void {
  try {
    ensureDeliveryDir();
    fs.writeFileSync(getSidecarPath(asset.mediaId, asset.profile || 'default'), JSON.stringify(asset), {
      mode: 0o600,
    });
  } catch {
    // ignore sidecar write error
  }
}

export function getPreparedDeliveryAsset(
  mediaId: string,
  profile: MetaTranscodeProfile = 'default',
): PreparedMetaDeliveryAsset | null {
  const now = Date.now();
  const regKey = getRegistryKey(mediaId, profile);
  const inMem = deliveryRegistry.get(regKey);
  if (inMem) {
    if (inMem.expiresAt > now && fs.existsSync(inMem.filePath)) {
      return inMem;
    }
    deliveryRegistry.delete(regKey);
  }

  try {
    const sidecarPath = getSidecarPath(mediaId, profile);
    if (fs.existsSync(sidecarPath)) {
      const parsed = JSON.parse(fs.readFileSync(sidecarPath, 'utf8')) as PreparedMetaDeliveryAsset;
      if (parsed && parsed.expiresAt > now && parsed.filePath && fs.existsSync(parsed.filePath)) {
        const resolved = safeResolveInside(DELIVERY_CACHE_DIR, path.basename(parsed.filePath));
        parsed.filePath = resolved;
        if (parsed.coverPath) {
          const resolvedCover = safeResolveInside(DELIVERY_CACHE_DIR, path.basename(parsed.coverPath));
          parsed.coverPath = fs.existsSync(resolvedCover) ? resolvedCover : undefined;
        }
        deliveryRegistry.set(regKey, parsed);
        return parsed;
      }
    }
  } catch {
    // ignore corrupt sidecar
  }
  return null;
}

export async function prepareMetaDeliveryAsset(
  media: StoredMedia,
  options?: {
    firebaseIdToken?: string;
    forceTranscode?: boolean;
    profile?: MetaTranscodeProfile;
    mediaBufferFallback?: Buffer | null;
    postId?: string;
    provider?: string;
  },
): Promise<PreparedMetaDeliveryAsset> {
  const profile: MetaTranscodeProfile = options?.profile === 'threads_720p' ? 'threads_720p' : 'default';
  const forceTranscode = Boolean(options?.forceTranscode) || profile === 'threads_720p';
  const regKey = getRegistryKey(media.id, profile);
  const existing = getPreparedDeliveryAsset(media.id, profile);
  if (
    existing &&
    (!forceTranscode || existing.action === 'transcode') &&
    (profile !== 'threads_720p' || existing.profile === 'threads_720p') &&
    existing.expiresAt - Date.now() > 10 * 60 * 1000
  ) {
    return existing;
  }

  const inflightKey = `${regKey}:${forceTranscode ? 'transcode' : 'auto'}`;
  const currentPromise = inFlightPrep.get(inflightKey);
  if (currentPromise) return currentPromise;

  const task = (async (): Promise<PreparedMetaDeliveryAsset> => {
    const startMs = Date.now();
    ensureDeliveryDir();
    const safeId = getAssetBasePrefix(media.id);
    const isVideo = media.mediaType === 'video';
    const ext = isVideo
      ? '.mp4'
      : media.mimeType === 'image/png'
        ? '.png'
        : media.mimeType === 'image/webp'
          ? '.webp'
          : '.jpg';

    const rawFilePath = safeResolveInside(DELIVERY_CACHE_DIR, `${safeId}.${profile === 'threads_720p' ? 'raw_th' : 'raw'}${ext}`);
    const outTag = profile === 'threads_720p' ? 'threads_720p' : forceTranscode ? 'meta_tc' : 'meta';
    const deliveredFilePath = safeResolveInside(
      DELIVERY_CACHE_DIR,
      `${safeId}.${outTag}${ext}`,
    );
    const coverPath = safeResolveInside(DELIVERY_CACHE_DIR, `${safeId}.cover.jpg`);

    let rawSizeBytes = 0;
    let rawSha256 = '';

    const encPath = await resolveEncryptedSourcePath(media, options?.firebaseIdToken);
    if (encPath) {
      const decInfo = await decryptEncryptedFileToTempFile(encPath, rawFilePath);
      rawSizeBytes = decInfo.sizeBytes;
      rawSha256 = decInfo.sha256;
    } else if (options?.mediaBufferFallback && options.mediaBufferFallback.length > 0) {
      await fs.promises.writeFile(rawFilePath, options.mediaBufferFallback, { mode: 0o600 });
      rawSizeBytes = options.mediaBufferFallback.length;
      rawSha256 = crypto.createHash('sha256').update(options.mediaBufferFallback).digest('hex');
    } else if (media.encryptedFilePath) {
      // Final attempt if cloud storage holds a small buffer without explicit path
      const buf = decryptBuffer(await fs.promises.readFile(safeResolveInside(MEDIA_DIR, media.encryptedFilePath)));
      await fs.promises.writeFile(rawFilePath, buf, { mode: 0o600 });
      rawSizeBytes = buf.length;
      rawSha256 = crypto.createHash('sha256').update(buf).digest('hex');
    } else {
      throw new Error('Arquivo original não encontrado no disco nem no armazenamento em nuvem.');
    }

    // Verify decrypted plaintext length against recorded originalSizeBytes when available
    if (media.originalSizeBytes > 0 && rawSizeBytes !== media.originalSizeBytes) {
      logMetaDeliveryEvent({
        stage: 'decrypt_size_warning',
        mediaId: media.id,
        postId: options?.postId,
        expectedBytes: media.originalSizeBytes,
        actualBytes: rawSizeBytes,
      });
    }

    let action: 'copy' | 'remux_faststart' | 'transcode' = 'copy';
    let reasons: string[] = [];
    let probe: VideoProbeResult | undefined;
    let finalFilePath = rawFilePath;
    let deliveredSizeBytes = rawSizeBytes;
    let deliveredSha256 = rawSha256;
    let deliveredMimeType = media.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg');
    let transcodeNotice: string | undefined;
    let hasCover = false;

    if (isVideo) {
      deliveredMimeType = 'video/mp4';
      try {
        probe = await probeVideoFile(rawFilePath);
      } catch (probeErr) {
        logMetaDeliveryEvent({
          stage: 'ffprobe_failed',
          mediaId: media.id,
          postId: options?.postId,
          rawSizeBytes,
          error: probeErr instanceof Error ? probeErr.message : String(probeErr),
        });
      }

      if (probe) {
        const compliance = assessMetaVideoCompliance(probe, forceTranscode);
        action = compliance.action;
        reasons = compliance.reasons;

        if (action === 'remux_faststart') {
          try {
            await runRemuxFaststart(rawFilePath, deliveredFilePath);
            finalFilePath = deliveredFilePath;
            probe = await probeVideoFile(finalFilePath);
            transcodeNotice = 'Vídeo otimizado sem perda (faststart: índice moov movido para o início) para entrega à Meta.';
          } catch (remuxErr) {
            logMetaDeliveryEvent({
              stage: 'remux_fallback_to_transcode',
              mediaId: media.id,
              postId: options?.postId,
              error: remuxErr instanceof Error ? remuxErr.message : String(remuxErr),
            });
            action = 'transcode';
            reasons = [...reasons, 'remux rápido falhou → transcodificado para H.264/AAC'];
          }
        }

        if (action === 'transcode') {
          await runMetaCompliantTranscode(rawFilePath, deliveredFilePath, probe, forceTranscode, profile);
          finalFilePath = deliveredFilePath;
          probe = await probeVideoFile(finalFilePath);
          transcodeNotice =
            profile === 'threads_720p'
              ? 'Vídeo ajustado automaticamente para compatibilidade Threads (720p, H.264 Main@3.1, yuv420p, AAC 48kHz, faststart).'
              : `Vídeo ajustado para padrão Meta (MP4 H.264, yuv420p, AAC, faststart): ${reasons.join('; ')}.`;
        }

        if (finalFilePath !== rawFilePath) {
          const digest = await computeFileSha256(finalFilePath);
          deliveredSizeBytes = digest.sizeBytes;
          deliveredSha256 = digest.sha256;
          // Remove redundant raw copy to save disk space
          await fs.promises.unlink(rawFilePath).catch(() => undefined);
        }

        // Generate cover JPEG for Instagram Reels (non-blocking)
        hasCover = await generateVideoCoverJpeg(finalFilePath, coverPath, probe.durationSec);
      }
    }

    const prepElapsedMs = Date.now() - startMs;
    const integrityVerified =
      finalFilePath === rawFilePath
        ? deliveredSizeBytes === rawSizeBytes && deliveredSha256 === rawSha256
        : deliveredSizeBytes > 0 && Boolean(probe?.hasVideo);

    const asset: PreparedMetaDeliveryAsset = {
      mediaId: media.id,
      userId: media.userId,
      filePath: finalFilePath,
      coverPath: hasCover ? coverPath : undefined,
      mimeType: deliveredMimeType,
      filename: isVideo ? `${safeId}.mp4` : `${safeId}${ext}`,
      rawSizeBytes,
      rawSha256,
      deliveredSizeBytes,
      deliveredSha256,
      integrityVerified,
      isVideo,
      action,
      profile,
      reasons,
      transcodeNotice,
      probe,
      preparedAt: new Date().toISOString(),
      expiresAt: Date.now() + DELIVERY_TTL_MS,
      prepElapsedMs,
    };

    deliveryRegistry.set(regKey, asset);
    saveSidecar(asset);

    logMetaDeliveryEvent({
      stage: 'prepared',
      mediaId: media.id,
      postId: options?.postId,
      provider: options?.provider,
      profile,
      action,
      reasons: reasons.join(' | ') || undefined,
      rawSizeBytes,
      deliveredSizeBytes,
      integrityVerified,
      codec: probe?.videoCodec,
      videoProfile: probe?.profile,
      videoLevel: probe?.level,
      pixFmt: probe?.pixFmt,
      audioCodec: probe?.audioCodec,
      audioSampleRate: probe?.audioSampleRate,
      width: probe?.width,
      height: probe?.height,
      fps: probe?.fps,
      durationSec: probe?.durationSec,
      hasFaststart: probe?.hasFaststart,
      hasCover,
      elapsedMs: prepElapsedMs,
    });

    return asset;
  })();

  inFlightPrep.set(inflightKey, task);
  try {
    return await task;
  } finally {
    inFlightPrep.delete(inflightKey);
  }
}

export function deletePreparedDeliveryAsset(mediaId: string): void {
  const safeId = getAssetBasePrefix(mediaId);
  const existing = deliveryRegistry.get(mediaId);
  const existingTh = deliveryRegistry.get(getRegistryKey(mediaId, 'threads_720p'));
  deliveryRegistry.delete(mediaId);
  deliveryRegistry.delete(getRegistryKey(mediaId, 'threads_720p'));

  const candidates = [
    existing?.filePath,
    existing?.coverPath,
    existingTh?.filePath,
    getSidecarPath(mediaId, 'default'),
    getSidecarPath(mediaId, 'threads_720p'),
    path.join(DELIVERY_CACHE_DIR, `${safeId}.raw.mp4`),
    path.join(DELIVERY_CACHE_DIR, `${safeId}.raw_th.mp4`),
    path.join(DELIVERY_CACHE_DIR, `${safeId}.meta.mp4`),
    path.join(DELIVERY_CACHE_DIR, `${safeId}.meta_tc.mp4`),
    path.join(DELIVERY_CACHE_DIR, `${safeId}.threads_720p.mp4`),
    path.join(DELIVERY_CACHE_DIR, `${safeId}.raw.jpg`),
    path.join(DELIVERY_CACHE_DIR, `${safeId}.raw.png`),
    path.join(DELIVERY_CACHE_DIR, `${safeId}.raw.webp`),
    path.join(DELIVERY_CACHE_DIR, `${safeId}.cover.jpg`),
  ].filter((p): p is string => Boolean(p));

  for (const p of new Set(candidates)) {
    try {
      const resolved = safeResolveInside(DELIVERY_CACHE_DIR, path.basename(p));
      if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
    } catch {
      // ignore missing/unsafe path
    }
  }
}

export function cleanupExpiredDeliveryAssets(): number {
  let removed = 0;
  if (!fs.existsSync(DELIVERY_CACHE_DIR)) return 0;
  const now = Date.now();

  for (const [mediaId, asset] of deliveryRegistry.entries()) {
    if (asset.expiresAt <= now || !fs.existsSync(asset.filePath)) {
      deletePreparedDeliveryAsset(mediaId);
      removed += 1;
    }
  }

  for (const entry of fs.readdirSync(DELIVERY_CACHE_DIR)) {
    const full = path.join(DELIVERY_CACHE_DIR, entry);
    try {
      const stat = fs.statSync(full);
      if (now - stat.mtimeMs > DELIVERY_TTL_MS) {
        fs.unlinkSync(full);
        removed += 1;
      }
    } catch {
      // ignore
    }
  }
  return removed;
}
