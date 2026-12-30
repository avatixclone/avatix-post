const LEGACY_TOKEN_STORAGE_KEY = 'avatix_legacy_token';

function readStoredToken(): string | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage.getItem(LEGACY_TOKEN_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

let memoryToken: string | null = readStoredToken();
let firebaseTokenProvider: (() => Promise<string | null>) | null = null;

export function setFirebaseTokenProvider(provider: (() => Promise<string | null>) | null): void {
  firebaseTokenProvider = provider;
}

export function setAuthToken(token: string | null): void {
  memoryToken = token;
  try {
    if (typeof window !== 'undefined') {
      if (token) {
        window.sessionStorage.setItem(LEGACY_TOKEN_STORAGE_KEY, token);
      } else {
        window.sessionStorage.removeItem(LEGACY_TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
}

export function getAuthToken(): string | null {
  return memoryToken || readStoredToken();
}

export async function getBearerToken(): Promise<string | null> {
  if (firebaseTokenProvider) {
    try {
      const fbToken = await firebaseTokenProvider();
      if (fbToken) return fbToken;
    } catch {
      // ignore
    }
  }
  return getAuthToken();
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'AvatixPost');

  if (!headers.has('Authorization')) {
    const resolvedToken = await getBearerToken();
    if (resolvedToken) {
      headers.set('Authorization', `Bearer ${resolvedToken}`);
    }
  }

  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let message = 'Erro ao comunicar com o servidor.';
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatCurrencyBRL(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

export function formatDateTimePtBr(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatShortDatePtBr(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: 'short',
  });
}

export interface MediaInspectResult {
  thumb: string;
  width?: number;
  height?: number;
  durationSec?: number;
  aspectRatioLabel?: string;
  isVertical916?: boolean;
  error?: string;
}

function classifyAspectRatio(width: number, height: number): {
  label: string;
  isVertical916: boolean;
} {
  if (!width || !height) return { label: 'indefinido', isVertical916: false };
  const ratio = width / height;
  if (Math.abs(ratio - 9 / 16) <= 0.08) return { label: 'Vertical 9:16', isVertical916: true };
  if (Math.abs(ratio - 4 / 5) <= 0.08) return { label: 'Retrato 4:5', isVertical916: false };
  if (Math.abs(ratio - 1) <= 0.08) return { label: 'Quadrado 1:1', isVertical916: false };
  if (Math.abs(ratio - 16 / 9) <= 0.12) return { label: 'Horizontal 16:9', isVertical916: false };
  return ratio < 1
    ? { label: `Vertical (${width}×${height})`, isVertical916: ratio <= 0.65 }
    : { label: `Horizontal (${width}×${height})`, isVertical916: false };
}

export async function inspectAndThumbnailFile(file: File): Promise<MediaInspectResult> {
  return new Promise((resolve) => {
    const MAX = 360;
    const objectUrl = URL.createObjectURL(file);
    let settled = false;

    const finish = (result: MediaInspectResult) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(objectUrl);
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ thumb: '', error: 'Tempo esgotado ao ler o arquivo.' });
    }, 8000);

    if (file.type.startsWith('image/')) {
      const img = new Image();
      img.onload = () => {
        clearTimeout(timer);
        const ar = classifyAspectRatio(img.width, img.height);
        const scale = Math.min(1, MAX / Math.max(img.width || 1, img.height || 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish({ thumb: '', width: img.width, height: img.height, aspectRatioLabel: ar.label, isVertical916: ar.isVertical916 });
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        finish({
          thumb: canvas.toDataURL('image/jpeg', 0.72),
          width: img.width,
          height: img.height,
          aspectRatioLabel: ar.label,
          isVertical916: ar.isVertical916,
        });
      };
      img.onerror = () => {
        clearTimeout(timer);
        finish({ thumb: '', error: 'Imagem corrompida ou formato não reconhecido pelo navegador.' });
      };
      img.src = objectUrl;
      return;
    }

    if (file.type.startsWith('video/')) {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.onloadeddata = () => {
        video.currentTime = Math.min(0.5, video.duration || 0);
      };
      video.onseeked = () => {
        clearTimeout(timer);
        const ar = classifyAspectRatio(video.videoWidth, video.videoHeight);
        const scale = Math.min(1, MAX / Math.max(video.videoWidth || 1, video.videoHeight || 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round((video.videoWidth || 320) * scale));
        canvas.height = Math.max(1, Math.round((video.videoHeight || 240) * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish({
            thumb: '',
            width: video.videoWidth,
            height: video.videoHeight,
            durationSec: Number.isFinite(video.duration) ? Math.round(video.duration) : undefined,
            aspectRatioLabel: ar.label,
            isVertical916: ar.isVertical916,
          });
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish({
          thumb: canvas.toDataURL('image/jpeg', 0.72),
          width: video.videoWidth,
          height: video.videoHeight,
          durationSec: Number.isFinite(video.duration) ? Math.round(video.duration) : undefined,
          aspectRatioLabel: ar.label,
          isVertical916: ar.isVertical916,
        });
      };
      video.onerror = () => {
        clearTimeout(timer);
        finish({ thumb: '', error: 'Vídeo não pôde ser lido. Prefira MP4 (H.264) ou WEBM.' });
      };
      video.src = objectUrl;
      return;
    }

    clearTimeout(timer);
    finish({ thumb: '', error: `Formato não suportado (${file.type || 'desconhecido'}).` });
  });
}
