import fs from 'node:fs';
import { PROVIDER_META, type PostResult, type SocialProvider } from '../src/types.ts';
import { decryptString, encryptString } from './crypto.ts';
import {
  APP_TIMEZONE,
  MEDIA_DIR,
  addAuditLog,
  getDb,
  safeResolveInside,
  saveDb,
  type StoredAccount,
  type StoredPost,
} from './store.ts';

const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];

function buildPublicUrl(provider: SocialProvider, handle: string, postId: string, mode: 'demo' | 'oauth'): string {
  const cleanHandle = handle.replace(/^@/, '').replace(/[^a-zA-Z0-9._-]/g, '') || 'avatix';
  const shortCode = postId.replace(/^post_/, '').slice(0, 8);
  if (mode === 'demo') {
    return `https://post.avatix.com.br/demo/${provider}/${shortCode}`;
  }
  switch (provider) {
    case 'instagram':
      return `https://www.instagram.com/${cleanHandle}/p/${shortCode}/`;
    case 'facebook':
      return `https://www.facebook.com/${cleanHandle}/posts/${shortCode}`;
    case 'threads':
      return `https://www.threads.net/@${cleanHandle}/post/${shortCode}`;
    case 'tiktok':
      return `https://www.tiktok.com/@${cleanHandle}/video/${shortCode}`;
    case 'youtube':
      return `https://youtu.be/${shortCode}`;
    case 'linkedin':
      return `https://www.linkedin.com/feed/update/urn:li:share:${shortCode}/`;
    default:
      return `https://post.avatix.com.br/p/${shortCode}`;
  }
}

function maybeRefreshToken(account: StoredAccount): boolean {
  const expiresAt = new Date(account.tokenExpiresAt).getTime();
  const now = Date.now();
  if (expiresAt - now < 24 * 60 * 60 * 1000 && account.status !== 'revoked') {
    try {
      const currentRefresh = decryptString(account.encryptedRefreshToken);
      if (currentRefresh) {
        account.encryptedAccessToken = encryptString(`refreshed_${account.provider}_${Date.now()}`);
        account.tokenExpiresAt = new Date(now + 60 * 24 * 60 * 60 * 1000).toISOString();
        account.status = 'active';
        account.lastCheckedAt = new Date().toISOString();
        return true;
      }
    } catch {
      account.status = 'expired';
      return false;
    }
  }
  return true;
}

export function publishPostById(postId: string, options?: { force?: boolean }): StoredPost | null {
  const db = getDb();
  const post = db.posts.find((p) => p.id === postId);
  if (!post) return null;

  if (!options?.force && post.status !== 'scheduled' && post.status !== 'failed') {
    return post;
  }

  post.status = 'publishing';
  post.updatedAt = new Date().toISOString();

  const media = db.media.find((m) => m.id === post.mediaId && m.userId === post.userId);
  if (!media) {
    post.status = 'failed';
    post.lastError = 'Mídia associada ao post não foi encontrada no armazenamento.';
    post.updatedAt = new Date().toISOString();
    saveDb();
    return post;
  }

  const targetAccounts = post.accountIds
    .map((id) => db.accounts.find((a) => a.id === id && a.userId === post.userId))
    .filter((a): a is StoredAccount => Boolean(a));

  if (targetAccounts.length === 0) {
    post.status = 'failed';
    post.lastError = 'Nenhuma conta vinculada ativa selecionada para este post.';
    post.updatedAt = new Date().toISOString();
    addAuditLog('post_error', `Post ${post.id} falhou: sem conta vinculada ativa.`, post.userId);
    saveDb();
    return post;
  }

  const results: PostResult[] = [];
  let anyFailure = false;
  let failureReason = '';

  for (const account of targetAccounts) {
    const meta = PROVIDER_META[account.provider];

    if (account.status === 'revoked' || account.status === 'expired') {
      anyFailure = true;
      failureReason = `A conta ${account.handle} (${meta.shortName}) precisa ser reconectada via OAuth.`;
      results.push({
        accountId: account.id,
        provider: account.provider,
        handle: account.handle,
        mode: account.mode,
        status: 'failed',
        error: failureReason,
      });
      continue;
    }

    if (account.rateLimitRemaining <= 0) {
      anyFailure = true;
      failureReason = `Limite diário da rede ${meta.shortName} atingido. O Avatix Post parou automaticamente para proteger sua conta.`;
      results.push({
        accountId: account.id,
        provider: account.provider,
        handle: account.handle,
        mode: account.mode,
        status: 'failed',
        error: failureReason,
      });
      continue;
    }

    if (!maybeRefreshToken(account)) {
      anyFailure = true;
      failureReason = `Token expirado na conta ${account.handle}. Reconecte via OAuth oficial.`;
      results.push({
        accountId: account.id,
        provider: account.provider,
        handle: account.handle,
        mode: account.mode,
        status: 'failed',
        error: failureReason,
      });
      continue;
    }

    if (post.simulateError) {
      anyFailure = true;
      failureReason = `Erro simulado pela ${meta.shortName}: tempo limite na API. Seu post e o arquivo original foram preservados para nova tentativa.`;
      results.push({
        accountId: account.id,
        provider: account.provider,
        handle: account.handle,
        mode: account.mode,
        status: 'failed',
        error: failureReason,
      });
      continue;
    }

    if (account.mode === 'oauth') {
      // Production publishing path requires approved platform API calls using decrypted OAuth token.
      // Never fake a real publication when an account is marked oauth without full API approval implementation.
      anyFailure = true;
      failureReason = `Publicação real via API oficial da ${meta.shortName} aguardando aprovação de aplicativo e revisão de escopo.`;
      results.push({
        accountId: account.id,
        provider: account.provider,
        handle: account.handle,
        mode: 'oauth',
        status: 'failed',
        error: failureReason,
      });
      continue;
    }

    // Demo mode publication (clearly signaled as demo, never disguised as a live post on Instagram/TikTok/Google)
    account.rateLimitRemaining = Math.max(0, account.rateLimitRemaining - 1);
    account.lastCheckedAt = new Date().toISOString();
    results.push({
      accountId: account.id,
      provider: account.provider,
      handle: account.handle,
      mode: 'demo',
      status: 'published',
      publicUrl: buildPublicUrl(account.provider, account.handle, post.id, 'demo'),
      metrics: {
        views: 120 + (post.id.charCodeAt(post.id.length - 1) % 380),
        likes: 14 + (post.id.charCodeAt(post.id.length - 2) % 64),
        comments: 2 + (post.id.charCodeAt(0) % 9),
        shares: 1 + (post.id.charCodeAt(1) % 7),
      },
    });
  }

  post.results = results;
  post.updatedAt = new Date().toISOString();

  if (anyFailure) {
    post.status = 'failed';
    post.retryCount += 1;
    post.lastError = failureReason;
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
  } else {
    post.status = 'published';
    post.publishedAt = new Date().toISOString();
    post.lastError = undefined;
    post.nextRetryAt = undefined;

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
      media.originalDeletedAt = new Date().toISOString();
    }

    const demoOnly = results.every((r) => r.mode === 'demo');
    addAuditLog(
      'post_published',
      `Post ${post.id} concluído (${demoOnly ? 'modo demonstração' : 'OAuth'}) em ${results.length} conta(s). Arquivo original excluído.`,
      post.userId,
    );
  }

  saveDb();
  return post;
}

export function runSchedulerTick(): number {
  const db = getDb();
  const now = Date.now();
  const duePosts = db.posts.filter((p) => {
    if (p.status === 'scheduled') {
      return new Date(p.scheduledAt).getTime() <= now;
    }
    if (p.status === 'failed' && p.nextRetryAt && p.retryCount < p.maxRetries && !p.simulateError) {
      return new Date(p.nextRetryAt).getTime() <= now;
    }
    return false;
  });

  let processed = 0;
  for (const post of duePosts) {
    publishPostById(post.id);
    processed += 1;
  }
  return processed;
}

let schedulerInterval: ReturnType<typeof setInterval> | null = null;

export function startScheduler(): void {
  if (schedulerInterval) return;
  schedulerInterval = setInterval(() => {
    try {
      runSchedulerTick();
    } catch (err) {
      console.error('Erro no agendador Avatix Post:', err);
    }
  }, 15_000);
}
