import fs from 'node:fs';
import {
  PROVIDER_META,
  type PostResult,
  type SchedulerRunLog,
  type SchedulerStatusSnapshot,
  type SocialProvider,
} from '../src/types.ts';
import { decryptBuffer, decryptString, encryptString } from './crypto.ts';
import { loadEncryptedMediaFromCloud } from './firestoreSync.ts';
import {
  deletePreparedDeliveryAsset,
  logMetaDeliveryEvent,
  prepareMetaDeliveryAsset,
  type PreparedMetaDeliveryAsset,
} from './mediaDelivery.ts';
import { refreshProviderToken } from './oauth.ts';
import { cacheTemporarySignedMedia, publishToOfficialNetwork, sanitizeSecretText } from './socialApi.ts';
import {
  APP_TIMEZONE,
  MEDIA_DIR,
  addAuditLog,
  getDb,
  resolveRuntimeBaseUrl,
  safeResolveInside,
  saveDb,
  type StoredAccount,
  type StoredMedia,
  type StoredPost,
} from './store.ts';

const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
const SCHEDULER_INTERVAL_MS = 15_000;
const inFlightPostIds = new Set<string>();

function buildDemoUrl(provider: SocialProvider, handle: string, postId: string): string {
  const cleanHandle = handle.replace(/^@/, '').replace(/[^a-zA-Z0-9._-]/g, '') || 'avatix';
  const shortCode = postId.replace(/^post_/, '').slice(0, 8);
  return `https://post.avatix.com.br/demo/${provider}/${cleanHandle}/${shortCode}`;
}

export async function loadDecryptedMediaBuffer(
  media: StoredMedia,
  firebaseIdToken?: string,
): Promise<Buffer | null> {
  if (media.encryptedFilePath) {
    try {
      const resolved = safeResolveInside(MEDIA_DIR, media.encryptedFilePath);
      if (fs.existsSync(resolved)) {
        const encrypted = fs.readFileSync(resolved);
        return decryptBuffer(encrypted);
      }
    } catch {
      // Fall through to cloud storage
    }
  }
  if (firebaseIdToken) {
    const cloudEncrypted = await loadEncryptedMediaFromCloud(firebaseIdToken, media);
    if (cloudEncrypted) {
      return decryptBuffer(cloudEncrypted);
    }
  }
  return null;
}

async function maybeRefreshToken(account: StoredAccount): Promise<boolean> {
  const expiresAt = new Date(account.tokenExpiresAt).getTime();
  const now = Date.now();
  if (account.status === 'revoked') return false;

  if (account.mode === 'demo') {
    if (expiresAt - now < 24 * 60 * 60 * 1000) {
      account.tokenExpiresAt = new Date(now + 60 * 24 * 60 * 60 * 1000).toISOString();
      account.status = 'active';
      account.lastCheckedAt = new Date().toISOString();
    }
    return true;
  }

  // Real OAuth account: only attempt refresh when expired or expiring within 10 minutes
  if (!Number.isNaN(expiresAt) && expiresAt - now > 10 * 60 * 1000 && account.status !== 'expired') {
    return true;
  }

  try {
    const currentAccess = decryptString(account.encryptedAccessToken);
    const currentRefresh = decryptString(account.encryptedRefreshToken);
    const refreshed = await refreshProviderToken({
      provider: account.provider,
      refreshToken: currentRefresh,
      currentAccessToken: currentAccess,
    });
    if (refreshed) {
      account.encryptedAccessToken = encryptString(refreshed.accessToken);
      account.encryptedRefreshToken = encryptString(refreshed.refreshToken);
      account.tokenExpiresAt = new Date(now + refreshed.expiresInSec * 1000).toISOString();
      account.status = 'active';
      account.lastCheckedAt = new Date().toISOString();
      return true;
    }
    // If token isn't actually expired yet, allow attempt cleanly
    return Number.isNaN(expiresAt) || expiresAt > now;
  } catch {
    return false;
  }
}

export async function publishPostById(
  postId: string,
  options?: {
    force?: boolean;
    targetAccountId?: string;
    baseUrl?: string;
    firebaseIdToken?: string;
  },
): Promise<StoredPost | null> {
  const db = getDb();
  const post = db.posts.find((p) => p.id === postId);
  if (!post) return null;

  if (inFlightPostIds.has(postId)) {
    return post;
  }
  inFlightPostIds.add(postId);
  try {

  if (
    !options?.force &&
    !options?.targetAccountId &&
    post.status !== 'scheduled' &&
    post.status !== 'failed' &&
    post.status !== 'partial'
  ) {
    return post;
  }

  const targetAccounts = post.accountIds
    .map((id) => db.accounts.find((a) => a.id === id && a.userId === post.userId))
    .filter((a): a is StoredAccount => Boolean(a));

  if (targetAccounts.length === 0) {
    post.status = 'failed';
    post.lastError = 'Nenhuma conta vinculada selecionada para este post.';
    post.updatedAt = new Date().toISOString();
    addAuditLog('post_error', `Post ${post.id} falhou: sem conta vinculada.`, post.userId);
    saveDb();
    return post;
  }

  const media = db.media.find((m) => m.id === post.mediaId && m.userId === post.userId);
  if (!media) {
    post.status = 'failed';
    post.lastError = 'Mídia associada ao post não foi encontrada no armazenamento.';
    post.updatedAt = new Date().toISOString();
    saveDb();
    return post;
  }

  const existingByAccount = new Map<string, PostResult>(
    (post.results || []).map((r) => [r.accountId, r]),
  );

  // Check if at least one selected account actually still needs publishing
  const accountsNeedingRun = targetAccounts.filter((acc) => {
    const existing = existingByAccount.get(acc.id);
    if (existing?.status === 'published') return false; // Idempotency: never duplicate already published!
    if (options?.targetAccountId && acc.id !== options.targetAccountId) return false;
    return true;
  });

  if (accountsNeedingRun.length === 0 && !options?.targetAccountId) {
    // Recompute summary if all were already published
    const allPublished = targetAccounts.every((acc) => existingByAccount.get(acc.id)?.status === 'published');
    if (allPublished) {
      post.status = 'published';
      post.publishedAt = post.publishedAt || new Date().toISOString();
      post.lastError = undefined;
      post.nextRetryAt = undefined;
      if (media.hasOriginalFile) {
        if (media.encryptedFilePath) {
          try {
            const resolved = safeResolveInside(MEDIA_DIR, media.encryptedFilePath);
            if (fs.existsSync(resolved)) {
              fs.unlinkSync(resolved);
            }
          } catch {
            // ignore missing path
          }
          media.encryptedFilePath = undefined;
        }
        media.hasOriginalFile = false;
        media.originalDeletedAt = new Date().toISOString();
      }
      saveDb();
      return post;
    }
  }

  post.status = 'publishing';
  post.updatedAt = new Date().toISOString();

  // Only allocate full plaintext media Buffer in RAM when at least one pending OAuth account needs raw binary upload.
  const needsBinaryBuffer = accountsNeedingRun.some(
    (acc) =>
      acc.mode === 'oauth' &&
      (acc.provider === 'facebook' ||
        acc.provider === 'youtube' ||
        acc.provider === 'linkedin' ||
        acc.provider === 'tiktok'),
  );
  const needsMetaSignedDelivery = accountsNeedingRun.some(
    (acc) =>
      acc.mode === 'oauth' && (acc.provider === 'instagram' || acc.provider === 'threads'),
  );

  let mediaBuffer: Buffer | null = null;
  if (needsBinaryBuffer) {
    mediaBuffer = await loadDecryptedMediaBuffer(media, options?.firebaseIdToken);
    if (mediaBuffer && mediaBuffer.length <= 15 * 1024 * 1024) {
      cacheTemporarySignedMedia(media.id, mediaBuffer, media.mimeType || 'image/jpeg');
    }
  }

  let preparedMetaAsset: PreparedMetaDeliveryAsset | null = null;
  let metaPrepError: string | undefined;
  if (needsMetaSignedDelivery && !post.simulateError) {
    try {
      preparedMetaAsset = await prepareMetaDeliveryAsset(media, {
        firebaseIdToken: options?.firebaseIdToken,
        mediaBufferFallback: mediaBuffer,
        postId: post.id,
        provider: 'meta',
      });
    } catch (prepErr) {
      metaPrepError = prepErr instanceof Error ? prepErr.message : String(prepErr);
      logMetaDeliveryEvent({
        stage: 'prepare_failed',
        mediaId: media.id,
        postId: post.id,
        error: metaPrepError,
      });
    }
  }

  const nextResults: PostResult[] = [];
  for (const account of targetAccounts) {
    const meta = PROVIDER_META[account.provider];
    const existing = existingByAccount.get(account.id);
    const idempotencyKey = `${post.id}:${account.id}`;

    // Idempotency guarantee: NEVER re-publish a network that already succeeded for this post
    if (existing?.status === 'published') {
      nextResults.push({
        ...existing,
        idempotencyKey: existing.idempotencyKey || idempotencyKey,
        displayName: existing.displayName || account.displayName,
        avatarUrl: existing.avatarUrl || account.avatarUrl,
        accountType: existing.accountType || account.accountType,
      });
      continue;
    }

    // Selective retry mode: keep untouched accounts in their current state
    if (options?.targetAccountId && account.id !== options.targetAccountId) {
      nextResults.push(
        existing || {
          accountId: account.id,
          provider: account.provider,
          handle: account.handle,
          displayName: account.displayName,
          avatarUrl: account.avatarUrl,
          accountType: account.accountType,
          mode: account.mode,
          idempotencyKey,
          status: 'pending',
        },
      );
      continue;
    }

    const attemptedAt = new Date().toISOString();
    const baseResult: Omit<PostResult, 'status'> = {
      accountId: account.id,
      provider: account.provider,
      handle: account.handle,
      displayName: account.displayName,
      avatarUrl: account.avatarUrl,
      accountType: account.accountType,
      mode: account.mode,
      idempotencyKey,
      attemptedAt,
    };

    try {
      if (account.status === 'revoked' || account.status === 'expired') {
        nextResults.push({
          ...baseResult,
          status: 'failed',
          errorCode: 'ACCOUNT_EXPIRED',
          error: `A conta ${account.displayName} (${account.handle}) precisa ser reconectada via OAuth.`,
        });
        continue;
      }

      if (account.rateLimitRemaining <= 0) {
        nextResults.push({
          ...baseResult,
          status: 'failed',
          errorCode: 'RATE_LIMIT_REACHED',
          error: `Limite diário da rede ${meta.shortName} atingido na sua cota Avatix.`,
        });
        continue;
      }

      if (!(await maybeRefreshToken(account))) {
        nextResults.push({
          ...baseResult,
          status: 'failed',
          errorCode: 'TOKEN_REFRESH_FAILED',
          error: `Token expirado na conta ${account.displayName}. Clique em "Atualizar conta" ou reconecte via OAuth.`,
        });
        continue;
      }

      if (post.simulateError) {
        nextResults.push({
          ...baseResult,
          status: 'failed',
          errorCode: 'SIMULATED_ERROR',
          error: `Erro simulado pela ${meta.shortName}: falha de teste preservando o arquivo original.`,
        });
        continue;
      }

      const captionForNetwork = (
        post.networkCaptions?.[account.id] ||
        post.networkCaptions?.[account.provider] ||
        post.baseCaption ||
        ''
      ).trim();

      if (account.mode === 'oauth') {
        if (
          (account.provider === 'instagram' || account.provider === 'threads') &&
          metaPrepError &&
          !preparedMetaAsset
        ) {
          nextResults.push({
            ...baseResult,
            status: 'failed',
            errorCode: 'MEDIA_DELIVERY_PREP_FAILED',
            error: `Falha ao preparar o vídeo para entrega à Meta: ${metaPrepError}`,
            errorHint:
              'O arquivo original permanece seguro. Verifique se o vídeo não está corrompido e clique em "Tentar de novo".',
          });
          continue;
        }

        const outcome = await publishToOfficialNetwork({
          account,
          post,
          media,
          mediaBuffer,
          caption: captionForNetwork,
          baseUrl: resolveRuntimeBaseUrl(options?.baseUrl),
          deliveryAsset:
            account.provider === 'instagram' || account.provider === 'threads'
              ? preparedMetaAsset
              : undefined,
          onForceTranscode:
            account.provider === 'instagram' || account.provider === 'threads'
              ? async (profile = 'default') => {
                  const tc = await prepareMetaDeliveryAsset(media, {
                    firebaseIdToken: options?.firebaseIdToken,
                    forceTranscode: true,
                    profile,
                    mediaBufferFallback: mediaBuffer,
                    postId: post.id,
                    provider: account.provider,
                  });
                  if (profile !== 'threads_720p') {
                    preparedMetaAsset = tc;
                  }
                  return tc;
                }
              : undefined,
        });

        if (outcome.ok) {
          account.rateLimitRemaining = Math.max(0, account.rateLimitRemaining - 1);
          account.lastCheckedAt = new Date().toISOString();
          nextResults.push({
            ...baseResult,
            displayName: account.displayName,
            handle: account.handle,
            avatarUrl: account.avatarUrl,
            accountType: account.accountType,
            status: 'published',
            externalPostId: outcome.externalPostId,
            publicUrl: outcome.publicUrl,
            ...(outcome.transcodeNotice ? { transcodeNotice: outcome.transcodeNotice } : {}),
          });
        } else {
          nextResults.push({
            ...baseResult,
            status: 'failed',
            errorCode: outcome.errorCode || 'API_ERROR',
            error: outcome.error || `Falha na API oficial da ${meta.shortName}.`,
            ...(outcome.errorHint ? { errorHint: outcome.errorHint } : {}),
            ...(outcome.transcodeNotice ? { transcodeNotice: outcome.transcodeNotice } : {}),
          });
        }
        continue;
      }

      // Demo mode publication (strictly for accounts in 'demo' mode)
      account.rateLimitRemaining = Math.max(0, account.rateLimitRemaining - 1);
      account.lastCheckedAt = new Date().toISOString();
      const demoPostId = `demo_${post.id.replace(/^post_/, '')}_${account.provider}`;
      nextResults.push({
        ...baseResult,
        status: 'published',
        mode: 'demo',
        externalPostId: demoPostId,
        publicUrl: buildDemoUrl(account.provider, account.handle, post.id),
        metrics: {
          views: 120 + (post.id.charCodeAt(post.id.length - 1) % 380),
          likes: 14 + (post.id.charCodeAt(post.id.length - 2) % 64),
          comments: 2 + (post.id.charCodeAt(0) % 9),
          shares: 1 + (post.id.charCodeAt(1) % 7),
        },
      });
    } catch (unexpectedErr) {
      nextResults.push({
        ...baseResult,
        status: 'failed',
        errorCode: 'UNEXPECTED_ERROR',
        error: sanitizeSecretText(
          unexpectedErr instanceof Error ? unexpectedErr.message : String(unexpectedErr),
          [],
        ).slice(0, 320),
      });
    }
  }

  post.results = nextResults;
  post.updatedAt = new Date().toISOString();

  const publishedCount = nextResults.filter((r) => r.status === 'published').length;
  const failedResults = nextResults.filter((r) => r.status === 'failed');
  const pendingCount = nextResults.filter((r) => r.status === 'pending' || r.status === 'publishing').length;

  if (publishedCount === nextResults.length && nextResults.length > 0) {
    post.status = 'published';
    post.publishedAt = new Date().toISOString();
    post.lastError = undefined;
    post.nextRetryAt = undefined;

    // Delete original encrypted file & temp delivery cache ONLY when ALL selected networks succeeded!
    if (media.encryptedFilePath) {
      try {
        const resolved = safeResolveInside(MEDIA_DIR, media.encryptedFilePath);
        if (fs.existsSync(resolved)) {
          fs.unlinkSync(resolved);
        }
      } catch {
        // ignore missing path
      }
      media.encryptedFilePath = undefined;
    }
    deletePreparedDeliveryAsset(media.id);
    media.hasOriginalFile = false;
    media.originalDeletedAt = new Date().toISOString();

    const demoOnly = nextResults.every((r) => r.mode === 'demo');
    addAuditLog(
      'post_published',
      `Post ${post.id} publicado em todas as ${nextResults.length} conta(s) (${demoOnly ? 'modo demonstração' : 'API oficial'}). Mídia original removida.`,
      post.userId,
    );
  } else if (publishedCount > 0) {
    post.status = 'partial';
    post.retryCount += 1;
    const failedSummary = failedResults
      .map((r) => `${PROVIDER_META[r.provider].shortName}: ${r.error || 'erro'}`)
      .join(' | ');
    post.lastError = `${publishedCount}/${nextResults.length} rede(s) publicada(s). Falha em: ${failedSummary}`.slice(0, 480);
    const delay = RETRY_DELAYS_MS[Math.min(post.retryCount - 1, RETRY_DELAYS_MS.length - 1)];
    post.nextRetryAt =
      post.retryCount < post.maxRetries && !post.simulateError && pendingCount === 0
        ? new Date(Date.now() + delay).toISOString()
        : undefined;
    addAuditLog(
      'post_partial',
      `Post ${post.id} teve sucesso parcial (${publishedCount}/${nextResults.length}). Original preservado para nova tentativa (${APP_TIMEZONE}).`,
      post.userId,
    );
  } else {
    post.status = 'failed';
    post.retryCount += 1;
    post.lastError =
      failedResults[0]?.error || 'Falha ao publicar nas redes selecionadas.';
    const delay = RETRY_DELAYS_MS[Math.min(post.retryCount - 1, RETRY_DELAYS_MS.length - 1)];
    post.nextRetryAt =
      post.retryCount < post.maxRetries && !post.simulateError
        ? new Date(Date.now() + delay).toISOString()
        : undefined;
    addAuditLog(
      'post_error',
      `Post ${post.id} manteve arquivo original após erro (tentativa ${post.retryCount}, ${APP_TIMEZONE}).`,
      post.userId,
    );
  }

  saveDb();
  return post;
  } finally {
    inFlightPostIds.delete(postId);
  }
}

let isTickRunning = false;

export async function runSchedulerTick(
  trigger: SchedulerRunLog['trigger'] = 'interval',
): Promise<{
  skipped?: boolean;
  dueCount: number;
  processedCount: number;
  succeededCount: number;
  partialCount: number;
  failedCount: number;
  lastError?: string;
}> {
  if (isTickRunning) {
    return {
      skipped: true,
      dueCount: 0,
      processedCount: 0,
      succeededCount: 0,
      partialCount: 0,
      failedCount: 0,
    };
  }
  isTickRunning = true;
  const startedAt = new Date().toISOString();
  const db = getDb();
  if (!db.schedulerState) {
    db.schedulerState = { lastProcessedCount: 0, recentRuns: [] };
  }

  let dueCount = 0;
  let processedCount = 0;
  let succeededCount = 0;
  let partialCount = 0;
  let failedCount = 0;
  let tickError: string | undefined;

  try {
    const now = Date.now();
    const duePosts = db.posts
      .filter((p) => {
        if (inFlightPostIds.has(p.id)) return false;
        // Crash/restart recovery: rescue posts stuck in 'publishing' for over 2 minutes
        if (p.status === 'publishing') {
          const updatedMs = Date.parse(p.updatedAt || '');
          return Number.isNaN(updatedMs) || now - updatedMs > 120_000;
        }
        if (p.status === 'scheduled') {
          const schedMs = new Date(p.scheduledAt).getTime();
          return !Number.isNaN(schedMs) && schedMs <= now && p.accountIds.length > 0;
        }
        if (
          (p.status === 'failed' || p.status === 'partial') &&
          p.nextRetryAt &&
          p.retryCount < p.maxRetries &&
          !p.simulateError
        ) {
          const retryMs = new Date(p.nextRetryAt).getTime();
          return !Number.isNaN(retryMs) && retryMs <= now;
        }
        return false;
      })
      .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());

    dueCount = duePosts.length;
    const baseUrl = resolveRuntimeBaseUrl();

    for (const post of duePosts) {
      const wasStuckPublishing = post.status === 'publishing';
      const updated = await publishPostById(post.id, {
        force: wasStuckPublishing,
        baseUrl,
      });
      processedCount += 1;
      if (updated) {
        if (updated.status === 'published') succeededCount += 1;
        else if (updated.status === 'partial') partialCount += 1;
        else if (updated.status === 'failed') {
          failedCount += 1;
          tickError = updated.lastError;
        }
      }
    }
  } catch (err) {
    tickError = err instanceof Error ? err.message : String(err);
    db.schedulerState.lastError = tickError.slice(0, 320);
    db.schedulerState.lastErrorAt = new Date().toISOString();
    addAuditLog('scheduler_error', `Erro no agendador (${trigger}): ${db.schedulerState.lastError}`);
  } finally {
    const nextRunIso = new Date(Date.now() + SCHEDULER_INTERVAL_MS).toISOString();
    db.schedulerState.lastRunAt = startedAt;
    db.schedulerState.nextRunAt = nextRunIso;
    db.schedulerState.lastTrigger = trigger;
    db.schedulerState.lastProcessedCount = processedCount;
    if (tickError) {
      db.schedulerState.lastError = tickError.slice(0, 320);
      db.schedulerState.lastErrorAt = startedAt;
    } else if (processedCount > 0 && failedCount === 0) {
      db.schedulerState.lastError = undefined;
    }

    if (processedCount > 0 || trigger !== 'interval' || tickError) {
      const runEntry: SchedulerRunLog = {
        ranAt: startedAt,
        trigger,
        dueCount,
        processedCount,
        succeededCount,
        partialCount,
        failedCount,
        ...(tickError ? { error: tickError.slice(0, 240) } : {}),
      };
      db.schedulerState.recentRuns.unshift(runEntry);
      if (db.schedulerState.recentRuns.length > 20) {
        db.schedulerState.recentRuns = db.schedulerState.recentRuns.slice(0, 20);
      }
    }

    saveDb();
    isTickRunning = false;
  }

  return {
    dueCount,
    processedCount,
    succeededCount,
    partialCount,
    failedCount,
    lastError: tickError,
  };
}

export function getSchedulerStatusSnapshot(userId?: string): SchedulerStatusSnapshot {
  const db = getDb();
  const state = db.schedulerState || { lastProcessedCount: 0, recentRuns: [] };
  const now = Date.now();
  const scopedPosts = userId ? db.posts.filter((p) => p.userId === userId) : db.posts;

  const pendingScheduledCount = scopedPosts.filter(
    (p) => p.status === 'scheduled' && p.accountIds.length > 0,
  ).length;
  const dueOverdueCount = scopedPosts.filter((p) => {
    if (p.status === 'scheduled' && p.accountIds.length > 0) {
      const schedMs = new Date(p.scheduledAt).getTime();
      return !Number.isNaN(schedMs) && schedMs <= now;
    }
    if (p.status === 'partial' && p.nextRetryAt && p.retryCount < p.maxRetries && !p.simulateError) {
      const retryMs = new Date(p.nextRetryAt).getTime();
      return !Number.isNaN(retryMs) && retryMs <= now;
    }
    return false;
  }).length;

  const storedNextMs = state.nextRunAt ? Date.parse(state.nextRunAt) : 0;
  const nextRunAt =
    storedNextMs > now
      ? new Date(storedNextMs).toISOString()
      : new Date(now + SCHEDULER_INTERVAL_MS).toISOString();

  return {
    isRunning: isTickRunning,
    intervalSec: Math.round(SCHEDULER_INTERVAL_MS / 1000),
    lastRunAt: state.lastRunAt,
    nextRunAt,
    lastTrigger: state.lastTrigger,
    lastProcessedCount: state.lastProcessedCount,
    lastError: state.lastError,
    lastErrorAt: state.lastErrorAt,
    dueOverdueCount,
    pendingScheduledCount,
    recentRuns: userId ? undefined : state.recentRuns.slice(0, 12),
  };
}

let schedulerInterval: ReturnType<typeof setInterval> | null = null;
let startupRecoveryTimer: ReturnType<typeof setTimeout> | null = null;

export function startScheduler(): void {
  const db = getDb();
  if (!db.schedulerState) {
    db.schedulerState = { lastProcessedCount: 0, recentRuns: [] };
  }
  db.schedulerState.nextRunAt = new Date(Date.now() + 1_500).toISOString();
  saveDb();

  if (!startupRecoveryTimer) {
    startupRecoveryTimer = setTimeout(() => {
      void runSchedulerTick('startup_recovery').catch((err) => {
        console.error('Erro na recuperação inicial do agendador Avatix Post:', err);
      });
    }, 1_500);
  }

  if (schedulerInterval) return;
  schedulerInterval = setInterval(() => {
    void runSchedulerTick('interval').catch((err) => {
      console.error('Erro no agendador Avatix Post:', err);
    });
  }, SCHEDULER_INTERVAL_MS);
}
