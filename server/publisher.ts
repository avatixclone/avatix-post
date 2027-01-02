import fs from 'node:fs';
import {
  PROVIDER_META,
  type PostResult,
  type SchedulerRunLog,
  type SchedulerStatusSnapshot,
  type SocialProvider,
} from '../src/types.ts';
import { decryptBuffer, decryptString, encryptString } from './crypto.ts';
import { recordFirestoreMetric } from './firestoreRest.ts';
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
  addSystemAlert,
  getDb,
  resolveRuntimeBaseUrl,
  safeResolveInside,
  saveDb,
  type StoredAccount,
  type StoredMedia,
  type StoredPost,
} from './store.ts';

const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
const DEFAULT_MAX_RETRIES = 3;
const SCHEDULER_INTERVAL_MS = 15_000;
const inFlightPostIds = new Set<string>();

/**
 * Single source of truth for whether a post is due/waiting right now.
 * Used identically by runSchedulerTick, getSchedulerStatusSnapshot, and UI counters
 * so Admin, cycle logs, and Queue always display the exact same number.
 */
export function isPostDueNow(post: StoredPost, now = Date.now()): boolean {
  if (post.deadLetter || post.blockedByPermission) return false;
  if (post.status === 'publishing') {
    const updatedMs = Date.parse(post.updatedAt || '');
    return Number.isNaN(updatedMs) || now - updatedMs > 120_000;
  }
  if (post.status === 'scheduled') {
    const schedMs = new Date(post.scheduledAt).getTime();
    return !Number.isNaN(schedMs) && schedMs <= now && post.accountIds.length > 0;
  }
  const maxRetries = Math.max(1, post.maxRetries || DEFAULT_MAX_RETRIES);
  if (
    (post.status === 'failed' || post.status === 'partial') &&
    post.nextRetryAt &&
    post.retryCount < maxRetries &&
    !post.simulateError
  ) {
    const retryMs = new Date(post.nextRetryAt).getTime();
    return !Number.isNaN(retryMs) && retryMs <= now;
  }
  return false;
}

export function isEmailAlertConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim() || process.env.ALERT_WEBHOOK_URL?.trim());
}

export function getSaoPauloDateAndHour(date = new Date()): { dateKey: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return { dateKey: `${y}-${m}-${d}`, hour: hour === 24 ? 0 : hour, minute };
}

export function validateAccountPublishReadiness(account: StoredAccount): {
  ok: boolean;
  code?: string;
  reason?: string;
} {
  const meta = PROVIDER_META[account.provider];
  if (account.status === 'revoked') {
    return {
      ok: false,
      code: 'ACCOUNT_REVOKED',
      reason: `A conta ${account.displayName} (${account.handle}) foi revogada/desconectada. Clique em "Revincular" em Contas.`,
    };
  }
  if (account.status === 'expired') {
    return {
      ok: false,
      code: 'TOKEN_EXPIRED',
      reason: `A autorização da conta ${account.displayName} (${account.handle}) expirou (erro 190). Clique em "Revincular" em Contas.`,
    };
  }

  // Demo accounts only need active/expiring_soon status
  if (account.mode !== 'oauth') {
    return { ok: true };
  }

  if (account.provider === 'facebook' || account.provider === 'instagram') {
    const diagCode = account.metaDiagnostic?.diagnosisCode;
    if (
      diagCode &&
      [
        'TOKEN_EXPIRED',
        'MISSING_PAGES_MANAGE_POSTS',
        'MISSING_IG_PUBLISH_PERMISSION',
        'NONE_AUTHORIZED',
        'PAGE_WITHOUT_INSTAGRAM',
        'DEV_MODE_OR_APP_REVIEW',
      ].includes(diagCode)
    ) {
      return {
        ok: false,
        code: diagCode,
        reason:
          account.metaDiagnostic?.diagnosisSummary ||
          `Permissão Meta ausente ou revogada em ${meta.shortName} (${account.handle}). Clique em "Revincular" em Contas e mantenha a Página/conta marcada.`,
      };
    }

    const perms = Array.isArray(account.metaPermissions)
      ? account.metaPermissions.map((p) => String(p).trim().toLowerCase())
      : [];
    if (perms.length > 0) {
      if (account.provider === 'facebook' && !perms.includes('pages_manage_posts')) {
        return {
          ok: false,
          code: 'MISSING_PAGES_MANAGE_POSTS',
          reason: `Permissão "pages_manage_posts" ausente na Página ${account.displayName} (${account.handle}). Clique em "Revincular" em Contas e autorize a Página.`,
        };
      }
      if (account.provider === 'instagram' && !perms.includes('instagram_content_publish')) {
        return {
          ok: false,
          code: 'MISSING_IG_PUBLISH_PERMISSION',
          reason: `Permissão "instagram_content_publish" ausente em ${account.handle} (erro 10). Clique em "Revincular" em Contas e autorize o Instagram profissional.`,
        };
      }
    }

    const errText = String(account.profileFetchError || '').toLowerCase();
    if (
      errText.includes('(#10)') ||
      errText.includes('erro 10') ||
      errText.includes('(#190)') ||
      errText.includes('erro 190') ||
      errText.includes('session has expired') ||
      errText.includes('error validating access token')
    ) {
      return {
        ok: false,
        code: errText.includes('10') ? 'MISSING_IG_PUBLISH_PERMISSION' : 'TOKEN_EXPIRED',
        reason: `A Meta bloqueou o acesso a ${account.displayName} (${account.handle}): ${account.profileFetchError}. Clique em "Revincular" em Contas.`,
      };
    }
  }

  return { ok: true };
}

async function sendPermissionAlertEmailIfConfigured(params: {
  toEmail: string;
  subject: string;
  text: string;
}): Promise<boolean> {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
  const fromEmail = process.env.ALERT_FROM_EMAIL?.trim() || 'Avatix Post <alertas@avatix.com.br>';

  if (resendKey && params.toEmail) {
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [params.toEmail],
          subject: params.subject,
          text: params.text,
        }),
      });
      if (resp.ok) return true;
    } catch {
      // fall through
    }
  }

  if (webhookUrl) {
    try {
      const resp = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'avatix_post_permission_alert',
          to: params.toEmail,
          subject: params.subject,
          text: params.text,
          sentAt: new Date().toISOString(),
        }),
      });
      if (resp.ok) return true;
    } catch {
      // ignore
    }
  }

  return false;
}

function normalizeHandleKey(handle?: string): string {
  return String(handle || '').trim().replace(/^@+/, '').toLowerCase();
}

/**
 * When a user relinks an account via OAuth (even if Meta returns a new account card ID),
 * update `accountId` on future/failed/partial/draft posts sharing the same provider +
 * handle/externalId/pageId WITHOUT duplicating posts or already-published results.
 */
export function relinkAccountOnPosts(
  userId: string,
  account: StoredAccount,
  explicitOldAccountIds?: string[],
): { relinkedPostsCount: number; updatedPostIds: string[] } {
  const db = getDb();
  const userAccounts = db.accounts.filter((a) => a.userId === userId);
  const accountById = new Map(userAccounts.map((a) => [a.id, a]));
  const explicitSet = new Set((explicitOldAccountIds || []).filter((id) => id && id !== account.id));
  const targetHandle = normalizeHandleKey(account.handle);
  const targetExt = String(account.externalId || '').trim();
  const targetPageId = String(account.pageId || '').trim();
  const targetIgId = String(account.igUserId || '').trim();

  const matchesAccountIdentity = (candidateId: string): boolean => {
    if (candidateId === account.id) return false;
    if (explicitSet.has(candidateId)) return true;
    const oldAcc = accountById.get(candidateId);
    if (!oldAcc || oldAcc.provider !== account.provider) return false;
    if (targetExt && oldAcc.externalId && oldAcc.externalId === targetExt) return true;
    if (targetPageId && oldAcc.pageId && oldAcc.pageId === targetPageId) return true;
    if (targetIgId && oldAcc.igUserId && oldAcc.igUserId === targetIgId) return true;
    const oldHandle = normalizeHandleKey(oldAcc.handle);
    return Boolean(targetHandle && oldHandle && oldHandle === targetHandle);
  };

  const updatedPostIds: string[] = [];
  const nowIso = new Date().toISOString();

  for (const post of db.posts) {
    if (post.userId !== userId || post.status === 'published') continue;

    let changed = false;
    const newAccountIds: string[] = [];
    const replacedOldIds = new Set<string>();

    for (const id of post.accountIds || []) {
      if (matchesAccountIdentity(id)) {
        replacedOldIds.add(id);
        if (!newAccountIds.includes(account.id)) newAccountIds.push(account.id);
        changed = true;
      } else if (!newAccountIds.includes(id)) {
        newAccountIds.push(id);
      }
    }

    const hadBlockedForThisAccount =
      (post.blockedByPermission && newAccountIds.includes(account.id)) ||
      (post.results || []).some(
        (r) => r.accountId === account.id && r.status === 'failed' && r.errorCode === 'META_PERMISSION_BLOCKED',
      );

    if (!changed && !hadBlockedForThisAccount) continue;

    post.accountIds = newAccountIds;

    // Preserve ALL already-published results untouched (idempotency),
    // drop only failed/blocked rows belonging to the replaced old IDs or this relinked account.
    if (Array.isArray(post.results) && post.results.length > 0) {
      const cleanedResults: PostResult[] = [];
      for (const r of post.results) {
        if (r.status === 'published') {
          cleanedResults.push(r);
          continue;
        }
        if (replacedOldIds.has(r.accountId)) continue;
        if (r.accountId === account.id && r.status === 'failed' && r.errorCode === 'META_PERMISSION_BLOCKED') {
          continue;
        }
        cleanedResults.push(r);
      }
      post.results = cleanedResults;
    }

    // Re-check if all remaining accounts on this post are now ready
    const stillBlocked = post.accountIds.some((id) => {
      const acc = db.accounts.find((a) => a.id === id && a.userId === userId);
      return acc ? !validateAccountPublishReadiness(acc).ok : false;
    });
    if (!stillBlocked) {
      post.blockedByPermission = false;
      if (post.status === 'failed' && post.deadLetter) {
        post.deadLetter = false;
        post.retryCount = 0;
        post.lastError = undefined;
      }
    }
    post.updatedAt = nowIso;
    updatedPostIds.push(post.id);
  }

  if (updatedPostIds.length > 0) {
    addAuditLog(
      'account_relinked_posts',
      `Conta ${account.displayName} (${account.handle}) revinculada: ${updatedPostIds.length} post(s) futuro(s)/falho(s) atualizado(s) sem duplicar.`,
      userId,
    );
  }

  return { relinkedPostsCount: updatedPostIds.length, updatedPostIds };
}

export async function runDailyPermissionAlertCheck(force = false): Promise<{
  skipped: boolean;
  dateKey: string;
  checkedCount: number;
  blockedPostsCount: number;
  alertsCreated: number;
  emailsSent: number;
}> {
  const db = getDb();
  const { dateKey, hour, minute } = getSaoPauloDateAndHour(new Date());
  const isPast0730 = hour > 7 || (hour === 7 && minute >= 30);

  if (!force && (!isPast0730 || db.lastDailyAlertDateKey === dateKey)) {
    return {
      skipped: true,
      dateKey,
      checkedCount: 0,
      blockedPostsCount: 0,
      alertsCreated: 0,
      emailsSent: 0,
    };
  }

  const todaysPosts = db.posts.filter((p) => {
    if (p.status === 'published' || p.status === 'draft') return false;
    const postDateKey = getSaoPauloDateAndHour(new Date(p.scheduledAt)).dateKey;
    return postDateKey === dateKey;
  });

  let blockedPostsCount = 0;
  let alertsCreated = 0;
  let emailsSent = 0;
  const alertsByUser = new Map<string, string[]>();

  for (const post of todaysPosts) {
    const blockedReasons: string[] = [];
    for (const accId of post.accountIds || []) {
      const acc = db.accounts.find((a) => a.id === accId && a.userId === post.userId);
      if (!acc) {
        blockedReasons.push(`Conta removida (${accId})`);
        continue;
      }
      const readiness = validateAccountPublishReadiness(acc);
      if (!readiness.ok) {
        blockedReasons.push(`${PROVIDER_META[acc.provider].shortName} ${acc.handle}: ${readiness.reason}`);
      }
    }

    if (blockedReasons.length > 0) {
      blockedPostsCount += 1;
      const allBlocked = blockedReasons.length >= (post.accountIds?.length || 0);
      if (allBlocked && post.status === 'scheduled') {
        post.blockedByPermission = true;
        post.lastError = `Bloqueado na checagem das 07:30: ${blockedReasons[0]}`.slice(0, 480);
        post.updatedAt = new Date().toISOString();
      }
      const alreadyAlerted = (db.systemAlerts || []).some(
        (a) =>
          a.type === 'daily_0730_check' &&
          a.postId === post.id &&
          !a.dismissedAt &&
          getSaoPauloDateAndHour(new Date(a.createdAt)).dateKey === dateKey,
      );
      if (!alreadyAlerted) {
        const msg = `Post agendado para hoje (${dateKey}) está bloqueado por permissão/token: ${blockedReasons.join(' | ')}`;
        addSystemAlert({
          userId: post.userId,
          type: 'daily_0730_check',
          severity: 'critical',
          title: 'Post de hoje bloqueado por permissão Meta',
          message: msg.slice(0, 480),
          postId: post.id,
        });
        alertsCreated += 1;
      }
      const list = alertsByUser.get(post.userId) || [];
      list.push(`• Post ${post.id}: ${blockedReasons.join(' / ')}`);
      alertsByUser.set(post.userId, list);
    }
  }

  for (const [userId, lines] of alertsByUser.entries()) {
    const user = db.users.find((u) => u.id === userId);
    if (!user?.email) continue;
    const sent = await sendPermissionAlertEmailIfConfigured({
      toEmail: user.email,
      subject: `[Avatix Post] Alerta 07:30 — ${lines.length} post(s) bloqueado(s) hoje`,
      text: `Olá ${user.name},\n\nA verificação diária das 07:30 (${APP_TIMEZONE}) encontrou ${lines.length} post(s) agendado(s) para hoje (${dateKey}) com conta bloqueada ou sem permissão:\n\n${lines.join('\n')}\n\nAbra o painel em Contas e clique em "Revincular" para liberar a publicação sem duplicar posts.\n`,
    });
    if (sent) emailsSent += 1;
  }

  db.lastDailyAlertDateKey = dateKey;
  db.lastDailyAlertRunAt = new Date().toISOString();
  if (blockedPostsCount > 0 || force) {
    addAuditLog(
      'daily_0730_permission_check',
      `Checagem 07:30 (${dateKey}): ${todaysPosts.length} post(s) de hoje verificado(s), ${blockedPostsCount} bloqueado(s), ${alertsCreated} alerta(s), ${emailsSent} e-mail(s).`,
    );
  }
  saveDb();

  return {
    skipped: false,
    dateKey,
    checkedCount: todaysPosts.length,
    blockedPostsCount,
    alertsCreated,
    emailsSent,
  };
}

function applyFailureBackoffOrDeadLetter(post: StoredPost, errorMessage: string): void {
  const maxRetries = Math.max(1, post.maxRetries || DEFAULT_MAX_RETRIES);
  post.maxRetries = maxRetries;
  post.retryCount = (post.retryCount || 0) + 1;
  post.status = 'failed';
  post.updatedAt = new Date().toISOString();

  if (post.retryCount >= maxRetries || post.simulateError) {
    post.deadLetter = true;
    post.nextRetryAt = undefined;
    post.lastError =
      post.simulateError
        ? errorMessage
        : `${errorMessage} (tentativas automáticas encerradas após ${post.retryCount}/${maxRetries} tentativas — use "Tentar novamente" manualmente)`.slice(0, 480);
    addAuditLog(
      'post_dead_letter',
      `Post ${post.id} movido para erro definitivo após ${post.retryCount}/${maxRetries} tentativa(s): ${errorMessage}`,
      post.userId,
    );
  } else {
    post.deadLetter = false;
    const delay = RETRY_DELAYS_MS[Math.min(post.retryCount - 1, RETRY_DELAYS_MS.length - 1)];
    post.nextRetryAt = new Date(Date.now() + delay).toISOString();
    post.lastError = errorMessage.slice(0, 480);
    addAuditLog(
      'post_error',
      `Post ${post.id} falhou (tentativa ${post.retryCount}/${maxRetries}): ${errorMessage}. Próxima tentativa automática em ${Math.round(delay / 60_000)} min.`,
      post.userId,
    );
  }
}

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

  if (options?.force || options?.targetAccountId) {
    if (post.deadLetter) {
      post.deadLetter = false;
      post.retryCount = 0;
    }
    post.blockedByPermission = false;
  }

  const targetAccounts = post.accountIds
    .map((id) => db.accounts.find((a) => a.id === id && a.userId === post.userId))
    .filter((a): a is StoredAccount => Boolean(a));

  if (targetAccounts.length === 0) {
    applyFailureBackoffOrDeadLetter(post, 'Nenhuma conta vinculada selecionada para este post.');
    saveDb();
    return post;
  }

  const media = db.media.find((m) => m.id === post.mediaId && m.userId === post.userId);
  if (!media) {
    applyFailureBackoffOrDeadLetter(post, 'Mídia associada ao post não foi encontrada no armazenamento.');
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
      post.deadLetter = false;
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
      const readiness = validateAccountPublishReadiness(account);
      if (!readiness.ok) {
        nextResults.push({
          ...baseResult,
          status: 'failed',
          errorCode: 'META_PERMISSION_BLOCKED',
          error: readiness.reason || `A conta ${account.displayName} (${account.handle}) está bloqueada por permissão.`,
          errorHint: 'Abra a aba Contas e clique em "Revincular" para autorizar novamente sem perder ou duplicar seus posts.',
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

      const byAccountCaption = post.networkCaptions?.[account.id]?.trim();
      const byProviderCaption = post.networkCaptions?.[account.provider]?.trim();
      const captionForNetwork = (
        byAccountCaption ||
        byProviderCaption ||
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
            ...(outcome.tiktokStatus ? { tiktokStatus: outcome.tiktokStatus } : {}),
            ...(outcome.tiktokPublishId ? { tiktokPublishId: outcome.tiktokPublishId } : {}),
            ...(outcome.tiktokPrivacyLevel ? { tiktokPrivacyLevel: outcome.tiktokPrivacyLevel } : {}),
            ...(outcome.tiktokMode ? { tiktokMode: outcome.tiktokMode } : {}),
          });
        } else {
          nextResults.push({
            ...baseResult,
            status: 'failed',
            errorCode: outcome.errorCode || 'API_ERROR',
            error: outcome.error || `Falha na API oficial da ${meta.shortName}.`,
            ...(outcome.errorHint ? { errorHint: outcome.errorHint } : {}),
            ...(outcome.transcodeNotice ? { transcodeNotice: outcome.transcodeNotice } : {}),
            ...(outcome.tiktokStatus ? { tiktokStatus: outcome.tiktokStatus } : {}),
            ...(outcome.tiktokPublishId ? { tiktokPublishId: outcome.tiktokPublishId } : {}),
            ...(outcome.tiktokPrivacyLevel ? { tiktokPrivacyLevel: outcome.tiktokPrivacyLevel } : {}),
            ...(outcome.tiktokMode ? { tiktokMode: outcome.tiktokMode } : {}),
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
    const maxRetries = Math.max(1, post.maxRetries || DEFAULT_MAX_RETRIES);
    post.maxRetries = maxRetries;
    const failedSummary = failedResults
      .map((r) => `${PROVIDER_META[r.provider].shortName}: ${r.error || 'erro'}`)
      .join(' | ');
    post.lastError = `${publishedCount}/${nextResults.length} rede(s) publicada(s). Falha em: ${failedSummary}`.slice(0, 480);
    const delay = RETRY_DELAYS_MS[Math.min(post.retryCount - 1, RETRY_DELAYS_MS.length - 1)];
    if (post.retryCount < maxRetries && !post.simulateError && pendingCount === 0) {
      post.nextRetryAt = new Date(Date.now() + delay).toISOString();
      post.deadLetter = false;
    } else {
      post.nextRetryAt = undefined;
      post.deadLetter = post.retryCount >= maxRetries;
    }
    addAuditLog(
      'post_partial',
      `Post ${post.id} teve sucesso parcial (${publishedCount}/${nextResults.length}). Original preservado para nova tentativa (${APP_TIMEZONE}).`,
      post.userId,
    );
  } else {
    const allBlocked =
      failedResults.length > 0 && failedResults.every((r) => r.errorCode === 'META_PERMISSION_BLOCKED');
    if (allBlocked) {
      post.status = 'failed';
      post.blockedByPermission = true;
      post.deadLetter = true;
      post.nextRetryAt = undefined;
      post.retryCount = Math.max(post.retryCount || 0, 1);
      post.lastError = `Post BLOQUEADO por permissão/token Meta: ${failedResults[0]?.error || 'revincule a conta em Contas'}`.slice(0, 480);
      post.updatedAt = new Date().toISOString();

      const alertMsg = `${post.lastError} (publicação automática pausada até revincular a conta).`;
      const alert = addSystemAlert({
        userId: post.userId,
        type: 'meta_permission_blocked',
        severity: 'critical',
        title: 'Post bloqueado — revincule a conta Meta',
        message: alertMsg,
        postId: post.id,
        accountId: failedResults[0]?.accountId,
      });
      const owner = db.users.find((u) => u.id === post.userId);
      if (owner?.email) {
        void sendPermissionAlertEmailIfConfigured({
          toEmail: owner.email,
          subject: `[Avatix Post] Post bloqueado por permissão Meta`,
          text: `Olá ${owner.name},\n\nO post ${post.id} foi BLOQUEADO antes do envio para evitar falha silenciosa:\n${alertMsg}\n\nAcesse Contas → Revincular para corrigir sem duplicar seus agendamentos.\n`,
        }).then((sent) => {
          if (sent) {
            alert.emailSent = true;
            saveDb();
          }
        });
      }
      addAuditLog(
        'post_blocked_permission',
        `Post ${post.id} BLOQUEADO antes da publicação: ${failedResults.map((r) => `${r.provider}:${r.handle}`).join(', ')}.`,
        post.userId,
      );
    } else {
      post.blockedByPermission = false;
      applyFailureBackoffOrDeadLetter(
        post,
        failedResults[0]?.error || 'Falha ao publicar nas redes selecionadas.',
      );
    }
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
    // Register scheduler_tick flow in Firestore telemetry (0 extra reads when evaluating in-memory cache)
    recordFirestoreMetric('read', 'scheduler_tick', 0);

    // Daily 07:30 America/Sao_Paulo blocked-post permission check
    void runDailyPermissionAlertCheck(false).catch(() => undefined);

    const duePosts = db.posts
      .filter((p) => !inFlightPostIds.has(p.id) && isPostDueNow(p, now))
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
    (p) => p.status === 'scheduled' && !p.deadLetter && p.accountIds.length > 0,
  ).length;
  const dueOverdueCount = scopedPosts.filter((p) => isPostDueNow(p, now)).length;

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
