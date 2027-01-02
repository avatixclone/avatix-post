import type {
  AccountType,
  MetaAuthorizedPageInfo,
  MetaDiscoveryDiagnostic,
  MetaDiscoveryErrorCode,
  MetaGranularScopeDiagnostic,
  MetaRouteDiagnostic,
  MetaTargetDiagnostic,
  SocialProvider,
  TikTokCreatorInfo,
  TikTokPublishMode,
  TikTokResultStatus,
} from '../src/types.ts';
import { decryptString, signMediaDownloadToken } from './crypto.ts';
import { logMetaDeliveryEvent, type PreparedMetaDeliveryAsset } from './mediaDelivery.ts';
import {
  getEffectiveTikTokConfig,
  resolveRuntimeBaseUrl,
  type StoredAccount,
  type StoredMedia,
  type StoredPost,
} from './store.ts';

export interface MetaAuthorizedPage extends MetaAuthorizedPageInfo {
  pageAccessToken: string;
  hasDedicatedPageToken?: boolean;
  pendingToken?: boolean;
}

export interface FetchedAccountProfile {
  handle: string;
  displayName: string;
  externalId?: string;
  avatarUrl?: string;
  accountType?: AccountType;
  pageId?: string;
  pageAccessToken?: string;
  linkedPageName?: string;
  igUserId?: string;
  igUsername?: string;
  igDisplayName?: string;
  igAvatarUrl?: string;
  metaTasks?: string[];
  metaPermissions?: string[];
  metaDiagnostic?: MetaDiscoveryDiagnostic;
  requiresPageSelection?: boolean;
  discoveredPages?: MetaAuthorizedPage[];
  profileFetchError?: string;
  availablePagesCount?: number;
}

export interface PublishNetworkOutput {
  ok: boolean;
  externalPostId?: string;
  publicUrl?: string;
  errorCode?: string;
  error?: string;
  errorHint?: string;
  transcodeNotice?: string;
  tiktokStatus?: TikTokResultStatus;
  tiktokPublishId?: string;
  tiktokPrivacyLevel?: string;
  tiktokMode?: TikTokPublishMode;
}

const DEFAULT_LINKEDIN_VERSION = (process.env.LINKEDIN_API_VERSION || '202611').trim();
const FALLBACK_LINKEDIN_VERSIONS = [DEFAULT_LINKEDIN_VERSION, '202604', '202601'];

function getApiBaseOverrides() {
  return {
    linkedin: (process.env.AVATIX_LINKEDIN_API_BASE || 'https://api.linkedin.com').replace(/\/+$/, ''),
    graphFb: (process.env.AVATIX_FACEBOOK_GRAPH_BASE || 'https://graph.facebook.com/v21.0').replace(/\/+$/, ''),
    graphIg: (process.env.AVATIX_INSTAGRAM_GRAPH_BASE || 'https://graph.instagram.com').replace(/\/+$/, ''),
    threads: (process.env.AVATIX_THREADS_GRAPH_BASE || 'https://graph.threads.net/v1.0').replace(/\/+$/, ''),
    youtube: (process.env.AVATIX_YOUTUBE_API_BASE || 'https://www.googleapis.com').replace(/\/+$/, ''),
    tiktok: (process.env.AVATIX_TIKTOK_API_BASE || 'https://open.tiktokapis.com').replace(/\/+$/, ''),
  };
}

export function sanitizeSecretText(raw: string, secrets: Array<string | undefined>): string {
  let clean = raw || '';
  for (const s of secrets) {
    if (s && s.length >= 6) {
      clean = clean.split(s).join('[REDACTED]');
    }
  }
  clean = clean
    .replace(/(Bearer\s+)[A-Za-z0-9._\-~+/=]+/gi, '$1[REDACTED]')
    .replace(/((?:access_token|refresh_token|client_secret|token)=)[^&\s]+/gi, '$1[REDACTED]');
  return clean.trim();
}

async function parseJsonSafe(res: Response): Promise<{ json: Record<string, unknown> | null; text: string }> {
  const text = await res.text().catch(() => '');
  if (!text) return { json: null, text: '' };
  try {
    return { json: JSON.parse(text) as Record<string, unknown>, text };
  } catch {
    return { json: null, text };
  }
}

function extractApiError(
  status: number,
  parsed: { json: Record<string, unknown> | null; text: string },
  secrets: Array<string | undefined>,
): { code: string; message: string } {
  const j = parsed.json;
  let code = `HTTP_${status}`;
  let msg = '';

  if (j) {
    const errObj = j.error as Record<string, unknown> | string | undefined;
    if (typeof errObj === 'object' && errObj !== null) {
      if (errObj.code !== undefined) code = String(errObj.code);
      else if (j.code !== undefined) code = String(j.code);
      msg = String(errObj.message || errObj.error_user_msg || j.error_description || '');
    } else if (typeof errObj === 'string') {
      code = errObj;
      msg = String(j.error_description || j.message || errObj);
    } else if (j.message || j.error_message) {
      if (j.code !== undefined || j.status !== undefined) code = String(j.code ?? j.status);
      msg = String(j.message || j.error_message || '');
    }
  }

  if (!msg) {
    msg = parsed.text.slice(0, 320) || `Resposta HTTP ${status}`;
  }

  return {
    code: sanitizeSecretText(code, secrets),
    message: sanitizeSecretText(msg, secrets).slice(0, 420),
  };
}

const tempMediaCache = new Map<string, { buffer: Buffer; mimeType: string; expiresAt: number }>();

export function cacheTemporarySignedMedia(mediaId: string, buffer: Buffer, mimeType: string, ttlMs = 15 * 60 * 1000): void {
  const now = Date.now();
  for (const [k, v] of tempMediaCache.entries()) {
    if (v.expiresAt <= now) tempMediaCache.delete(k);
  }
  if (tempMediaCache.size >= 20) {
    const oldest = tempMediaCache.keys().next().value;
    if (oldest) tempMediaCache.delete(oldest);
  }
  tempMediaCache.set(mediaId, { buffer, mimeType, expiresAt: now + ttlMs });
}

export function getCachedSignedMedia(mediaId: string): { buffer: Buffer; mimeType: string } | null {
  const entry = tempMediaCache.get(mediaId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    tempMediaCache.delete(mediaId);
    return null;
  }
  return { buffer: entry.buffer, mimeType: entry.mimeType };
}

export function buildSignedMediaUrl(
  media: StoredMedia,
  baseUrl?: string,
  ttlSec = 1800,
  variant: 'original' | 'threads_720p' = 'original',
): string {
  const cleanBase = resolveRuntimeBaseUrl(baseUrl);
  const { exp, sig } = signMediaDownloadToken(media.id, media.userId, ttlSec, variant);
  const variantParam = variant === 'original' ? '' : `variant=${variant}&`;
  return `${cleanBase}/api/media/public/${encodeURIComponent(media.id)}?${variantParam}exp=${exp}&sig=${encodeURIComponent(sig)}`;
}

export function buildSignedCoverUrl(media: StoredMedia, baseUrl?: string, ttlSec = 1800): string {
  const cleanBase = resolveRuntimeBaseUrl(baseUrl);
  const { exp, sig } = signMediaDownloadToken(media.id, media.userId, ttlSec, 'cover');
  return `${cleanBase}/api/media/public/${encodeURIComponent(media.id)}?variant=cover&exp=${exp}&sig=${encodeURIComponent(sig)}`;
}

interface RawMetaIgNode {
  id?: string;
  username?: string;
  name?: string;
  profile_picture_url?: string;
}

interface RawMetaPageNode {
  id?: string;
  name?: string;
  username?: string;
  picture?: { data?: { url?: string } };
  access_token?: string;
  tasks?: string[];
  instagram_business_account?: RawMetaIgNode;
  connected_instagram_account?: RawMetaIgNode;
}

export function maskMetaTargetId(rawId: string): string {
  const clean = String(rawId || '').trim();
  if (!clean) return '****';
  if (clean.length <= 4) return '****';
  if (clean.length <= 8) return `${clean.slice(0, 2)}...${clean.slice(-2)}`;
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

interface MetaTokenInspectionResult {
  tokenType: string;
  appId?: string;
  isValid?: boolean;
  expiresAt?: string;
  permissionsGranted: string[];
  permissionsDeclined: string[];
  granularScopes: MetaGranularScopeDiagnostic[];
  rawTargetIdsByScope: Map<string, string[]>;
  routes: MetaRouteDiagnostic[];
  hasExpiredError: boolean;
  hasDevOrReviewError: boolean;
  hasRateLimitError?: boolean;
  lastErrorText?: string;
}

function classifyMetaGraphError(code?: string, message?: string): {
  isExpired: boolean;
  isDevOrReview: boolean;
  isRateLimit: boolean;
} {
  const c = String(code || '').trim();
  const m = String(message || '').toLowerCase();
  const isExpired =
    c === '190' ||
    m.includes('session has expired') ||
    m.includes('invalid oauth') ||
    m.includes('error validating access token');
  const isRateLimit =
    c === '4' ||
    c === '17' ||
    c === '32' ||
    c === '613' ||
    m.includes('application request limit reached') ||
    m.includes('user request limit reached') ||
    m.includes('rate limit') ||
    m.includes('too many calls');
  const isDevOrReview =
    c === '10' ||
    c === '200' ||
    m.includes('app not active') ||
    m.includes('app review') ||
    m.includes('development mode') ||
    m.includes('does not have capability') ||
    m.includes('requires app review');
  return { isExpired, isDevOrReview, isRateLimit };
}

/**
 * Normalizes hashtags (guaranteeing leading `#`, deduplicating tags already in caption)
 * and safely composes captions across ALL social networks without stripping `#` or
 * slicing a hashtag/URL in half when a platform limit (e.g. Threads 500 chars) applies.
 */
export function composeSafeNetworkCaption(
  caption: string,
  hashtags: string[],
  maxChars?: number,
): string {
  const cleanCaption = String(caption || '').trim();
  const existingTags = new Set(
    (cleanCaption.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.toLowerCase()),
  );

  const normalizedTags: string[] = [];
  for (const rawEntry of hashtags || []) {
    const tokens = String(rawEntry || '')
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    for (const token of tokens) {
      const cleaned = token.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');
      if (!cleaned) continue;
      const hashTag = `#${cleaned}`;
      const lower = hashTag.toLowerCase();
      if (!existingTags.has(lower)) {
        existingTags.add(lower);
        normalizedTags.push(hashTag);
      }
    }
  }

  const tagsBlock = normalizedTags.join(' ');
  const combined = [cleanCaption, tagsBlock].filter(Boolean).join('\n\n').trim();
  if (!maxChars || combined.length <= maxChars) return combined;

  // Keep hashtags intact whenever possible by trimming only the body on a whitespace boundary.
  if (tagsBlock && tagsBlock.length + 2 < maxChars) {
    const bodyBudget = maxChars - tagsBlock.length - 2; // reserve "\n\n"
    let trimmedBody = cleanCaption.slice(0, Math.max(0, bodyBudget)).trim();
    if (trimmedBody.length < cleanCaption.length) {
      const lastSpace = trimmedBody.lastIndexOf(' ');
      if (lastSpace > bodyBudget * 0.45) {
        trimmedBody = trimmedBody.slice(0, lastSpace).trim();
      }
      if (trimmedBody.length >= 4 && trimmedBody.length + 1 <= bodyBudget) {
        trimmedBody = `${trimmedBody}…`;
      }
    }
    return [trimmedBody, tagsBlock].filter(Boolean).join('\n\n').trim();
  }

  // Fallback: truncate cleanly at whitespace so no token/hashtag is broken mid-word.
  const slice = combined.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  return (lastSpace > maxChars * 0.5 ? slice.slice(0, lastSpace) : slice).trim();
}

export async function inspectMetaTokenAndPermissions(
  accessToken: string,
  options?: { authFlow?: MetaDiscoveryDiagnostic['authFlow'] },
): Promise<MetaTokenInspectionResult> {
  const bases = getApiBaseOverrides();
  const metaClientId = process.env.META_APP_ID?.trim() || '';
  const metaClientSecret = process.env.META_APP_SECRET?.trim() || '';
  const appToken = metaClientId && metaClientSecret ? `${metaClientId}|${metaClientSecret}` : '';
  const secrets = [accessToken, metaClientSecret, process.env.INSTAGRAM_APP_SECRET, appToken || undefined];

  const granted = new Set<string>();
  const declined = new Set<string>();
  const granularScopes: MetaGranularScopeDiagnostic[] = [];
  const rawTargetIdsByScope = new Map<string, string[]>();
  const routes: MetaRouteDiagnostic[] = [];

  let tokenType = 'UNKNOWN';
  let appId: string | undefined;
  let isValid: boolean | undefined;
  let expiresAt: string | undefined;
  let hasExpiredError = false;
  let hasDevOrReviewError = false;
  let hasRateLimitError = false;
  let lastErrorText: string | undefined;

  if (options?.authFlow === 'instagram_login') {
    routes.push({ route: '/me/permissions', count: 0, status: 'skipped' });
    routes.push({ route: '/debug_token', count: 0, status: 'skipped' });
    return {
      tokenType: 'INSTAGRAM_USER',
      isValid: true,
      permissionsGranted: ['instagram_business_basic', 'instagram_business_content_publish'],
      permissionsDeclined: [],
      granularScopes,
      rawTargetIdsByScope,
      routes,
      hasExpiredError,
      hasDevOrReviewError,
    };
  }

  // 1. /me/permissions
  try {
    const permRes = await fetch(
      `${bases.graphFb}/me/permissions?access_token=${encodeURIComponent(accessToken)}`,
    );
    const permParsed = await parseJsonSafe(permRes);
    if (permRes.ok && permParsed.json && Array.isArray(permParsed.json.data)) {
      const list = permParsed.json.data as Array<{ permission?: string; status?: string }>;
      for (const item of list) {
        const perm = String(item.permission || '').trim();
        if (!perm) continue;
        if (item.status === 'granted') granted.add(perm);
        else if (item.status === 'declined' || item.status === 'expired') declined.add(perm);
      }
      routes.push({
        route: '/me/permissions',
        count: list.length,
        status: list.length > 0 ? 'ok' : 'empty',
      });
    } else {
      const err = extractApiError(permRes.status, permParsed, secrets);
      const flags = classifyMetaGraphError(err.code, err.message);
      if (flags.isExpired) hasExpiredError = true;
      if (flags.isDevOrReview) hasDevOrReviewError = true;
      if (flags.isRateLimit) hasRateLimitError = true;
      lastErrorText = `${err.code}: ${err.message}`;
      routes.push({
        route: '/me/permissions',
        count: 0,
        status: 'error',
        error: lastErrorText,
      });
    }
  } catch (err) {
    routes.push({
      route: '/me/permissions',
      count: 0,
      status: 'error',
      error: sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 240),
    });
  }

  // 2. /debug_token (returns granular_scopes & target_ids when available)
  if (appToken) {
    try {
      const dbgQs = new URLSearchParams({
        input_token: accessToken,
        access_token: appToken,
      });
      const dbgRes = await fetch(`${bases.graphFb}/debug_token?${dbgQs.toString()}`);
      const dbgParsed = await parseJsonSafe(dbgRes);
      const data = dbgParsed.json?.data as
        | {
            app_id?: string;
            type?: string;
            is_valid?: boolean;
            expires_at?: number;
            scopes?: string[];
            granular_scopes?: Array<{ scope?: string; target_ids?: Array<string | number> }>;
            error?: { code?: number; message?: string };
          }
        | undefined;

      if (dbgRes.ok && data) {
        tokenType = data.type ? String(data.type).toUpperCase() : 'UNKNOWN';
        appId = data.app_id ? String(data.app_id) : undefined;
        isValid = typeof data.is_valid === 'boolean' ? data.is_valid : undefined;
        if (data.is_valid === false || data.error?.code === 190) {
          hasExpiredError = true;
        }
        if (typeof data.expires_at === 'number' && data.expires_at > 0) {
          expiresAt = new Date(data.expires_at * 1000).toISOString();
        }
        if (Array.isArray(data.scopes)) {
          for (const s of data.scopes) {
            if (typeof s === 'string' && s.trim()) granted.add(s.trim());
          }
        }
        if (Array.isArray(data.granular_scopes)) {
          for (const gs of data.granular_scopes) {
            const scopeName = String(gs.scope || '').trim();
            if (!scopeName) continue;
            granted.add(scopeName);
            const rawIds = Array.isArray(gs.target_ids)
              ? gs.target_ids.map((id) => String(id).trim()).filter(Boolean)
              : [];
            if (rawIds.length > 0) {
              const existingIds = rawTargetIdsByScope.get(scopeName) || [];
              rawTargetIdsByScope.set(scopeName, Array.from(new Set([...existingIds, ...rawIds])));
            }
            granularScopes.push({
              scope: scopeName,
              targetIdsMasked: rawIds.map(maskMetaTargetId),
              targetCount: rawIds.length,
            });
          }
        }
        routes.push({
          route: '/debug_token',
          count: granularScopes.reduce((acc, g) => acc + g.targetCount, 0),
          status: data.error?.message ? 'error' : isValid === false ? 'error' : 'ok',
          ...(data.error?.message ? { error: sanitizeSecretText(data.error.message, secrets) } : {}),
        });
      } else {
        const err = extractApiError(dbgRes.status, dbgParsed, secrets);
        const flags = classifyMetaGraphError(err.code, err.message);
        if (flags.isExpired) hasExpiredError = true;
        if (flags.isRateLimit) hasRateLimitError = true;
        if (flags.isDevOrReview) hasDevOrReviewError = true;
        lastErrorText = `${err.code}: ${err.message}`;
        routes.push({
          route: '/debug_token',
          count: 0,
          status: 'error',
          error: `${err.code}: ${err.message}`,
        });
      }
    } catch (err) {
      routes.push({
        route: '/debug_token',
        count: 0,
        status: 'error',
        error: sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 240),
      });
    }
  } else {
    routes.push({
      route: '/debug_token',
      count: 0,
      status: 'skipped',
      error: 'META_APP_ID / META_APP_SECRET ausentes para /debug_token.',
    });
  }

  return {
    tokenType,
    appId,
    isValid,
    expiresAt,
    permissionsGranted: Array.from(granted),
    permissionsDeclined: Array.from(declined),
    granularScopes,
    rawTargetIdsByScope,
    routes,
    hasExpiredError,
    hasDevOrReviewError,
    hasRateLimitError,
    lastErrorText,
  };
}

// Primary Page fields intentionally omit `tasks` because Meta returns error 100 ("nonexisting field")
// on granular/client targets that lack Business Manager task ACL visibility.
const META_PAGE_FIELDS_PRIMARY =
  'id,name,username,picture{url},instagram_business_account{id,username,name,profile_picture_url},access_token';
const META_PAGE_FIELDS_NO_IG = 'id,name,username,picture{url},access_token';
const META_PAGE_FIELDS_BARE_WITH_TOKEN = 'id,name,access_token';
const META_PAGE_FIELDS_IDENTITY_IG =
  'id,name,username,picture{url},instagram_business_account{id,username,name,profile_picture_url}';
const META_PAGE_FIELDS_IDENTITY_MIN = 'id,name';

export interface MetaDiscoveryResult {
  pages: MetaAuthorizedPage[];
  standaloneIgAccounts: Array<{
    id: string;
    username?: string;
    name?: string;
    avatarUrl?: string;
    source: 'granular_ig_target' | 'instagram_login';
  }>;
  diagnostic: MetaDiscoveryDiagnostic;
  error?: string;
}

export async function discoverMetaPagesAndInstagram(
  accessToken: string,
  options?: {
    provider?: 'facebook' | 'instagram';
    authFlow?: MetaDiscoveryDiagnostic['authFlow'];
    usedConfigId?: string;
    longLivedExchanged?: boolean;
    knownPageIds?: string[];
    knownIgIds?: string[];
  },
): Promise<MetaDiscoveryResult> {
  const bases = getApiBaseOverrides();
  const secrets = [
    accessToken,
    process.env.META_APP_SECRET,
    process.env.INSTAGRAM_APP_SECRET,
    process.env.META_APP_ID && process.env.META_APP_SECRET
      ? `${process.env.META_APP_ID}|${process.env.META_APP_SECRET}`
      : undefined,
  ];
  const checkedAt = new Date().toISOString();
  const authFlow = options?.authFlow || 'unknown';
  const targetProvider = options?.provider || 'facebook';

  const tokenInfo = await inspectMetaTokenAndPermissions(accessToken, { authFlow });
  const routes: MetaRouteDiagnostic[] = [...tokenInfo.routes];
  let hasExpiredError = tokenInfo.hasExpiredError;
  let hasDevOrReviewError = tokenInfo.hasDevOrReviewError;

  const pageMap = new Map<string, MetaAuthorizedPage>();
  const targetDiagMap = new Map<string, MetaTargetDiagnostic>();
  const recordTargetDiag = (
    rawId: string,
    scopeOrRoute: string,
    patch: Partial<MetaTargetDiagnostic>,
  ) => {
    const masked = maskMetaTargetId(rawId);
    const key = `${masked}::${scopeOrRoute}`;
    const prev = targetDiagMap.get(key);
    const merged: MetaTargetDiagnostic = {
      targetIdMasked: masked,
      scopeOrRoute,
      pageName: patch.pageName ?? prev?.pageName,
      status: patch.status ?? prev?.status ?? 'error',
      becameCard: Boolean(patch.becameCard ?? prev?.becameCard ?? false),
      hasPageToken: Boolean(patch.hasPageToken ?? prev?.hasPageToken ?? false),
      error: patch.error !== undefined ? patch.error : prev?.error,
    };
    targetDiagMap.set(key, merged);
  };
  const standaloneIgMap = new Map<
    string,
    {
      id: string;
      username?: string;
      name?: string;
      avatarUrl?: string;
      source: 'granular_ig_target' | 'instagram_login';
    }
  >();

  const SOURCE_PRIORITY: Record<NonNullable<MetaAuthorizedPageInfo['source']>, number> = {
    granular_target: 6,
    owned_page: 5,
    me_accounts: 4,
    page_token: 3,
    manual_lookup: 2,
    client_page: 1,
  };

  const upsertPage = (
    p: RawMetaPageNode,
    source: NonNullable<MetaAuthorizedPageInfo['source']>,
  ) => {
    if (!p.id) return;
    const pageId = String(p.id).trim();
    if (!pageId) return;
    const existing = pageMap.get(pageId);
    const rawIg = p.instagram_business_account?.id
      ? p.instagram_business_account
      : p.connected_instagram_account?.id
        ? p.connected_instagram_account
        : undefined;

    const mergedTasks = Array.from(
      new Set([
        ...(existing?.tasks || []),
        ...(Array.isArray(p.tasks) ? p.tasks.map((t) => String(t).trim()).filter(Boolean) : []),
      ]),
    );
    const returnedDedicated = Boolean(p.access_token && p.access_token !== accessToken);
    const hasDedicated = Boolean(existing?.hasDedicatedPageToken || returnedDedicated);
    const pageToken = returnedDedicated
      ? String(p.access_token)
      : existing?.hasDedicatedPageToken
        ? existing.pageAccessToken
        : '';
    const nextIg = rawIg?.id
      ? {
          id: String(rawIg.id),
          username: rawIg.username
            ? String(rawIg.username).replace(/^@/, '')
            : existing?.instagramBusiness?.username,
          name: rawIg.name
            ? String(rawIg.name).trim().slice(0, 120)
            : existing?.instagramBusiness?.name,
          avatarUrl: rawIg.profile_picture_url
            ? String(rawIg.profile_picture_url)
            : existing?.instagramBusiness?.avatarUrl,
        }
      : existing?.instagramBusiness;

    const bestSource =
      existing?.source && SOURCE_PRIORITY[existing.source] > SOURCE_PRIORITY[source]
        ? existing.source
        : source;

    pageMap.set(pageId, {
      pageId,
      pageName: (p.name || existing?.pageName || 'Página do Facebook').trim().slice(0, 120),
      username: p.username
        ? String(p.username).replace(/^@/, '')
        : existing?.username,
      avatarUrl: p.picture?.data?.url
        ? String(p.picture.data.url)
        : existing?.avatarUrl,
      source: bestSource,
      tasks: mergedTasks.length > 0 ? mergedTasks : undefined,
      canCreateContent:
        mergedTasks.length > 0
          ? mergedTasks.includes('CREATE_CONTENT') || mergedTasks.includes('MANAGE')
          : existing?.canCreateContent,
      pageAccessToken: pageToken,
      hasDedicatedPageToken: hasDedicated,
      pendingToken: !hasDedicated,
      instagramBusiness: nextIg,
    });
  };

  if (authFlow === 'instagram_login') {
    // Direct Instagram Login flow via graph.instagram.com/me
    routes.push(
      { route: '/me/accounts', count: 0, status: 'skipped' },
      { route: '/me/businesses', count: 0, status: 'skipped' },
      { route: 'owned_pages', count: 0, status: 'skipped' },
      { route: 'client_pages', count: 0, status: 'skipped' },
      { route: 'granular_scopes/{id}', count: 0, status: 'skipped' },
    );
    try {
      const igMeQs = new URLSearchParams({
        fields: 'user_id,id,username,name,account_type,profile_picture_url',
        access_token: accessToken,
      });
      const igMeRes = await fetch(`${bases.graphIg}/me?${igMeQs.toString()}`);
      const igMeParsed = await parseJsonSafe(igMeRes);
      if (igMeRes.ok && igMeParsed.json && (igMeParsed.json.user_id || igMeParsed.json.id)) {
        const ig = igMeParsed.json as {
          user_id?: string | number;
          id?: string | number;
          username?: string;
          name?: string;
          profile_picture_url?: string;
        };
        const igId = String(ig.user_id || ig.id);
        standaloneIgMap.set(igId, {
          id: igId,
          username: ig.username ? String(ig.username).replace(/^@/, '') : undefined,
          name: ig.name ? String(ig.name).trim().slice(0, 120) : undefined,
          avatarUrl: ig.profile_picture_url ? String(ig.profile_picture_url) : undefined,
          source: 'instagram_login',
        });
        routes.push({ route: 'graph.instagram.com/me', count: 1, status: 'ok' });
      } else {
        const err = extractApiError(igMeRes.status, igMeParsed, secrets);
        const flags = classifyMetaGraphError(err.code, err.message);
        if (flags.isExpired) hasExpiredError = true;
        if (flags.isDevOrReview) hasDevOrReviewError = true;
        routes.push({
          route: 'graph.instagram.com/me',
          count: 0,
          status: 'error',
          error: `${err.code}: ${err.message}`,
        });
      }
    } catch (err) {
      routes.push({
        route: 'graph.instagram.com/me',
        count: 0,
        status: 'error',
        error: sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 240),
      });
    }
  } else {
    const enrichSinglePageById = async (
      pageId: string,
      source: NonNullable<MetaAuthorizedPageInfo['source']>,
    ): Promise<{ ok: boolean; page?: MetaAuthorizedPage; error?: string }> => {
      const candidates = [
        META_PAGE_FIELDS_PRIMARY,
        META_PAGE_FIELDS_NO_IG,
        META_PAGE_FIELDS_BARE_WITH_TOKEN,
        META_PAGE_FIELDS_IDENTITY_IG,
        META_PAGE_FIELDS_IDENTITY_MIN,
      ];
      let lastErr: string | undefined;
      for (const fields of candidates) {
        const nodeQs = new URLSearchParams({
          fields,
          access_token: accessToken,
        });
        const nodeRes = await fetch(`${bases.graphFb}/${encodeURIComponent(pageId)}?${nodeQs.toString()}`);
        const nodeParsed = await parseJsonSafe(nodeRes);
        if (nodeRes.ok && nodeParsed.json?.id) {
          upsertPage(nodeParsed.json as RawMetaPageNode, source);
          const stored = pageMap.get(String(nodeParsed.json.id).trim());
          // If we matched an identity-only node (no access_token), keep trying? No, token candidates already ran first!
          return { ok: true, page: stored };
        }
        const err = extractApiError(nodeRes.status, nodeParsed, secrets);
        const flags = classifyMetaGraphError(err.code, err.message);
        if (flags.isExpired) hasExpiredError = true;
        if (flags.isDevOrReview) hasDevOrReviewError = true;
        lastErr = `${err.code}: ${err.message}`;
        // NEVER return early on nonexisting field — try fallback field sets so a missing field/ACL never drops a valid Page target!
        if (err.code === '190') {
          break;
        }
      }
      return { ok: false, error: lastErr };
    };

    const fetchPaginatedEdgePages = async (
      initialPath: string,
      source: NonNullable<MetaAuthorizedPageInfo['source']>,
      maxPages = 5,
    ): Promise<{ count: number; error?: string }> => {
      let count = 0;
      let routeError: string | undefined;
      const tryFieldSet = async (fields: string): Promise<{ count: number; error?: string }> => {
        let localCount = 0;
        let localErr: string | undefined;
        const qs = new URLSearchParams({
          fields,
          limit: '100',
          access_token: accessToken,
        });
        let nextUrl: string | undefined = `${bases.graphFb}${initialPath}?${qs.toString()}`;
        let loops = 0;
        while (nextUrl && loops < maxPages) {
          loops += 1;
          const res = await fetch(nextUrl);
          const parsed = await parseJsonSafe(res);
          if (!res.ok || !parsed.json) {
            const err = extractApiError(res.status, parsed, secrets);
            const flags = classifyMetaGraphError(err.code, err.message);
            if (flags.isExpired) hasExpiredError = true;
            if (flags.isDevOrReview) hasDevOrReviewError = true;
            localErr = `${err.code}: ${err.message}`;
            break;
          }
          const rawList = Array.isArray(parsed.json.data) ? (parsed.json.data as RawMetaPageNode[]) : [];
          for (const p of rawList) {
            if (p.id) localCount += 1;
            upsertPage(p, source);
          }
          const paging = parsed.json.paging as { next?: string } | undefined;
          nextUrl =
            typeof paging?.next === 'string' &&
            (paging.next.startsWith('https://') || paging.next.startsWith(bases.graphFb))
              ? paging.next
              : undefined;
        }
        return { count: localCount, error: localErr };
      };

      const firstAttempt = await tryFieldSet(META_PAGE_FIELDS_PRIMARY);
      count = firstAttempt.count;
      routeError = firstAttempt.error;

      if (count === 0) {
        const noIgAttempt = await tryFieldSet(META_PAGE_FIELDS_NO_IG);
        if (noIgAttempt.count > 0) {
          count = noIgAttempt.count;
          routeError = undefined;
          for (const p of Array.from(pageMap.values())) {
            if (!p.instagramBusiness) {
              await enrichSinglePageById(p.pageId, source);
            }
          }
        } else {
          const bareAttempt = await tryFieldSet(META_PAGE_FIELDS_BARE_WITH_TOKEN);
          if (bareAttempt.count > 0) {
            count = bareAttempt.count;
            routeError = undefined;
            for (const p of Array.from(pageMap.values())) {
              await enrichSinglePageById(p.pageId, source);
            }
          } else {
            const idAttempt = await tryFieldSet(META_PAGE_FIELDS_IDENTITY_IG);
            if (idAttempt.count > 0) {
              count = idAttempt.count;
              routeError = undefined;
            } else if (!routeError && noIgAttempt.error) {
              routeError = noIgAttempt.error;
            }
          }
        }
      }

      return { count, error: routeError };
    };

    // PRIMARY ROUTE: granular_scopes target_ids from pages_show_list / pages_manage_posts / pages_read_engagement
    const igScopeKeys = new Set([
      'instagram_basic',
      'instagram_content_publish',
      'instagram_manage_insights',
      'instagram_manage_comments',
      'instagram_business_basic',
      'instagram_business_content_publish',
    ]);
    const businessScopeKeys = new Set(['business_management', 'ads_management', 'ads_read']);
    const priorityPageScopes = new Set(['pages_show_list', 'pages_manage_posts', 'pages_read_engagement']);

    const pageTargetScopeMap = new Map<string, string>();
    const allIgTargetIds = new Set<string>();
    const allBusinessTargetIds = new Set<string>();

    for (const [scopeKey, ids] of tokenInfo.rawTargetIdsByScope.entries()) {
      for (const rawId of ids) {
        if (!rawId) continue;
        if (igScopeKeys.has(scopeKey)) {
          allIgTargetIds.add(rawId);
        } else if (businessScopeKeys.has(scopeKey)) {
          allBusinessTargetIds.add(rawId);
        } else if (priorityPageScopes.has(scopeKey) || !pageTargetScopeMap.has(rawId)) {
          pageTargetScopeMap.set(rawId, scopeKey);
        }
      }
    }

    const pageTargetEntries = Array.from(pageTargetScopeMap.entries()).slice(0, 35);
    let granularFound = 0;
    let granularError: string | undefined;
    const granularFoundCountInc = () => {
      granularFound += 1;
    };

    for (const [targetId, scopeName] of pageTargetEntries) {
      try {
        const outcome = await enrichSinglePageById(targetId, 'granular_target');
        if (outcome.ok && outcome.page) {
          granularFound += 1;
          recordTargetDiag(targetId, `granular:${scopeName}`, {
            pageName: outcome.page.pageName,
            hasPageToken: Boolean(outcome.page.hasDedicatedPageToken),
            status: outcome.page.hasDedicatedPageToken ? 'already_linked' : 'pending_token',
            becameCard: false,
            error: outcome.page.hasDedicatedPageToken
              ? undefined
              : 'Meta retornou a Página sem access_token dedicado. Reconecte incluindo a empresa desta Página.',
          });
        } else {
          if (outcome.error) granularError = granularError || outcome.error;
          recordTargetDiag(targetId, `granular:${scopeName}`, {
            hasPageToken: false,
            status: 'error',
            becameCard: false,
            error: outcome.error || 'Target não retornado pela Graph API.',
          });
        }
      } catch (err) {
        const msg = sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 240);
        granularError = granularError || msg;
        recordTargetDiag(targetId, `granular:${scopeName}`, {
          hasPageToken: false,
          status: 'error',
          becameCard: false,
          error: msg,
        });
      }
    }

    // Route 1: /me/accounts (with minimal-fields fallback + /{userId}/accounts sanity check)
    try {
      const meAccounts = await fetchPaginatedEdgePages('/me/accounts', 'me_accounts', 5);
      let routeCount = meAccounts.count;
      let routeError = meAccounts.error;

      if (routeCount === 0) {
        try {
          const meIdRes = await fetch(`${bases.graphFb}/me?fields=id&access_token=${encodeURIComponent(accessToken)}`);
          const meIdParsed = await parseJsonSafe(meIdRes);
          const fbUserId = meIdRes.ok && meIdParsed.json?.id ? String(meIdParsed.json.id) : '';
          if (fbUserId && fbUserId !== 'me') {
            const byUserId = await fetchPaginatedEdgePages(`/${encodeURIComponent(fbUserId)}/accounts`, 'me_accounts', 3);
            if (byUserId.count > 0) {
              routeCount = byUserId.count;
              routeError = undefined;
            }
          }
        } catch {
          // ignore secondary /{userId}/accounts lookup error
        }
      }

      routes.push({
        route: '/me/accounts',
        count: routeCount,
        status: routeError && routeCount === 0 ? 'error' : routeCount > 0 ? 'ok' : 'empty',
        ...(routeError ? { error: routeError } : {}),
      });
    } catch (err) {
      routes.push({
        route: '/me/accounts',
        count: 0,
        status: 'error',
        error: sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 240),
      });
    }

    // Route 2: /me/businesses (paginated) -> owned_pages, client_pages, pending_client_pages
    let ownedPagesCount = 0;
    let clientPagesCount = 0;
    let pendingClientPagesCount = 0;
    let ownedPagesError: string | undefined;
    let clientPagesError: string | undefined;
    let bizCount = 0;
    const inspectedBizIds = new Set<string>();

    const inspectBusinessPages = async (bizIdRaw: string) => {
      const cleanBizId = String(bizIdRaw || '').trim();
      if (!cleanBizId || inspectedBizIds.has(cleanBizId)) return;
      inspectedBizIds.add(cleanBizId);
      const bizId = encodeURIComponent(cleanBizId);

      const ownedRes = await fetchPaginatedEdgePages(`/${bizId}/owned_pages`, 'owned_page', 3);
      ownedPagesCount += ownedRes.count;
      if (ownedRes.error) ownedPagesError = ownedPagesError || ownedRes.error;

      const clientRes = await fetchPaginatedEdgePages(`/${bizId}/client_pages`, 'client_page', 3);
      clientPagesCount += clientRes.count;
      if (clientRes.error) clientPagesError = clientPagesError || clientRes.error;

      // Non-fatal check for pending_client_pages (business partners awaiting full sync)
      try {
        const pendingRes = await fetchPaginatedEdgePages(`/${bizId}/pending_client_pages`, 'client_page', 2);
        pendingClientPagesCount += pendingRes.count;
        clientPagesCount += pendingRes.count;
      } catch {
        // ignore unsupported pending_client_pages edge
      }
    };

    try {
      const bizQs = new URLSearchParams({
        fields: 'id,name',
        limit: '50',
        access_token: accessToken,
      });
      let nextBizUrl: string | undefined = `${bases.graphFb}/me/businesses?${bizQs.toString()}`;
      const businesses: Array<{ id?: string; name?: string }> = [];
      let bizErr: string | undefined;
      let bizLoops = 0;

      while (nextBizUrl && bizLoops < 4) {
        bizLoops += 1;
        const bizRes = await fetch(nextBizUrl);
        const bizParsed = await parseJsonSafe(bizRes);
        if (!bizRes.ok || !bizParsed.json) {
          const err = extractApiError(bizRes.status, bizParsed, secrets);
          const flags = classifyMetaGraphError(err.code, err.message);
          if (flags.isExpired) hasExpiredError = true;
          if (flags.isDevOrReview) hasDevOrReviewError = true;
          bizErr = `${err.code}: ${err.message}`;
          break;
        }
        const batch = Array.isArray(bizParsed.json.data)
          ? (bizParsed.json.data as Array<{ id?: string; name?: string }>)
          : [];
        businesses.push(...batch);
        const paging = bizParsed.json.paging as { next?: string } | undefined;
        nextBizUrl =
          typeof paging?.next === 'string' &&
          (paging.next.startsWith('https://') || paging.next.startsWith(bases.graphFb))
            ? paging.next
            : undefined;
      }

      if (bizErr && businesses.length === 0) {
        routes.push(
          { route: '/me/businesses', count: 0, status: 'error', error: bizErr },
          { route: 'owned_pages', count: 0, status: 'skipped' },
          { route: 'client_pages', count: 0, status: 'skipped' },
        );
      } else {
        bizCount = businesses.filter((b) => Boolean(b.id)).length;
        routes.push({
          route: '/me/businesses',
          count: bizCount,
          status: bizCount > 0 ? 'ok' : 'empty',
        });

        for (const biz of businesses.slice(0, 25)) {
          if (biz.id) await inspectBusinessPages(biz.id);
        }

        routes.push(
          {
            route: 'owned_pages',
            count: ownedPagesCount,
            status:
              bizCount === 0
                ? 'skipped'
                : ownedPagesError && ownedPagesCount === 0
                  ? 'error'
                  : ownedPagesCount > 0
                    ? 'ok'
                    : 'empty',
            ...(ownedPagesError ? { error: ownedPagesError } : {}),
          },
          {
            route: 'client_pages',
            count: clientPagesCount,
            status:
              bizCount === 0
                ? 'skipped'
                : clientPagesError && clientPagesCount === 0
                  ? 'error'
                  : clientPagesCount > 0
                    ? 'ok'
                    : 'empty',
            ...(clientPagesError
              ? { error: clientPagesError }
              : pendingClientPagesCount > 0
                ? { error: `inclui ${pendingClientPagesCount} pending_client_pages` }
                : {}),
          },
        );
      }
    } catch (err) {
      const msg = sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 240);
      routes.push(
        { route: '/me/businesses', count: 0, status: 'error', error: msg },
        { route: 'owned_pages', count: 0, status: 'skipped' },
        { route: 'client_pages', count: 0, status: 'skipped' },
      );
    }

    // Secondary Route: business_management granular IDs (non-fatal)
    for (const bizTargetId of Array.from(allBusinessTargetIds).slice(0, 15)) {
      await inspectBusinessPages(bizTargetId);
      if (!pageMap.has(bizTargetId)) {
        const probe = await enrichSinglePageById(bizTargetId, 'granular_target');
        if (probe.ok) {
          granularFoundCountInc();
          if (probe.page) {
            recordTargetDiag(bizTargetId, 'granular:business_management', {
              pageName: probe.page.pageName,
              hasPageToken: Boolean(probe.page.hasDedicatedPageToken),
              status: probe.page.hasDedicatedPageToken ? 'already_linked' : 'pending_token',
            });
          }
        }
      }
    }

    const igTargetIds = Array.from(allIgTargetIds).slice(0, 35);

    // Also resolve IG granular target IDs directly when not yet attached to any discovered Page
    const discoveredIgIds = new Set(
      Array.from(pageMap.values())
        .map((p) => p.instagramBusiness?.id)
        .filter((v): v is string => Boolean(v)),
    );
    for (const igTargetId of igTargetIds) {
      if (discoveredIgIds.has(igTargetId)) continue;
      try {
        const igQs = new URLSearchParams({
          fields: 'id,username,name,profile_picture_url',
          access_token: accessToken,
        });
        const igRes = await fetch(`${bases.graphFb}/${encodeURIComponent(igTargetId)}?${igQs.toString()}`);
        const igParsed = await parseJsonSafe(igRes);
        if (igRes.ok && igParsed.json?.id && (igParsed.json.username || igParsed.json.profile_picture_url)) {
          const igNode = igParsed.json as RawMetaIgNode;
          const igId = String(igNode.id);
          granularFound += 1;
          standaloneIgMap.set(igId, {
            id: igId,
            username: igNode.username ? String(igNode.username).replace(/^@/, '') : undefined,
            name: igNode.name ? String(igNode.name).trim().slice(0, 120) : undefined,
            avatarUrl: igNode.profile_picture_url ? String(igNode.profile_picture_url) : undefined,
            source: 'granular_ig_target',
          });
          recordTargetDiag(igTargetId, 'granular:instagram', {
            pageName: igNode.username ? `@${igNode.username}` : igNode.name,
            hasPageToken: false,
            status: 'already_linked',
          });
        }
      } catch {
        // ignore optional IG target error if Page lookup already captured error
      }
    }

    // Re-sync targetDiagnostics with latest page tokens discovered via /me/accounts or /me/businesses
    for (const [targetId, scopeName] of pageTargetEntries) {
      const latest = pageMap.get(targetId);
      if (latest) {
        recordTargetDiag(targetId, `granular:${scopeName}`, {
          pageName: latest.pageName,
          hasPageToken: Boolean(latest.hasDedicatedPageToken),
          status: latest.hasDedicatedPageToken ? 'already_linked' : 'pending_token',
          error: latest.hasDedicatedPageToken
            ? undefined
            : 'Meta retornou a Página sem access_token dedicado. Reconecte incluindo a empresa desta Página.',
        });
      }
    }

    routes.push({
      route: 'granular_scopes/{id}',
      count: granularFound,
      status:
        pageTargetEntries.length === 0 && igTargetIds.length === 0 && allBusinessTargetIds.size === 0
          ? 'empty'
          : granularFound > 0
            ? 'ok'
            : granularError
              ? 'error'
              : 'empty',
      ...(granularError ? { error: granularError } : {}),
    });

    // Route 3b: Known Page IDs already stored on this user's Meta accounts (non-fatal!)
    const knownPageCandidates = Array.from(
      new Set((options?.knownPageIds || []).map((id) => String(id).trim()).filter(Boolean)),
    );
    if (knownPageCandidates.length > 0) {
      let knownFound = 0;
      let knownError: string | undefined;
      for (const knownPageId of knownPageCandidates.slice(0, 25)) {
        const existingPage = pageMap.get(knownPageId);
        if (existingPage && existingPage.hasDedicatedPageToken) {
          knownFound += 1;
          recordTargetDiag(knownPageId, 'known_accounts', {
            pageName: existingPage.pageName,
            hasPageToken: true,
            status: 'already_linked',
          });
          continue;
        }
        try {
          const outcome = await enrichSinglePageById(knownPageId, 'granular_target');
          if (outcome.ok && outcome.page) {
            knownFound += 1;
            recordTargetDiag(knownPageId, 'known_accounts', {
              pageName: outcome.page.pageName,
              hasPageToken: Boolean(outcome.page.hasDedicatedPageToken),
              status: outcome.page.hasDedicatedPageToken ? 'already_linked' : 'pending_token',
              error: outcome.page.hasDedicatedPageToken
                ? undefined
                : 'Página conhecida sem token dedicado nesta autorização.',
            });
          } else if (outcome.error) {
            knownError = knownError || outcome.error;
            recordTargetDiag(knownPageId, 'known_accounts', {
              hasPageToken: false,
              status: 'error',
              error: outcome.error,
            });
          }
        } catch (err) {
          const msg = sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 240);
          knownError = knownError || msg;
          recordTargetDiag(knownPageId, 'known_accounts', {
            hasPageToken: false,
            status: 'error',
            error: msg,
          });
        }
      }
      routes.push({
        route: 'known_accounts/{pageId}',
        count: knownFound,
        status: knownFound > 0 ? 'ok' : knownError ? 'error' : 'empty',
        ...(knownError && knownFound === 0 ? { error: knownError } : {}),
      });
    }

    // Also include any pages discovered ONLY via /me/accounts or business edges
    for (const p of pageMap.values()) {
      const masked = maskMetaTargetId(p.pageId);
      const alreadyTracked = Array.from(targetDiagMap.values()).some((td) => td.targetIdMasked === masked);
      if (!alreadyTracked) {
        recordTargetDiag(p.pageId, p.source || 'edge', {
          pageName: p.pageName,
          hasPageToken: Boolean(p.hasDedicatedPageToken),
          status: p.hasDedicatedPageToken ? 'already_linked' : 'pending_token',
          error: p.hasDedicatedPageToken ? undefined : 'Sem token dedicado de Página.',
        });
      }
    }

    // Route 4 fallback if tokenType === 'PAGE' directly
    if (pageMap.size === 0 && tokenInfo.tokenType === 'PAGE') {
      try {
        const pageMeQs = new URLSearchParams({
          fields: 'id,name,username,picture{url},tasks,instagram_business_account{id,username,name,profile_picture_url},connected_instagram_account{id,username,name,profile_picture_url}',
          access_token: accessToken,
        });
        const pageMeRes = await fetch(`${bases.graphFb}/me?${pageMeQs.toString()}`);
        const pageMeParsed = await parseJsonSafe(pageMeRes);
        if (pageMeRes.ok && pageMeParsed.json?.id) {
          upsertPage(
            { ...(pageMeParsed.json as RawMetaPageNode), access_token: accessToken },
            'page_token',
          );
        }
      } catch {
        // ignore fallback
      }
    }

    // Route 5: Enrich each discovered Page's instagram_business_account directly via /{ig-id}
    for (const page of pageMap.values()) {
      const ig = page.instagramBusiness;
      if (!ig?.id) continue;
      if (ig.username && ig.name && ig.avatarUrl) continue;
      try {
        const igDetailQs = new URLSearchParams({
          fields: 'id,username,name,profile_picture_url',
          access_token: page.pageAccessToken || accessToken,
        });
        const igDetailRes = await fetch(`${bases.graphFb}/${encodeURIComponent(ig.id)}?${igDetailQs.toString()}`);
        const igDetailParsed = await parseJsonSafe(igDetailRes);
        if (igDetailRes.ok && igDetailParsed.json?.id) {
          const det = igDetailParsed.json as RawMetaIgNode;
          page.instagramBusiness = {
            id: String(det.id),
            username: det.username ? String(det.username).replace(/^@/, '') : ig.username,
            name: det.name ? String(det.name).trim().slice(0, 120) : ig.name,
            avatarUrl: det.profile_picture_url ? String(det.profile_picture_url) : ig.avatarUrl,
          };
        }
      } catch {
        // ignore enrichment transient error
      }
    }

    // Optional fallback: if provider is instagram and still no IG Business node was returned from FB Pages, try graph.instagram.com/me
    const hasIgFromPages = Array.from(pageMap.values()).some((p) => Boolean(p.instagramBusiness?.id));
    if (targetProvider === 'instagram' && !hasIgFromPages && standaloneIgMap.size === 0) {
      try {
        const igMeQs = new URLSearchParams({
          fields: 'user_id,id,username,name,profile_picture_url',
          access_token: accessToken,
        });
        const igMeRes = await fetch(`${bases.graphIg}/me?${igMeQs.toString()}`);
        const igMeParsed = await parseJsonSafe(igMeRes);
        if (igMeRes.ok && igMeParsed.json && (igMeParsed.json.user_id || igMeParsed.json.id)) {
          const ig = igMeParsed.json as {
            user_id?: string | number;
            id?: string | number;
            username?: string;
            name?: string;
            profile_picture_url?: string;
          };
          const igId = String(ig.user_id || ig.id);
          standaloneIgMap.set(igId, {
            id: igId,
            username: ig.username ? String(ig.username).replace(/^@/, '') : undefined,
            name: ig.name ? String(ig.name).trim().slice(0, 120) : undefined,
            avatarUrl: ig.profile_picture_url ? String(ig.profile_picture_url) : undefined,
            source: 'instagram_login',
          });
          routes.push({ route: 'graph.instagram.com/me', count: 1, status: 'ok' });
        } else {
          routes.push({ route: 'graph.instagram.com/me', count: 0, status: 'empty' });
        }
      } catch {
        routes.push({ route: 'graph.instagram.com/me', count: 0, status: 'empty' });
      }
    }
  }

  // Sort Pages: owned / me_accounts / granular_target BEFORE client_page
  const pages = Array.from(pageMap.values()).sort((a, b) => {
    const pa = a.source ? SOURCE_PRIORITY[a.source] : 0;
    const pb = b.source ? SOURCE_PRIORITY[b.source] : 0;
    if (pb !== pa) return pb - pa;
    return a.pageName.localeCompare(b.pageName, 'pt-BR');
  });
  const standaloneIgAccounts = Array.from(standaloneIgMap.values());
  const pagesWithInstagram = pages.filter((p) => Boolean(p.instagramBusiness?.id)).length;

  // Build exact diagnosis code & human-actionable message
  const hasPerm = (p: string) => tokenInfo.permissionsGranted.includes(p);
  const declinedPerm = (p: string) => tokenInfo.permissionsDeclined.includes(p);
  const permissionsChecked = tokenInfo.permissionsGranted.length > 0 || tokenInfo.permissionsDeclined.length > 0;

  let diagnosisCode: MetaDiscoveryErrorCode = 'OK';
  let diagnosisSummary = '';
  let recommendedAction: MetaDiscoveryDiagnostic['recommendedAction'] = 'none';

  const hasRateLimitError =
    Boolean(tokenInfo.hasRateLimitError) ||
    routes.some(
      (r) =>
        r.status === 'error' &&
        /\b(4|17|32|613)\b|request limit reached|rate limit|too many calls/i.test(r.error || ''),
    );
  const tokenRoutesErrored =
    tokenInfo.tokenType === 'UNKNOWN' &&
    tokenInfo.permissionsGranted.length === 0 &&
    routes.some(
      (r) => (r.route === '/me/permissions' || r.route === '/debug_token') && r.status === 'error',
    );

  if (tokenInfo.isValid === false || hasExpiredError) {
    diagnosisCode = 'TOKEN_EXPIRED';
    recommendedAction = 'reconnect_oauth';
    diagnosisSummary =
      'Token da Meta expirado ou revogado (código 190). Clique em "Reconectar OAuth" para renovar.';
  } else if (hasRateLimitError) {
    diagnosisCode = 'RATE_LIMITED';
    recommendedAction = 'refresh_account';
    diagnosisSummary =
      'Limite temporário de requisições da Meta atingido (erro #4/#17/#32). Aguarde alguns minutos antes de clicar em "Re-testar descoberta".';
  } else if (hasDevOrReviewError && pages.length === 0 && standaloneIgAccounts.length === 0) {
    diagnosisCode = 'DEV_MODE_OR_APP_REVIEW';
    recommendedAction = 'reconnect_grant_permission';
    diagnosisSummary =
      'A Meta recusou a consulta por modo de desenvolvimento ou permissão ainda não aprovada em App Review (erro 10/200). Verifique se o usuário é testador no app Meta e concedeu as permissões.';
  } else if (targetProvider === 'facebook') {
    if (pages.length === 0) {
      if (declinedPerm('pages_show_list') || declinedPerm('pages_manage_posts')) {
        diagnosisCode = 'MISSING_PAGES_MANAGE_POSTS';
        recommendedAction = 'reconnect_grant_permission';
        diagnosisSummary =
          'Permissão de Página (pages_show_list / pages_manage_posts) foi recusada na Meta. Clique em "Reconectar concedendo permissão".';
      } else {
        diagnosisCode = 'NONE_AUTHORIZED';
        recommendedAction = 'reconnect_choose_page';
        diagnosisSummary =
          'Nenhuma Página do Facebook foi retornada em /me/accounts, Business ou granular_scopes (0 target_ids). Clique em "Reconectar escolhendo Página" e marque sua Página na tela da Meta.';
      }
    } else {
      const firstCanCreate = pages.some((p) => p.canCreateContent !== false);
      const missingPublishScope = permissionsChecked && !hasPerm('pages_manage_posts');
      if (!firstCanCreate || missingPublishScope) {
        diagnosisCode = 'MISSING_PAGES_MANAGE_POSTS';
        recommendedAction = 'reconnect_grant_permission';
        diagnosisSummary =
          'Página encontrada, mas sem permissão pages_manage_posts (ou tarefa CREATE_CONTENT/MANAGE). Clique em "Reconectar concedendo permissão".';
      } else if (tokenRoutesErrored) {
        diagnosisCode = 'TOKEN_UNVERIFIED';
        recommendedAction = 'refresh_account';
        diagnosisSummary =
          'Não foi possível validar o tipo e as permissões do token na Meta (/me/permissions ou /debug_token retornou erro). Evite confiar como OK até re-testar em alguns minutos.';
      } else {
        diagnosisCode = 'OK';
        recommendedAction = pages.length > 1 ? 'choose_pages' : 'none';
        diagnosisSummary =
          pages.length === 1
            ? `Página "${pages[0].pageName}" autorizada e pronta para publicar.`
            : `${pages.length} Páginas autorizadas encontradas — confirme qual Página usar.`;
      }
    }
  } else {
    // targetProvider === 'instagram'
    if (pagesWithInstagram > 0 || standaloneIgAccounts.length > 0) {
      const hasIgPublish =
        !permissionsChecked ||
        hasPerm('instagram_content_publish') ||
        hasPerm('instagram_business_content_publish');
      if (!hasIgPublish) {
        diagnosisCode = 'MISSING_IG_PUBLISH_PERMISSION';
        recommendedAction = 'reconnect_grant_permission';
        diagnosisSummary =
          'Conta Instagram Profissional encontrada, mas sem permissão instagram_content_publish. Clique em "Reconectar concedendo permissão".';
      } else if (tokenRoutesErrored) {
        diagnosisCode = 'TOKEN_UNVERIFIED';
        recommendedAction = 'refresh_account';
        diagnosisSummary =
          'Não foi possível validar o tipo e as permissões do token na Meta (/me/permissions ou /debug_token retornou erro). Re-teste em alguns minutos.';
      } else {
        const igPage = pages.find((p) => Boolean(p.instagramBusiness?.id));
        const igHandle =
          igPage?.instagramBusiness?.username
            ? `@${igPage.instagramBusiness.username}`
            : standaloneIgAccounts[0]?.username
              ? `@${standaloneIgAccounts[0].username}`
              : 'Instagram Profissional';
        diagnosisCode = 'OK';
        recommendedAction = pagesWithInstagram > 1 ? 'choose_pages' : 'none';
        diagnosisSummary = igPage
          ? `${igHandle} conectado via Página ${igPage.pageName}.`
          : `${igHandle} conectado e pronto para publicar.`;
      }
    } else if (pages.length > 0) {
      diagnosisCode = 'PAGE_WITHOUT_INSTAGRAM';
      recommendedAction = pages.length > 1 ? 'choose_pages' : 'refresh_account';
      diagnosisSummary = `Página(s) encontrada(s) (${pages.map((p) => p.pageName).join(', ')}), mas nenhuma possui conta Instagram Profissional conectada no Meta Central de Contas.`;
    } else if (
      declinedPerm('pages_show_list') ||
      declinedPerm('instagram_basic') ||
      declinedPerm('instagram_content_publish')
    ) {
      diagnosisCode = 'MISSING_IG_PUBLISH_PERMISSION';
      recommendedAction = 'reconnect_grant_permission';
      diagnosisSummary =
        'Permissões do Instagram / Páginas foram recusadas na Meta. Clique em "Reconectar concedendo permissão".';
    } else {
      diagnosisCode = 'NONE_AUTHORIZED';
      recommendedAction = 'reconnect_choose_page';
      diagnosisSummary =
        'Nenhuma Página com Instagram Profissional foi retornada em /me/accounts, Business ou granular_scopes. Clique em "Reconectar escolhendo Página" e marque a Página e o @ do Instagram.';
    }
  }

  const routeErrors = routes
    .filter((r) => r.status === 'error' && r.error)
    .map((r) => `${r.route}: ${r.error}`);

  const diagnostic: MetaDiscoveryDiagnostic = {
    checkedAt,
    authFlow,
    ...(options?.usedConfigId ? { usedConfigId: options.usedConfigId } : {}),
    tokenType: tokenInfo.tokenType,
    ...(tokenInfo.isValid !== undefined ? { isValid: tokenInfo.isValid } : {}),
    ...(options?.longLivedExchanged !== undefined
      ? { longLivedExchanged: options.longLivedExchanged }
      : {}),
    ...(tokenInfo.expiresAt ? { expiresAt: tokenInfo.expiresAt } : {}),
    permissionsGranted: tokenInfo.permissionsGranted,
    permissionsDeclined: tokenInfo.permissionsDeclined,
    granularScopes: tokenInfo.granularScopes,
    routes,
    targetDiagnostics: Array.from(targetDiagMap.values()).slice(0, 35),
    totalUniquePages: pages.length,
    pagesWithInstagram,
    diagnosisCode,
    diagnosisSummary,
    recommendedAction,
  };

  return {
    pages,
    standaloneIgAccounts,
    diagnostic,
    error: routeErrors.length > 0 && pages.length === 0 ? routeErrors.join(' | ') : undefined,
  };
}

export async function fetchMetaAuthorizedPages(
  accessToken: string,
  options?: {
    provider?: 'facebook' | 'instagram';
    authFlow?: MetaDiscoveryDiagnostic['authFlow'];
    usedConfigId?: string;
    longLivedExchanged?: boolean;
    knownPageIds?: string[];
    knownIgIds?: string[];
  },
): Promise<{ pages: MetaAuthorizedPage[]; error?: string; diagnostic: MetaDiscoveryDiagnostic }> {
  const result = await discoverMetaPagesAndInstagram(accessToken, options);
  return {
    pages: result.pages,
    error: result.error,
    diagnostic: result.diagnostic,
  };
}

export async function fetchAccountProfile(
  provider: SocialProvider,
  accessToken: string,
  options?: {
    preferredPageId?: string;
    existingPageIds?: string[];
    connectIntent?: 'new' | 'reconnect';
    knownPageIds?: string[];
    knownIgIds?: string[];
    authFlow?: MetaDiscoveryDiagnostic['authFlow'];
    usedConfigId?: string;
    longLivedExchanged?: boolean;
  },
): Promise<FetchedAccountProfile> {
  const bases = getApiBaseOverrides();
  const secrets = [
    accessToken,
    process.env.META_APP_SECRET,
    process.env.THREADS_APP_SECRET,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.LINKEDIN_CLIENT_SECRET,
    process.env.TIKTOK_CLIENT_SECRET,
  ];

  try {
    if (provider === 'linkedin') {
      const res = await fetch(`${bases.linkedin}/v2/userinfo`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const parsed = await parseJsonSafe(res);
      if (!res.ok || !parsed.json) {
        const err = extractApiError(res.status, parsed, secrets);
        return {
          handle: 'Perfil pessoal',
          displayName: 'LinkedIn',
          accountType: 'personal',
          profileFetchError: `Erro ao consultar perfil LinkedIn (${err.code}): ${err.message}`,
        };
      }
      const data = parsed.json as {
        sub?: string;
        name?: string;
        given_name?: string;
        family_name?: string;
        picture?: string;
      };
      const displayName =
        (data.name || [data.given_name, data.family_name].filter(Boolean).join(' ') || 'Perfil LinkedIn')
          .trim()
          .slice(0, 120);
      return {
        handle: 'Perfil pessoal',
        displayName,
        externalId: data.sub ? String(data.sub) : undefined,
        avatarUrl: data.picture ? String(data.picture) : undefined,
        accountType: 'personal',
      };
    }

    if (provider === 'threads') {
      const qs = new URLSearchParams({
        fields: 'id,username,name,threads_profile_picture_url',
        access_token: accessToken,
      });
      const res = await fetch(`${bases.threads}/me?${qs.toString()}`);
      const parsed = await parseJsonSafe(res);
      if (!res.ok || !parsed.json) {
        const err = extractApiError(res.status, parsed, secrets);
        return {
          handle: 'Threads',
          displayName: 'Threads',
          accountType: 'personal',
          profileFetchError: `Erro ao consultar Threads (${err.code}): ${err.message}`,
        };
      }
      const data = parsed.json as {
        id?: string;
        username?: string;
        name?: string;
        threads_profile_picture_url?: string;
      };
      const handle = data.username
        ? `@${String(data.username).replace(/^@/, '')}`
        : data.name
          ? String(data.name)
          : 'Threads';
      const displayName = (data.name || handle).trim().slice(0, 120);
      return {
        handle: handle.slice(0, 100),
        displayName,
        externalId: data.id ? String(data.id) : undefined,
        avatarUrl: data.threads_profile_picture_url ? String(data.threads_profile_picture_url) : undefined,
        accountType: 'personal',
      };
    }

    if (provider === 'instagram') {
      const discovery = await discoverMetaPagesAndInstagram(accessToken, {
        provider: 'instagram',
        authFlow: options?.authFlow,
        usedConfigId: options?.usedConfigId,
        longLivedExchanged: options?.longLivedExchanged,
        knownPageIds: options?.knownPageIds,
        knownIgIds: options?.knownIgIds,
      });
      const pagesWithIg = discovery.pages.filter((p) => Boolean(p.instagramBusiness?.id));
      const existingPageIdSet = new Set(options?.existingPageIds || []);
      const unlinkedIgPages =
        options?.connectIntent === 'new' && existingPageIdSet.size > 0
          ? pagesWithIg.filter((p) => !existingPageIdSet.has(p.pageId))
          : pagesWithIg;

      const preferredMatch = options?.preferredPageId
        ? pagesWithIg.find((p) => p.pageId === options.preferredPageId)
        : undefined;

      // Never auto-select when adding new Page and multiple eligible or only already-linked Pages came back!
      if (
        !preferredMatch &&
        (pagesWithIg.length > 1 ||
          unlinkedIgPages.length > 1 ||
          (options?.connectIntent === 'new' && existingPageIdSet.size > 0 && unlinkedIgPages.length === 0 && pagesWithIg.length > 0))
      ) {
        return {
          handle: 'Selecione o Instagram da Página',
          displayName: `Instagram (${pagesWithIg.length} Páginas encontradas)`,
          externalId: undefined,
          pageId: undefined,
          accountType: 'business',
          metaPermissions: discovery.diagnostic.permissionsGranted,
          metaDiagnostic: discovery.diagnostic,
          requiresPageSelection: true,
          discoveredPages: discovery.pages,
          profileFetchError:
            unlinkedIgPages.length === 0 && pagesWithIg.length > 0
              ? 'A Meta retornou apenas Conta(s) Instagram já vinculada(s) neste painel. Selecione abaixo ou reautorize incluindo a nova Página.'
              : 'Mais de uma Página autorizada possui Instagram. Confirme qual nova conta vincular (suas contas existentes não serão sobrescritas).',
          availablePagesCount: discovery.pages.length,
        };
      }

      const matchedPage =
        preferredMatch ||
        (unlinkedIgPages.length === 1
          ? unlinkedIgPages[0]
          : pagesWithIg.length === 1 && options?.connectIntent !== 'new'
            ? pagesWithIg[0]
            : undefined);
      if (matchedPage?.instagramBusiness) {
        const ig = matchedPage.instagramBusiness;
        const cleanUsername = ig.username ? ig.username.replace(/^@/, '') : undefined;
        const handle = cleanUsername
          ? `@${cleanUsername}`
          : ig.name || matchedPage.pageName || 'Instagram';
        const displayName = (ig.name || cleanUsername || matchedPage.pageName || 'Instagram').trim().slice(0, 120);
        const permissionIssue =
          discovery.diagnostic.diagnosisCode === 'MISSING_IG_PUBLISH_PERMISSION'
            ? discovery.diagnostic.diagnosisSummary
            : undefined;
        return {
          handle: handle.slice(0, 100),
          displayName,
          externalId: ig.id,
          avatarUrl: ig.avatarUrl || matchedPage.avatarUrl,
          accountType: 'business',
          pageId: matchedPage.pageId,
          pageAccessToken: matchedPage.pageAccessToken,
          linkedPageName: matchedPage.pageName,
          igUserId: ig.id,
          igUsername: cleanUsername,
          igDisplayName: displayName,
          igAvatarUrl: ig.avatarUrl || matchedPage.avatarUrl,
          metaTasks: matchedPage.tasks,
          metaPermissions: discovery.diagnostic.permissionsGranted,
          metaDiagnostic: discovery.diagnostic,
          ...(permissionIssue ? { profileFetchError: permissionIssue } : {}),
          availablePagesCount: discovery.pages.length,
        };
      }

      // Direct Instagram Login or granular IG node
      if (discovery.standaloneIgAccounts.length > 0) {
        const ig = discovery.standaloneIgAccounts[0];
        const cleanUsername = ig.username ? ig.username.replace(/^@/, '') : undefined;
        const handle = cleanUsername ? `@${cleanUsername}` : ig.name || 'Instagram';
        const displayName = (ig.name || handle).trim().slice(0, 120);
        const permissionIssue =
          discovery.diagnostic.diagnosisCode === 'MISSING_IG_PUBLISH_PERMISSION'
            ? discovery.diagnostic.diagnosisSummary
            : undefined;
        // Cross-check if standalone IG belongs to a discovered Page (so linkedPageName stays populated)
        const matchingPageForStandalone = discovery.pages.find(
          (p) =>
            p.instagramBusiness?.id === ig.id ||
            (cleanUsername && p.instagramBusiness?.username?.toLowerCase() === cleanUsername.toLowerCase()),
        );
        return {
          handle: handle.slice(0, 100),
          displayName,
          externalId: ig.id,
          avatarUrl: ig.avatarUrl || matchingPageForStandalone?.avatarUrl,
          accountType: 'business',
          ...(matchingPageForStandalone
            ? {
                pageId: matchingPageForStandalone.pageId,
                linkedPageName: matchingPageForStandalone.pageName,
                pageAccessToken: matchingPageForStandalone.pageAccessToken,
                metaTasks: matchingPageForStandalone.tasks,
              }
            : {}),
          igUserId: ig.id,
          igUsername: cleanUsername,
          igDisplayName: displayName,
          igAvatarUrl: ig.avatarUrl,
          metaPermissions: discovery.diagnostic.permissionsGranted,
          metaDiagnostic: discovery.diagnostic,
          ...(permissionIssue ? { profileFetchError: permissionIssue } : {}),
          availablePagesCount: discovery.pages.length,
        };
      }

      // Never store Facebook personal user ID as Instagram externalId!
      let fbDisplayName = 'Instagram Profissional';
      let fbAvatarUrl: string | undefined;
      try {
        const meQs = new URLSearchParams({ fields: 'name,picture{url}', access_token: accessToken });
        const meRes = await fetch(`${bases.graphFb}/me?${meQs.toString()}`);
        const meParsed = await parseJsonSafe(meRes);
        if (meRes.ok && meParsed.json) {
          const me = meParsed.json as { name?: string; picture?: { data?: { url?: string } } };
          if (me.name) fbDisplayName = String(me.name).slice(0, 120);
          if (me.picture?.data?.url) fbAvatarUrl = String(me.picture.data.url);
        }
      } catch {
        // ignore optional /me enrichment
      }

      return {
        handle: discovery.pages.length > 0 ? 'Página sem Instagram ligado' : 'Instagram sem vínculo de Página',
        displayName: fbDisplayName,
        externalId: undefined,
        pageId: undefined,
        avatarUrl: fbAvatarUrl,
        accountType: 'business',
        metaPermissions: discovery.diagnostic.permissionsGranted,
        metaDiagnostic: discovery.diagnostic,
        profileFetchError: discovery.diagnostic.diagnosisSummary,
        availablePagesCount: discovery.pages.length,
      };
    }

    if (provider === 'facebook') {
      const discovery = await discoverMetaPagesAndInstagram(accessToken, {
        provider: 'facebook',
        authFlow: options?.authFlow,
        usedConfigId: options?.usedConfigId,
        longLivedExchanged: options?.longLivedExchanged,
        knownPageIds: options?.knownPageIds,
        knownIgIds: options?.knownIgIds,
      });
      const existingPageIdSet = new Set(options?.existingPageIds || []);
      const unlinkedPages =
        options?.connectIntent === 'new' && existingPageIdSet.size > 0
          ? discovery.pages.filter((p) => !existingPageIdSet.has(p.pageId))
          : discovery.pages;

      const preferredMatch = options?.preferredPageId
        ? discovery.pages.find((p) => p.pageId === options.preferredPageId)
        : undefined;

      // Never auto-select a client_page OR overwrite an existing Page when adding a new Page
      if (
        !preferredMatch &&
        (unlinkedPages.length > 1 ||
          (discovery.pages.length > 1 && options?.connectIntent !== 'new') ||
          (options?.connectIntent === 'new' && existingPageIdSet.size > 0 && unlinkedPages.length === 0 && discovery.pages.length > 0))
      ) {
        const alreadyLinkedNames = discovery.pages
          .filter((p) => existingPageIdSet.has(p.pageId))
          .map((p) => p.pageName)
          .join(', ');
        const pendingNames = unlinkedPages
          .filter((p) => p.pendingToken || !p.hasDedicatedPageToken)
          .map((p) => p.pageName);
        return {
          handle: 'Selecione sua Página',
          displayName: `Facebook (${discovery.pages.length} Páginas encontradas)`,
          externalId: undefined,
          pageId: undefined,
          accountType: 'page',
          metaPermissions: discovery.diagnostic.permissionsGranted,
          metaDiagnostic: discovery.diagnostic,
          requiresPageSelection: true,
          discoveredPages: discovery.pages,
          profileFetchError:
            unlinkedPages.length === 0 && discovery.pages.length > 0
              ? `A Meta retornou apenas Página(s) já vinculada(s) (${alreadyLinkedNames}) e nenhuma nova Página. Use o seletor ou clique em "Reconectar incluindo a empresa desta Página".`
              : pendingNames.length > 0
                ? `A(s) Página(s) ${pendingNames.join(', ')} foi(ram) localizada(s), mas a Meta não liberou o token de publicação. Clique em "Reconectar incluindo a empresa desta Página".`
                : 'Mais de uma nova Página do Facebook foi retornada pela Meta. Escolha qual(is) adicionar como conta separada (as existentes permanecem intactas).',
          availablePagesCount: discovery.pages.length,
        };
      }

      const chosenPage =
        preferredMatch ||
        (unlinkedPages.length === 1
          ? unlinkedPages[0]
          : discovery.pages.length === 1 && options?.connectIntent !== 'new'
            ? discovery.pages[0]
            : undefined);
      if (chosenPage) {
        if (chosenPage.pendingToken || !chosenPage.hasDedicatedPageToken) {
          return {
            handle: chosenPage.username ? `@${chosenPage.username}` : 'Token pendente',
            displayName: chosenPage.pageName,
            externalId: undefined,
            pageId: undefined,
            accountType: 'page',
            metaPermissions: discovery.diagnostic.permissionsGranted,
            metaDiagnostic: discovery.diagnostic,
            requiresPageSelection: true,
            discoveredPages: discovery.pages,
            profileFetchError: `A Página "${chosenPage.pageName}" foi localizada, mas a Meta não liberou o token de publicação desta Página. Clique em "Reconectar incluindo a empresa desta Página".`,
            availablePagesCount: discovery.pages.length,
          };
        }
        const handle = chosenPage.username ? `@${chosenPage.username}` : chosenPage.pageName;
        const ig = chosenPage.instagramBusiness;
        const permissionIssue =
          discovery.diagnostic.diagnosisCode === 'MISSING_PAGES_MANAGE_POSTS'
            ? discovery.diagnostic.diagnosisSummary
            : undefined;
        return {
          handle: handle.slice(0, 100),
          displayName: chosenPage.pageName,
          externalId: chosenPage.pageId,
          pageId: chosenPage.pageId,
          pageAccessToken: chosenPage.pageAccessToken,
          linkedPageName: chosenPage.pageName,
          igUserId: ig?.id,
          igUsername: ig?.username,
          igDisplayName: ig?.name,
          igAvatarUrl: ig?.avatarUrl,
          avatarUrl: chosenPage.avatarUrl,
          accountType: 'page',
          metaTasks: chosenPage.tasks,
          metaPermissions: discovery.diagnostic.permissionsGranted,
          metaDiagnostic: discovery.diagnostic,
          ...(permissionIssue ? { profileFetchError: permissionIssue } : {}),
          availablePagesCount: discovery.pages.length,
        };
      }

      let fbDisplayName = 'Página do Facebook';
      let fbAvatarUrl: string | undefined;
      try {
        const meQs = new URLSearchParams({ fields: 'name,picture{url}', access_token: accessToken });
        const meRes = await fetch(`${bases.graphFb}/me?${meQs.toString()}`);
        const meParsed = await parseJsonSafe(meRes);
        if (meRes.ok && meParsed.json) {
          const me = meParsed.json as { name?: string; picture?: { data?: { url?: string } } };
          if (me.name) fbDisplayName = String(me.name).slice(0, 120);
          if (me.picture?.data?.url) fbAvatarUrl = String(me.picture.data.url);
        }
      } catch {
        // ignore optional /me enrichment
      }

      return {
        handle: 'Sem Página selecionada',
        displayName: fbDisplayName,
        externalId: undefined,
        pageId: undefined,
        avatarUrl: fbAvatarUrl,
        accountType: 'personal',
        metaPermissions: discovery.diagnostic.permissionsGranted,
        metaDiagnostic: discovery.diagnostic,
        profileFetchError: discovery.diagnostic.diagnosisSummary,
        availablePagesCount: 0,
      };
    }

    if (provider === 'youtube') {
      const res = await fetch(`${bases.youtube}/youtube/v3/channels?part=snippet&mine=true`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const parsed = await parseJsonSafe(res);
      if (res.ok && parsed.json && Array.isArray(parsed.json.items) && parsed.json.items.length > 0) {
        const ch = parsed.json.items[0] as {
          id?: string;
          snippet?: {
            title?: string;
            customUrl?: string;
            thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
          };
        };
        const displayName = (ch.snippet?.title || 'Canal YouTube').trim().slice(0, 120);
        const rawHandle = ch.snippet?.customUrl || displayName;
        const handle = ch.snippet?.customUrl
          ? rawHandle.startsWith('@')
            ? rawHandle
            : `@${rawHandle}`
          : displayName;
        return {
          handle: handle.slice(0, 100),
          displayName,
          externalId: ch.id ? String(ch.id) : undefined,
          avatarUrl: ch.snippet?.thumbnails?.medium?.url || ch.snippet?.thumbnails?.default?.url,
          accountType: 'channel',
        };
      }

      const errMsg = !res.ok
        ? `Erro ao consultar canal YouTube: ${extractApiError(res.status, parsed, secrets).message}`
        : 'Nenhum canal do YouTube encontrado nesta conta Google.';

      return {
        handle: 'YouTube (sem canal)',
        displayName: 'Canal YouTube',
        accountType: 'channel',
        profileFetchError: errMsg,
      };
    }

    if (provider === 'tiktok') {
      const tryFields = async (fields: string) => {
        const r = await fetch(`${bases.tiktok}/v2/user/info/?fields=${encodeURIComponent(fields)}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        return { r, parsed: await parseJsonSafe(r) };
      };

      let attempt = await tryFields('open_id,union_id,avatar_url,display_name,username');
      if (!attempt.r.ok) {
        attempt = await tryFields('open_id,avatar_url,display_name');
      }

      if (attempt.r.ok && attempt.parsed.json) {
        const dataNode = (attempt.parsed.json.data as { user?: Record<string, unknown> } | undefined)?.user;
        if (dataNode) {
          const displayName = String(dataNode.display_name || 'TikTok').trim().slice(0, 120);
          const rawUsername = dataNode.username ? String(dataNode.username).replace(/^@/, '') : '';
          const handle = rawUsername ? `@${rawUsername}` : displayName;
          return {
            handle: handle.slice(0, 100),
            displayName,
            externalId: dataNode.open_id ? String(dataNode.open_id) : undefined,
            avatarUrl: dataNode.avatar_url ? String(dataNode.avatar_url) : undefined,
            accountType: 'personal',
          };
        }
      }

      const err = extractApiError(attempt.r.status, attempt.parsed, secrets);
      return {
        handle: 'TikTok',
        displayName: 'TikTok',
        accountType: 'personal',
        profileFetchError: `Erro ao consultar perfil TikTok (${err.code}): ${err.message}`,
      };
    }

    // google_drive
    const driveRes = await fetch(
      `${bases.youtube}/drive/v3/about?fields=user(displayName,emailAddress,photoLink)`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const driveParsed = await parseJsonSafe(driveRes);
    if (driveRes.ok && driveParsed.json?.user) {
      const u = driveParsed.json.user as { displayName?: string; emailAddress?: string; photoLink?: string };
      const displayName = (u.displayName || u.emailAddress || 'Google Drive').trim().slice(0, 120);
      return {
        handle: (u.emailAddress || displayName).slice(0, 100),
        displayName,
        avatarUrl: u.photoLink ? String(u.photoLink) : undefined,
        accountType: 'personal',
      };
    }

    const rawErr = !driveRes.ok ? extractApiError(driveRes.status, driveParsed, secrets) : null;
    const isDriveDisabled = Boolean(
      rawErr &&
        (rawErr.message.includes('has not been used in project') ||
          rawErr.message.includes('is disabled') ||
          rawErr.message.includes('accessNotConfigured') ||
          driveParsed.text.includes('SERVICE_DISABLED') ||
          driveParsed.text.includes('accessNotConfigured')),
    );
    return {
      handle: isDriveDisabled ? 'Drive não ativado' : 'Google Drive',
      displayName: 'Google Drive',
      accountType: 'personal',
      profileFetchError: isDriveDisabled
        ? 'Drive não ativado neste projeto Google Cloud. Para importar pastas do Drive, o administrador deve ativar a Google Drive API no Console GCP; suas redes sociais não são afetadas.'
        : rawErr
          ? rawErr.message
          : undefined,
    };
  } catch (err) {
    return {
      handle: provider,
      displayName: provider,
      profileFetchError: sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 300),
    };
  }
}

interface PollContainerOptions {
  url: string;
  fallbackUrl?: string;
  provider: 'instagram' | 'threads';
  mediaId: string;
  postId: string;
  accountId: string;
  containerId: string;
  secrets: Array<string | undefined>;
  timeoutMs?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  maxConsecutiveUnknown?: number;
}

interface PollContainerOutcome {
  ok: boolean;
  status?: string;
  code?: string;
  error?: string;
  errorHint?: string;
  attempts: number;
  elapsedMs: number;
}

function getPollDelayOverride(defaultMs: number): number {
  const raw = Number(process.env.AVATIX_META_POLL_DELAY_MS);
  if (Number.isFinite(raw) && raw > 0 && raw < defaultMs) return raw;
  return defaultMs;
}

function buildMetaMediaErrorHint(provider: 'instagram' | 'threads', code?: string, detail?: string): string {
  const c = String(code || '').toUpperCase();
  const d = String(detail || '').toLowerCase();
  const label = provider === 'instagram' ? 'Instagram' : 'Threads';
  if (c === 'EXPIRED' || d.includes('expired')) {
    return 'A URL temporária expirou ou o container venceu antes da publicação. O arquivo original está preservado; clique em "Tentar de novo" para gerar nova URL assinada.';
  }
  if (c === 'PROCESSING_TIMEOUT') {
    return `A ${label} ainda está processando o vídeo além do tempo limite. Aguarde 1 minuto e clique em "Tentar de novo" (nenhum post será duplicado).`;
  }
  if (c === 'UNKNOWN') {
    return `A ${label} retornou status UNKNOWN repetidas vezes ao buscar/processar o vídeo. Verifique se o domínio público HTTPS está acessível sem bloqueio e tente novamente usando o original preservado.`;
  }
  if (d.includes('codec') || d.includes('format') || d.includes('aspect') || d.includes('duration') || d.includes('bitrate')) {
    return 'O vídeo foi recusado por parâmetro técnico (codec, taxa de bits, duração ou proporção). Tente novamente para reprocessamento automático compatível (H.264/yuv420p/AAC).';
  }
  if (d.includes('url') || d.includes('fetch') || d.includes('download') || d.includes('unreachable') || d.includes('ssl')) {
    return `A Meta não conseguiu baixar a mídia pela URL temporária HTTPS. Verifique o domínio público em produção e clique em "Tentar de novo".`;
  }
  return `O processamento de vídeo falhou na API oficial da ${label}. O arquivo original permanece seguro; clique em "Tentar de novo" para reenviar apenas esta rede.`;
}

async function pollContainerUntilReady(opts: PollContainerOptions): Promise<PollContainerOutcome> {
  const startedAt = Date.now();
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const maxDelayMs = getPollDelayOverride(opts.maxDelayMs ?? 10_000);
  let delayMs = getPollDelayOverride(opts.initialDelayMs ?? 2_000);
  let activeUrl = opts.url;
  let attempts = 0;
  let consecutiveUnknown = 0;
  let consecutiveFetchErrors = 0;

  while (Date.now() - startedAt < timeoutMs) {
    attempts += 1;
    await new Promise((r) => setTimeout(r, delayMs));

    let res: Response;
    try {
      res = await fetch(activeUrl, { signal: AbortSignal.timeout(20_000) });
    } catch (fetchErr) {
      consecutiveFetchErrors += 1;
      logMetaDeliveryEvent({
        stage: 'poll_network_retry',
        provider: opts.provider,
        mediaId: opts.mediaId,
        postId: opts.postId,
        accountId: opts.accountId,
        containerId: opts.containerId,
        attempt: attempts,
        error: fetchErr instanceof Error ? fetchErr.message : String(fetchErr),
        elapsedMs: Date.now() - startedAt,
      });
      if (consecutiveFetchErrors >= 4) {
        return {
          ok: false,
          code: 'POLL_NETWORK_ERROR',
          error: sanitizeSecretText(
            fetchErr instanceof Error ? fetchErr.message : String(fetchErr),
            opts.secrets,
          ),
          errorHint: buildMetaMediaErrorHint(opts.provider, 'POLL_NETWORK_ERROR'),
          attempts,
          elapsedMs: Date.now() - startedAt,
        };
      }
      delayMs = Math.min(maxDelayMs, Math.round(delayMs * 1.4));
      continue;
    }

    consecutiveFetchErrors = 0;
    const parsed = await parseJsonSafe(res);

    if (!res.ok || !parsed.json) {
      const err = extractApiError(res.status, parsed, opts.secrets);
      // If a secondary status field isn't supported on this Graph API version, retry with fallbackUrl once
      if (opts.fallbackUrl && activeUrl !== opts.fallbackUrl && (res.status === 400 || err.code === '100')) {
        activeUrl = opts.fallbackUrl;
        continue;
      }
      // Retry transient 5xx / rate limit errors during polling
      if (res.status >= 500 || res.status === 429) {
        logMetaDeliveryEvent({
          stage: 'poll_http_retry',
          provider: opts.provider,
          mediaId: opts.mediaId,
          postId: opts.postId,
          accountId: opts.accountId,
          containerId: opts.containerId,
          attempt: attempts,
          metaCode: err.code,
          status: res.status,
          elapsedMs: Date.now() - startedAt,
        });
        delayMs = Math.min(maxDelayMs, Math.round(delayMs * 1.5));
        continue;
      }
      return {
        ok: false,
        code: err.code,
        error: err.message,
        errorHint: buildMetaMediaErrorHint(opts.provider, err.code, err.message),
        attempts,
        elapsedMs: Date.now() - startedAt,
      };
    }

    const rawStatusCode = String(parsed.json.status_code || '').trim().toUpperCase();
    const rawStatus = String(parsed.json.status || '').trim().toUpperCase();
    const status = rawStatusCode || rawStatus || 'UNKNOWN';
    const rawErrMsg = String(parsed.json.error_message || '').trim();

    logMetaDeliveryEvent({
      stage: 'poll_status',
      provider: opts.provider,
      mediaId: opts.mediaId,
      postId: opts.postId,
      accountId: opts.accountId,
      containerId: opts.containerId,
      attempt: attempts,
      status,
      elapsedMs: Date.now() - startedAt,
    });

    if (status === 'FINISHED' || status === 'PUBLISHED') {
      return {
        ok: true,
        status,
        attempts,
        elapsedMs: Date.now() - startedAt,
      };
    }

    if (status === 'ERROR' || status === 'EXPIRED') {
      const detail = rawErrMsg || `Processamento da mídia falhou (${status}).`;
      return {
        ok: false,
        status,
        code: status,
        error: sanitizeSecretText(detail, opts.secrets),
        errorHint: buildMetaMediaErrorHint(opts.provider, status, detail),
        attempts,
        elapsedMs: Date.now() - startedAt,
      };
    }

    // IMPORTANT: Never give up on the first UNKNOWN and never treat empty/UNKNOWN as FINISHED!
    if (status === 'UNKNOWN') {
      consecutiveUnknown += 1;
      const maxUnknown = opts.maxConsecutiveUnknown ?? 8;
      if (consecutiveUnknown >= maxUnknown) {
        const detail = rawErrMsg || 'Status UNKNOWN persistente durante o processamento da mídia.';
        return {
          ok: false,
          status: 'UNKNOWN',
          code: 'UNKNOWN',
          error: sanitizeSecretText(detail, opts.secrets),
          errorHint: buildMetaMediaErrorHint(opts.provider, 'UNKNOWN', detail),
          attempts,
          elapsedMs: Date.now() - startedAt,
        };
      }
    } else {
      // IN_PROGRESS or similar active state resets unknown counter
      consecutiveUnknown = 0;
    }

    // Progressive backoff: 2s -> 3s -> 4s -> 5.6s -> 8s -> 10s
    delayMs = Math.min(maxDelayMs, Math.round(delayMs * 1.4));
  }

  return {
    ok: false,
    status: 'TIMEOUT',
    code: 'PROCESSING_TIMEOUT',
    error: `Tempo limite esgotado aguardando processamento do vídeo após ${Math.round((Date.now() - startedAt) / 1000)}s.`,
    errorHint: buildMetaMediaErrorHint(opts.provider, 'PROCESSING_TIMEOUT'),
    attempts,
    elapsedMs: Date.now() - startedAt,
  };
}

export async function publishToOfficialNetwork(params: {
  account: StoredAccount;
  post: StoredPost;
  media: StoredMedia;
  mediaBuffer: Buffer | null;
  caption: string;
  baseUrl?: string;
  deliveryAsset?: PreparedMetaDeliveryAsset | null;
  onForceTranscode?: (profile?: 'default' | 'threads_720p') => Promise<PreparedMetaDeliveryAsset | null>;
}): Promise<PublishNetworkOutput> {
  const { account, post, media, mediaBuffer, caption, baseUrl, onForceTranscode } = params;
  let activeDeliveryAsset = params.deliveryAsset || null;
  const bases = getApiBaseOverrides();

  let accessToken = '';
  let pageAccessToken = '';
  try {
    accessToken = decryptString(account.encryptedAccessToken);
    if (account.encryptedPageAccessToken) {
      pageAccessToken = decryptString(account.encryptedPageAccessToken);
    }
  } catch {
    return {
      ok: false,
      errorCode: 'TOKEN_DECRYPT_FAILED',
      error: `Não foi possível ler o token criptografado da conta ${account.handle}. Reconecte via OAuth.`,
    };
  }

  const secrets = [
    accessToken,
    pageAccessToken,
    process.env.META_APP_SECRET,
    process.env.THREADS_APP_SECRET,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.LINKEDIN_CLIENT_SECRET,
    process.env.TIKTOK_CLIENT_SECRET,
  ];

  const finalCaption = composeSafeNetworkCaption(caption, post.hashtags);
  const threadsCaption = composeSafeNetworkCaption(caption, post.hashtags, 500);

  try {
    // 1. LinkedIn Official API (OpenID + Share on LinkedIn w_member_social)
    if (account.provider === 'linkedin') {
      if (account.accountType === 'page' || account.externalId?.startsWith('org:')) {
        return {
          ok: false,
          errorCode: 'LINKEDIN_ORG_APPROVAL_REQUIRED',
          error:
            'Publicação em Página/empresa do LinkedIn exige aprovação de w_organization_social / Community Management API. Selecione seu perfil pessoal do LinkedIn.',
        };
      }

      let sub = account.externalId?.replace(/^urn:li:person:/, '').trim() || '';
      if (!sub) {
        const uiRes = await fetch(`${bases.linkedin}/v2/userinfo`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const uiParsed = await parseJsonSafe(uiRes);
        if (!uiRes.ok || !uiParsed.json?.sub) {
          const err = extractApiError(uiRes.status, uiParsed, secrets);
          return {
            ok: false,
            errorCode: err.code,
            error: `LinkedIn userinfo falhou (${err.code}): ${err.message}`,
          };
        }
        sub = String(uiParsed.json.sub);
        account.externalId = sub;
        if (uiParsed.json.name && typeof uiParsed.json.name === 'string') {
          account.displayName = uiParsed.json.name.slice(0, 120);
        }
        account.handle = 'Perfil pessoal';
        if (uiParsed.json.picture && typeof uiParsed.json.picture === 'string') {
          account.avatarUrl = uiParsed.json.picture;
        }
        account.accountType = 'personal';
      }

      const authorUrn = `urn:li:person:${sub}`;
      let mediaUrn = '';

      if (media.mediaType === 'image') {
        if (!mediaBuffer) {
          return {
            ok: false,
            errorCode: 'MEDIA_MISSING',
            error: 'Arquivo de imagem original não encontrado para envio ao LinkedIn.',
          };
        }

        let chosenVersion = FALLBACK_LINKEDIN_VERSIONS[0];
        let initParsed: { json: Record<string, unknown> | null; text: string } = { json: null, text: '' };
        let initRes: Response | null = null;

        for (const ver of FALLBACK_LINKEDIN_VERSIONS) {
          chosenVersion = ver;
          initRes = await fetch(`${bases.linkedin}/rest/images?action=initializeUpload`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
              'X-Restli-Protocol-Version': '2.0.0',
              'LinkedIn-Version': ver,
            },
            body: JSON.stringify({
              initializeUploadRequest: { owner: authorUrn },
            }),
          });
          initParsed = await parseJsonSafe(initRes);
          if (initRes.ok) break;
          if (!initParsed.text.includes('NONEXISTENT_VERSION') && !initParsed.text.includes('sunset')) {
            break;
          }
        }

        const uploadVal = initParsed.json?.value as { uploadUrl?: string; image?: string } | undefined;
        if (!initRes || !initRes.ok || !uploadVal?.uploadUrl || !uploadVal?.image) {
          const err = extractApiError(initRes?.status || 500, initParsed, secrets);
          return {
            ok: false,
            errorCode: err.code,
            error: `LinkedIn initializeUpload (${chosenVersion}) falhou (${err.code}): ${err.message}`,
          };
        }

        const putRes = await fetch(uploadVal.uploadUrl, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': media.mimeType || 'image/jpeg',
          },
          body: new Uint8Array(mediaBuffer),
        });
        if (!putRes.ok) {
          const putParsed = await parseJsonSafe(putRes);
          const err = extractApiError(putRes.status, putParsed, secrets);
          return {
            ok: false,
            errorCode: err.code,
            error: `LinkedIn upload de imagem falhou (${err.code}): ${err.message}`,
          };
        }
        mediaUrn = uploadVal.image;

        const postPayload: Record<string, unknown> = {
          author: authorUrn,
          commentary: finalCaption || media.filename,
          visibility: 'PUBLIC',
          distribution: {
            feedDistribution: 'MAIN_FEED',
            targetEntities: [],
            thirdPartyDistributionChannels: [],
          },
          content: {
            media: {
              id: mediaUrn,
            },
          },
          lifecycleState: 'PUBLISHED',
          isReshareDisabledByAuthor: false,
        };

        const postRes = await fetch(`${bases.linkedin}/rest/posts`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'X-Restli-Protocol-Version': '2.0.0',
            'LinkedIn-Version': chosenVersion,
          },
          body: JSON.stringify(postPayload),
        });
        const postParsed = await parseJsonSafe(postRes);
        const restliId = postRes.headers.get('x-restli-id') || postRes.headers.get('X-RestLi-Id') || String(postParsed.json?.id || '');

        if (!postRes.ok || !restliId) {
          const err = extractApiError(postRes.status, postParsed, secrets);
          return {
            ok: false,
            errorCode: err.code,
            error: `LinkedIn /rest/posts falhou (${err.code}): ${err.message}`,
          };
        }

        const publicUrl = `https://www.linkedin.com/feed/update/${restliId}/`;
        return {
          ok: true,
          externalPostId: restliId,
          publicUrl,
        };
      }

      // LinkedIn video or text fallback
      if (!mediaBuffer) {
        return {
          ok: false,
          errorCode: 'MEDIA_MISSING',
          error: 'Arquivo de vídeo original não encontrado para envio ao LinkedIn.',
        };
      }
      const ver = DEFAULT_LINKEDIN_VERSION;
      const vidInitRes = await fetch(`${bases.linkedin}/rest/videos?action=initializeUpload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Restli-Protocol-Version': '2.0.0',
          'LinkedIn-Version': ver,
        },
        body: JSON.stringify({
          initializeUploadRequest: {
            owner: authorUrn,
            fileSizeBytes: mediaBuffer.length,
            uploadCaptions: false,
            uploadThumbnail: false,
          },
        }),
      });
      const vidInitParsed = await parseJsonSafe(vidInitRes);
      const vidVal = vidInitParsed.json?.value as {
        video?: string;
        uploadToken?: string;
        uploadInstructions?: Array<{ uploadUrl?: string; firstByte?: number; lastByte?: number }>;
      } | undefined;
      if (!vidInitRes.ok || !vidVal?.video || !vidVal.uploadInstructions?.length) {
        const err = extractApiError(vidInitRes.status, vidInitParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `LinkedIn vídeo initializeUpload falhou (${err.code}): ${err.message}`,
        };
      }
      const etags: string[] = [];
      for (const part of vidVal.uploadInstructions) {
        if (!part.uploadUrl) continue;
        const start = part.firstByte ?? 0;
        const end = part.lastByte !== undefined ? part.lastByte + 1 : mediaBuffer.length;
        const slice = mediaBuffer.subarray(start, end);
        const putPart = await fetch(part.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(slice),
        });
        if (!putPart.ok) {
          return {
            ok: false,
            errorCode: `HTTP_${putPart.status}`,
            error: `Falha ao enviar parte de vídeo ao LinkedIn (${putPart.status}).`,
          };
        }
        const etag = putPart.headers.get('etag');
        if (etag) etags.push(etag);
      }
      await fetch(`${bases.linkedin}/rest/videos?action=finalizeUpload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Restli-Protocol-Version': '2.0.0',
          'LinkedIn-Version': ver,
        },
        body: JSON.stringify({
          finalizeUploadRequest: {
            video: vidVal.video,
            uploadToken: vidVal.uploadToken || '',
            uploadedPartIds: etags,
          },
        }),
      });
      const vidPostRes = await fetch(`${bases.linkedin}/rest/posts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Restli-Protocol-Version': '2.0.0',
          'LinkedIn-Version': ver,
        },
        body: JSON.stringify({
          author: authorUrn,
          commentary: finalCaption || media.filename,
          visibility: 'PUBLIC',
          distribution: {
            feedDistribution: 'MAIN_FEED',
            targetEntities: [],
            thirdPartyDistributionChannels: [],
          },
          content: { media: { id: vidVal.video } },
          lifecycleState: 'PUBLISHED',
          isReshareDisabledByAuthor: false,
        }),
      });
      const vidPostParsed = await parseJsonSafe(vidPostRes);
      const vidRestliId =
        vidPostRes.headers.get('x-restli-id') || vidPostRes.headers.get('X-RestLi-Id') || String(vidPostParsed.json?.id || '');
      if (!vidPostRes.ok || !vidRestliId) {
        const err = extractApiError(vidPostRes.status, vidPostParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `LinkedIn /rest/posts (vídeo) falhou (${err.code}): ${err.message}`,
        };
      }
      return {
        ok: true,
        externalPostId: vidRestliId,
        publicUrl: `https://www.linkedin.com/feed/update/${vidRestliId}/`,
      };
    }

    // 2. YouTube Data API v3 (videos only!)
    if (account.provider === 'youtube') {
      if (media.mediaType !== 'video') {
        return {
          ok: false,
          errorCode: 'YOUTUBE_MEDIA_UNSUPPORTED',
          error:
            'YouTube publica apenas vídeos (.mp4, .mov, .webm). Posts somente com imagem não são aceitos pela API do YouTube.',
        };
      }
      if (!mediaBuffer) {
        return {
          ok: false,
          errorCode: 'MEDIA_MISSING',
          error: 'Arquivo de vídeo original não encontrado para envio ao YouTube.',
        };
      }
      const title = (finalCaption.split('\n')[0] || media.filename || 'Vídeo Avatix Post').slice(0, 95);
      const initRes = await fetch(
        `${bases.youtube}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': media.mimeType || 'video/mp4',
            'X-Upload-Content-Length': String(mediaBuffer.length),
          },
          body: JSON.stringify({
            snippet: {
              title,
              description: finalCaption || title,
            },
            status: {
              privacyStatus: 'public',
            },
          }),
        },
      );
      const uploadUrl = initRes.headers.get('location');
      if (!initRes.ok || !uploadUrl) {
        const initParsed = await parseJsonSafe(initRes);
        const err = extractApiError(initRes.status, initParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `YouTube upload init falhou (${err.code}): ${err.message}`,
        };
      }
      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': media.mimeType || 'video/mp4',
          'Content-Length': String(mediaBuffer.length),
        },
        body: new Uint8Array(mediaBuffer),
      });
      const putParsed = await parseJsonSafe(putRes);
      const videoId = putParsed.json?.id ? String(putParsed.json.id) : '';
      if (!putRes.ok || !videoId) {
        const err = extractApiError(putRes.status, putParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `YouTube envio de vídeo falhou (${err.code}): ${err.message}`,
        };
      }
      return {
        ok: true,
        externalPostId: videoId,
        publicUrl: `https://www.youtube.com/watch?v=${videoId}`,
      };
    }

    // 3. Facebook Page Graph API (multipart binary upload)
    if (account.provider === 'facebook') {
      let pageId = account.pageId || (account.accountType === 'page' ? account.externalId : '');
      let tokenToUse = pageAccessToken || accessToken;
      if (!pageId) {
        const refreshed = await fetchAccountProfile('facebook', accessToken, {
          preferredPageId: account.pageId,
          authFlow: account.metaDiagnostic?.authFlow,
          usedConfigId: account.metaDiagnostic?.usedConfigId,
        });
        account.metaDiagnostic = refreshed.metaDiagnostic;
        account.metaPermissions = refreshed.metaPermissions;
        if (refreshed.pageId && refreshed.pageAccessToken) {
          pageId = refreshed.pageId;
          tokenToUse = refreshed.pageAccessToken;
          account.pageId = refreshed.pageId;
          account.externalId = refreshed.pageId;
          account.accountType = 'page';
          account.displayName = refreshed.displayName;
          account.handle = refreshed.handle;
          account.avatarUrl = refreshed.avatarUrl;
          account.linkedPageName = refreshed.linkedPageName;
          account.metaTasks = refreshed.metaTasks;
          account.profileFetchError = refreshed.profileFetchError;
        } else {
          account.profileFetchError = refreshed.profileFetchError;
        }
      } else if (!pageAccessToken || tokenToUse === accessToken) {
        // Ensure dedicated Page Access Token for this specific Page ID before publishing
        try {
          const ptRes = await fetch(
            `${bases.graphFb}/${encodeURIComponent(pageId)}?fields=access_token,name,tasks&access_token=${encodeURIComponent(accessToken)}`,
          );
          const ptParsed = await parseJsonSafe(ptRes);
          if (ptRes.ok && ptParsed.json?.access_token) {
            const freshPageToken = String(ptParsed.json.access_token);
            tokenToUse = freshPageToken;
            const { encryptString } = await import('./crypto.ts');
            account.encryptedPageAccessToken = encryptString(freshPageToken);
            if (Array.isArray(ptParsed.json.tasks)) {
              account.metaTasks = ptParsed.json.tasks.map((t) => String(t).trim()).filter(Boolean);
            }
          }
        } catch {
          // keep fallback tokenToUse cleanly
        }
      }
      if (!pageId) {
        const diagCode = account.metaDiagnostic?.diagnosisCode;
        return {
          ok: false,
          errorCode:
            diagCode === 'TOKEN_EXPIRED'
              ? 'TOKEN_EXPIRED'
              : diagCode === 'MISSING_PAGES_MANAGE_POSTS'
                ? 'MISSING_PAGES_MANAGE_POSTS'
                : 'FACEBOOK_PAGE_REQUIRED',
          error:
            account.metaDiagnostic?.diagnosisSummary ||
            account.profileFetchError ||
            'Nenhuma Página do Facebook autorizada encontrada para publicar (pages_manage_posts exige uma Página do Facebook, não perfil pessoal).',
        };
      }
      if (
        account.metaTasks &&
        account.metaTasks.length > 0 &&
        !account.metaTasks.includes('CREATE_CONTENT') &&
        !account.metaTasks.includes('MANAGE')
      ) {
        return {
          ok: false,
          errorCode: 'MISSING_PAGES_MANAGE_POSTS',
          error:
            'A Página autorizada não concedeu permissão de criação de conteúdo (CREATE_CONTENT / MANAGE). Clique em "Reconectar concedendo permissão".',
        };
      }
      if (!mediaBuffer) {
        return {
          ok: false,
          errorCode: 'MEDIA_MISSING',
          error: 'Arquivo original não encontrado para envio ao Facebook.',
        };
      }

      const form = new FormData();
      const blob = new Blob([new Uint8Array(mediaBuffer)], { type: media.mimeType || 'image/jpeg' });
      form.append('source', blob, media.filename || 'media');
      form.append('access_token', tokenToUse);

      let endpoint = `${bases.graphFb}/${encodeURIComponent(pageId)}/photos`;
      if (media.mediaType === 'video') {
        endpoint = `${bases.graphFb}/${encodeURIComponent(pageId)}/videos`;
        if (finalCaption) form.append('description', finalCaption);
      } else {
        if (finalCaption) form.append('caption', finalCaption);
      }

      const fbRes = await fetch(endpoint, { method: 'POST', body: form });
      const fbParsed = await parseJsonSafe(fbRes);
      const fbId = fbParsed.json?.post_id
        ? String(fbParsed.json.post_id)
        : fbParsed.json?.id
          ? String(fbParsed.json.id)
          : '';
      if (!fbRes.ok || !fbId) {
        const err = extractApiError(fbRes.status, fbParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `Facebook API falhou (${err.code}): ${err.message}`,
        };
      }
      return {
        ok: true,
        externalPostId: fbId,
        publicUrl: `https://www.facebook.com/${fbId}`,
      };
    }

    // 4. Instagram Graph API (Container -> Publish via HTTPS signed media URL)
    if (account.provider === 'instagram') {
      const isDirectIgLogin = account.metaDiagnostic?.authFlow === 'instagram_login';
      let igUserId = account.igUserId || account.externalId || '';
      // Never blindly trust a legacy externalId that has no linked Facebook Page unless verified via IG Login
      if (!igUserId || (!account.pageId && !isDirectIgLogin)) {
        const refreshed = await fetchAccountProfile('instagram', accessToken, {
          preferredPageId: account.pageId,
          authFlow: account.metaDiagnostic?.authFlow,
          usedConfigId: account.metaDiagnostic?.usedConfigId,
        });
        account.metaDiagnostic = refreshed.metaDiagnostic;
        account.metaPermissions = refreshed.metaPermissions;
        if (refreshed.externalId) {
          igUserId = refreshed.externalId;
          account.externalId = refreshed.externalId;
          account.igUserId = refreshed.igUserId || refreshed.externalId;
          account.igUsername = refreshed.igUsername;
          account.igDisplayName = refreshed.igDisplayName;
          account.igAvatarUrl = refreshed.igAvatarUrl;
          account.pageId = refreshed.pageId;
          account.linkedPageName = refreshed.linkedPageName;
          account.metaTasks = refreshed.metaTasks;
          account.displayName = refreshed.displayName;
          account.handle = refreshed.handle;
          account.avatarUrl = refreshed.avatarUrl;
          account.profileFetchError = refreshed.profileFetchError;
        } else if (!account.pageId && !isDirectIgLogin) {
          igUserId = '';
          account.externalId = undefined;
          account.igUserId = undefined;
          account.profileFetchError = refreshed.profileFetchError;
        }
      }
      if (!igUserId) {
        const diagCode = account.metaDiagnostic?.diagnosisCode;
        return {
          ok: false,
          errorCode:
            diagCode === 'TOKEN_EXPIRED'
              ? 'TOKEN_EXPIRED'
              : diagCode === 'PAGE_WITHOUT_INSTAGRAM'
                ? 'PAGE_WITHOUT_INSTAGRAM'
                : diagCode === 'MISSING_IG_PUBLISH_PERMISSION'
                  ? 'MISSING_IG_PUBLISH_PERMISSION'
                  : 'INSTAGRAM_BUSINESS_NOT_FOUND',
          error:
            account.metaDiagnostic?.diagnosisSummary ||
            account.profileFetchError ||
            'Nenhuma conta Instagram Profissional vinculada a uma Página do Facebook foi retornada. Conecte o Instagram à Página e clique em "Reconectar escolhendo Página".',
        };
      }

      const runInstagramAttempt = async (
        attemptNumber: number,
        allowCover: boolean,
      ): Promise<
        | { ok: true; externalPostId: string; publicUrl: string }
        | {
            ok: false;
            retryable: boolean;
            coverRejected?: boolean;
            errorCode: string;
            error: string;
            errorHint?: string;
          }
      > => {
        const attemptStartMs = Date.now();
        const mediaUrl = buildSignedMediaUrl(media, baseUrl, 1800);
        const includeCover =
          allowCover &&
          media.mediaType === 'video' &&
          Boolean(activeDeliveryAsset?.coverPath);
        const coverUrl = includeCover ? buildSignedCoverUrl(media, baseUrl, 1800) : undefined;

        const createBody = new URLSearchParams({
          access_token: accessToken,
          ...(finalCaption ? { caption: finalCaption } : {}),
          ...(media.mediaType === 'video'
            ? {
                media_type: 'REELS',
                video_url: mediaUrl,
                ...(coverUrl ? { cover_url: coverUrl } : {}),
              }
            : { image_url: mediaUrl }),
        });

        const createRes = await fetch(`${bases.graphFb}/${encodeURIComponent(igUserId)}/media`, {
          method: 'POST',
          body: createBody,
          signal: AbortSignal.timeout(30_000),
        });
        const createParsed = await parseJsonSafe(createRes);
        const creationId = createParsed.json?.id ? String(createParsed.json.id) : '';

        if (!createRes.ok || !creationId) {
          const err = extractApiError(createRes.status, createParsed, secrets);
          logMetaDeliveryEvent({
            stage: 'container_create_failed',
            provider: 'instagram',
            mediaId: media.id,
            postId: post.id,
            accountId: account.id,
            attempt: attemptNumber,
            metaCode: err.code,
            error: err.message,
            sizeBytes: activeDeliveryAsset?.deliveredSizeBytes,
            codec: activeDeliveryAsset?.probe?.videoCodec,
            durationSec: activeDeliveryAsset?.probe?.durationSec,
            elapsedMs: Date.now() - attemptStartMs,
          });
          if (err.code === '100' && err.message.includes('node type (User)')) {
            account.externalId = undefined;
            return {
              ok: false,
              retryable: false,
              errorCode: 'INSTAGRAM_BUSINESS_NOT_FOUND',
              error:
                'O ID armazenado pertencia ao usuário do Facebook, não à conta Instagram Profissional. Clique em "Reconectar escolhendo Página" para vincular o @ profissional.',
            };
          }
          if (includeCover && err.message.toLowerCase().includes('cover')) {
            return {
              ok: false,
              retryable: true,
              coverRejected: true,
              errorCode: err.code,
              error: err.message,
            };
          }
          return {
            ok: false,
            retryable: false,
            errorCode: err.code,
            error: `Instagram container falhou (${err.code}): ${err.message}`,
            errorHint: buildMetaMediaErrorHint('instagram', err.code, err.message),
          };
        }

        logMetaDeliveryEvent({
          stage: 'container_created',
          provider: 'instagram',
          mediaId: media.id,
          postId: post.id,
          accountId: account.id,
          containerId: creationId,
          attempt: attemptNumber,
          hasCover: includeCover,
          sizeBytes: activeDeliveryAsset?.deliveredSizeBytes,
          codec: activeDeliveryAsset?.probe?.videoCodec,
          pixFmt: activeDeliveryAsset?.probe?.pixFmt,
          audioCodec: activeDeliveryAsset?.probe?.audioCodec,
          durationSec: activeDeliveryAsset?.probe?.durationSec,
          hasFaststart: activeDeliveryAsset?.probe?.hasFaststart,
          action: activeDeliveryAsset?.action,
        });

        if (media.mediaType === 'video') {
          const poll = await pollContainerUntilReady({
            url: `${bases.graphFb}/${encodeURIComponent(creationId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`,
            fallbackUrl: `${bases.graphFb}/${encodeURIComponent(creationId)}?fields=status_code&access_token=${encodeURIComponent(accessToken)}`,
            provider: 'instagram',
            mediaId: media.id,
            postId: post.id,
            accountId: account.id,
            containerId: creationId,
            secrets,
            timeoutMs: 180_000,
          });
          if (!poll.ok) {
            const isRetryable = poll.code === 'ERROR' || poll.code === 'EXPIRED' || poll.code === 'UNKNOWN';
            return {
              ok: false,
              retryable: isRetryable,
              errorCode: poll.code || 'PROCESSING_FAILED',
              error: `Instagram mídia: ${poll.error}`,
              errorHint: poll.errorHint,
            };
          }
        }

        const pubRes = await fetch(`${bases.graphFb}/${encodeURIComponent(igUserId)}/media_publish`, {
          method: 'POST',
          body: new URLSearchParams({ creation_id: creationId, access_token: accessToken }),
          signal: AbortSignal.timeout(30_000),
        });
        const pubParsed = await parseJsonSafe(pubRes);
        const publishedId = pubParsed.json?.id ? String(pubParsed.json.id) : '';
        if (!pubRes.ok || !publishedId) {
          const err = extractApiError(pubRes.status, pubParsed, secrets);
          const isExpiredPublish =
            err.message.toLowerCase().includes('expired') ||
            err.message.toLowerCase().includes('media not ready') ||
            err.code === '9007';
          return {
            ok: false,
            retryable: isExpiredPublish,
            errorCode: err.code,
            error: `Instagram media_publish falhou (${err.code}): ${err.message}`,
            errorHint: buildMetaMediaErrorHint('instagram', err.code, err.message),
          };
        }

        let permalink = '';
        try {
          const permRes = await fetch(
            `${bases.graphFb}/${encodeURIComponent(publishedId)}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`,
            { signal: AbortSignal.timeout(15_000) },
          );
          const permParsed = await parseJsonSafe(permRes);
          if (permRes.ok && permParsed.json?.permalink) {
            permalink = String(permParsed.json.permalink);
          }
        } catch {
          // ignore optional permalink lookup failure
        }

        logMetaDeliveryEvent({
          stage: 'published',
          provider: 'instagram',
          mediaId: media.id,
          postId: post.id,
          accountId: account.id,
          containerId: creationId,
          publishedId,
          attempt: attemptNumber,
          sizeBytes: activeDeliveryAsset?.deliveredSizeBytes,
          codec: activeDeliveryAsset?.probe?.videoCodec,
          durationSec: activeDeliveryAsset?.probe?.durationSec,
          elapsedMs: Date.now() - attemptStartMs,
        });

        const cleanHandle = account.handle.replace(/^@/, '') || 'instagram';
        return {
          ok: true,
          externalPostId: publishedId,
          publicUrl: permalink || `https://www.instagram.com/${cleanHandle}/`,
        };
      };

      let allowCover = true;
      let igAttempt = await runInstagramAttempt(1, allowCover);
      if (!igAttempt.ok && igAttempt.coverRejected) {
        allowCover = false;
        igAttempt = await runInstagramAttempt(2, false);
      } else if (!igAttempt.ok && igAttempt.retryable) {
        // Recreate container ONCE on ERROR/EXPIRED/UNKNOWN with fresh signed URL (and transcode if not transcoded yet!)
        if (
          media.mediaType === 'video' &&
          igAttempt.errorCode !== 'EXPIRED' &&
          activeDeliveryAsset?.action !== 'transcode' &&
          onForceTranscode
        ) {
          try {
            const transcoded = await onForceTranscode();
            if (transcoded) activeDeliveryAsset = transcoded;
          } catch (tcErr) {
            logMetaDeliveryEvent({
              stage: 'force_transcode_failed',
              provider: 'instagram',
              mediaId: media.id,
              postId: post.id,
              error: tcErr instanceof Error ? tcErr.message : String(tcErr),
            });
          }
        }
        igAttempt = await runInstagramAttempt(2, false);
      }

      if (igAttempt.ok) {
        return {
          ok: true,
          externalPostId: igAttempt.externalPostId,
          publicUrl: igAttempt.publicUrl,
          ...(activeDeliveryAsset?.transcodeNotice ? { transcodeNotice: activeDeliveryAsset.transcodeNotice } : {}),
        };
      }
      return {
        ok: false,
        errorCode: igAttempt.errorCode,
        error: igAttempt.error,
        errorHint: igAttempt.errorHint,
        ...(activeDeliveryAsset?.transcodeNotice ? { transcodeNotice: activeDeliveryAsset.transcodeNotice } : {}),
      };
    }

    // 5. Threads API (Container -> Progressive Status Polling -> Publish via HTTPS signed media URL + auto 720p Main@3.1 fallback)
    if (account.provider === 'threads') {
      const threadsUserId = account.externalId || 'me';
      let threadsAsset = activeDeliveryAsset;
      let triedThreads720p = threadsAsset?.profile === 'threads_720p';
      let includeAiDisclosureFlag = Boolean(post.aiGenerated);

      const runThreadsAttempt = async (
        attemptNumber: number,
        useVariant: 'original' | 'threads_720p',
        sendAiFlag: boolean,
      ): Promise<
        | { ok: true; externalPostId: string; publicUrl: string }
        | {
            ok: false;
            retryable: boolean;
            aiFlagRejected?: boolean;
            errorCode: string;
            error: string;
            errorHint?: string;
          }
      > => {
        const attemptStartMs = Date.now();
        const mediaUrl = buildSignedMediaUrl(media, baseUrl, 1800, useVariant);
        const createParams = new URLSearchParams({
          media_type: media.mediaType === 'video' ? 'VIDEO' : 'IMAGE',
          ...(media.mediaType === 'video' ? { video_url: mediaUrl } : { image_url: mediaUrl }),
          ...(threadsCaption ? { text: threadsCaption } : {}),
          ...(sendAiFlag ? { is_made_with_ai: 'true' } : {}),
          access_token: accessToken,
        });

        const createRes = await fetch(`${bases.threads}/${encodeURIComponent(threadsUserId)}/threads`, {
          method: 'POST',
          body: createParams,
          signal: AbortSignal.timeout(30_000),
        });
        const createParsed = await parseJsonSafe(createRes);
        const containerId = createParsed.json?.id ? String(createParsed.json.id) : '';
        if (!createRes.ok || !containerId) {
          const err = extractApiError(createRes.status, createParsed, secrets);
          logMetaDeliveryEvent({
            stage: 'container_create_failed',
            provider: 'threads',
            mediaId: media.id,
            postId: post.id,
            accountId: account.id,
            attempt: attemptNumber,
            variant: useVariant,
            metaCode: err.code,
            error: err.message,
            sizeBytes: threadsAsset?.deliveredSizeBytes,
            codec: threadsAsset?.probe?.videoCodec,
            videoProfile: threadsAsset?.probe?.profile,
            durationSec: threadsAsset?.probe?.durationSec,
            elapsedMs: Date.now() - attemptStartMs,
          });
          if (sendAiFlag && err.message.toLowerCase().includes('is_made_with_ai')) {
            return {
              ok: false,
              retryable: true,
              aiFlagRejected: true,
              errorCode: err.code,
              error: err.message,
            };
          }
          return {
            ok: false,
            retryable: false,
            errorCode: err.code,
            error: `Threads container falhou (${err.code}): ${err.message}`,
            errorHint: buildMetaMediaErrorHint('threads', err.code, err.message),
          };
        }

        logMetaDeliveryEvent({
          stage: 'container_created',
          provider: 'threads',
          mediaId: media.id,
          postId: post.id,
          accountId: account.id,
          containerId,
          attempt: attemptNumber,
          variant: useVariant,
          sizeBytes: threadsAsset?.deliveredSizeBytes,
          codec: threadsAsset?.probe?.videoCodec,
          videoProfile: threadsAsset?.probe?.profile,
          videoLevel: threadsAsset?.probe?.level,
          pixFmt: threadsAsset?.probe?.pixFmt,
          audioCodec: threadsAsset?.probe?.audioCodec,
          audioSampleRate: threadsAsset?.probe?.audioSampleRate,
          width: threadsAsset?.probe?.width,
          height: threadsAsset?.probe?.height,
          durationSec: threadsAsset?.probe?.durationSec,
          hasFaststart: threadsAsset?.probe?.hasFaststart,
          action: threadsAsset?.action,
        });

        const poll = await pollContainerUntilReady({
          url: `${bases.threads}/${encodeURIComponent(containerId)}?fields=status,error_message&access_token=${encodeURIComponent(accessToken)}`,
          fallbackUrl: `${bases.threads}/${encodeURIComponent(containerId)}?fields=status&access_token=${encodeURIComponent(accessToken)}`,
          provider: 'threads',
          mediaId: media.id,
          postId: post.id,
          accountId: account.id,
          containerId,
          secrets,
          timeoutMs: 240_000,
          maxConsecutiveUnknown: 10,
        });
        if (!poll.ok) {
          const isRetryable = poll.code === 'ERROR' || poll.code === 'EXPIRED' || poll.code === 'UNKNOWN';
          return {
            ok: false,
            retryable: isRetryable,
            errorCode: poll.code || 'PROCESSING_FAILED',
            error: `Threads processamento falhou: ${poll.error}`,
            errorHint: poll.errorHint,
          };
        }

        const pubRes = await fetch(`${bases.threads}/${encodeURIComponent(threadsUserId)}/threads_publish`, {
          method: 'POST',
          body: new URLSearchParams({ creation_id: containerId, access_token: accessToken }),
          signal: AbortSignal.timeout(30_000),
        });
        const pubParsed = await parseJsonSafe(pubRes);
        const publishedId = pubParsed.json?.id ? String(pubParsed.json.id) : '';
        if (!pubRes.ok || !publishedId) {
          const err = extractApiError(pubRes.status, pubParsed, secrets);
          const isExpiredPublish =
            err.message.toLowerCase().includes('expired') ||
            err.message.toLowerCase().includes('not ready');
          return {
            ok: false,
            retryable: isExpiredPublish,
            errorCode: err.code,
            error: `Threads publish falhou (${err.code}): ${err.message}`,
            errorHint: buildMetaMediaErrorHint('threads', err.code, err.message),
          };
        }

        let permalink = '';
        try {
          const permRes = await fetch(
            `${bases.threads}/${encodeURIComponent(publishedId)}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`,
            { signal: AbortSignal.timeout(15_000) },
          );
          const permParsed = await parseJsonSafe(permRes);
          if (permRes.ok && permParsed.json?.permalink) {
            permalink = String(permParsed.json.permalink);
          }
        } catch {
          // ignore
        }

        logMetaDeliveryEvent({
          stage: 'published',
          provider: 'threads',
          mediaId: media.id,
          postId: post.id,
          accountId: account.id,
          containerId,
          publishedId,
          attempt: attemptNumber,
          variant: useVariant,
          sizeBytes: threadsAsset?.deliveredSizeBytes,
          codec: threadsAsset?.probe?.videoCodec,
          videoProfile: threadsAsset?.probe?.profile,
          durationSec: threadsAsset?.probe?.durationSec,
          elapsedMs: Date.now() - attemptStartMs,
        });

        const cleanHandle = account.handle.replace(/^@/, '') || 'threads';
        return {
          ok: true,
          externalPostId: publishedId,
          publicUrl: permalink || `https://www.threads.net/@${cleanHandle}/post/${publishedId}`,
        };
      };

      let activeVariant: 'original' | 'threads_720p' = triedThreads720p ? 'threads_720p' : 'original';
      let thAttempt = await runThreadsAttempt(1, activeVariant, includeAiDisclosureFlag);

      if (!thAttempt.ok && thAttempt.aiFlagRejected) {
        includeAiDisclosureFlag = false;
        logMetaDeliveryEvent({
          stage: 'threads_ai_flag_fallback',
          provider: 'threads',
          mediaId: media.id,
          postId: post.id,
          accountId: account.id,
        });
        thAttempt = await runThreadsAttempt(2, activeVariant, false);
      } else if (!thAttempt.ok && thAttempt.retryable) {
        // Automatic 720p Main@3.1 faststart fallback on Threads ERROR/UNKNOWN without touching Instagram/others!
        if (
          media.mediaType === 'video' &&
          thAttempt.errorCode !== 'EXPIRED' &&
          !triedThreads720p &&
          onForceTranscode
        ) {
          try {
            const transcoded720p = await onForceTranscode('threads_720p');
            if (transcoded720p) {
              threadsAsset = transcoded720p;
              triedThreads720p = true;
              activeVariant = 'threads_720p';
            }
          } catch (tcErr) {
            logMetaDeliveryEvent({
              stage: 'force_transcode_720p_failed',
              provider: 'threads',
              mediaId: media.id,
              postId: post.id,
              error: tcErr instanceof Error ? tcErr.message : String(tcErr),
            });
          }
        }
        thAttempt = await runThreadsAttempt(2, activeVariant, includeAiDisclosureFlag);
      }

      if (thAttempt.ok) {
        const notice = [
          threadsAsset?.transcodeNotice,
          post.aiGenerated && !includeAiDisclosureFlag
            ? 'Publicado sem flag is_made_with_ai (parâmetro não aceito nesta versão da API do Threads).'
            : undefined,
        ]
          .filter(Boolean)
          .join(' ') || undefined;
        return {
          ok: true,
          externalPostId: thAttempt.externalPostId,
          publicUrl: thAttempt.publicUrl,
          ...(notice ? { transcodeNotice: notice } : {}),
        };
      }
      const extraHint = triedThreads720p
        ? ' Já foi tentado o reprocessamento automático 720p (H.264 Main@3.1, yuv420p, AAC 48kHz, faststart). O arquivo original permanece seguro para nova tentativa só no Threads.'
        : '';
      return {
        ok: false,
        errorCode: thAttempt.errorCode,
        error: thAttempt.error,
        errorHint: `${thAttempt.errorHint || ''}${extraHint}`.trim() || undefined,
        ...(threadsAsset?.transcodeNotice ? { transcodeNotice: threadsAsset.transcodeNotice } : {}),
      };
    }

    // 6. TikTok Content Posting API (Direct Post + Upload/rascunho + chunked upload + status polling)
    if (account.provider === 'tiktok') {
      if (media.mediaType !== 'video') {
        return {
          ok: false,
          errorCode: 'TIKTOK_VIDEO_REQUIRED',
          error: 'TikTok exige arquivo de vídeo (.mp4/.mov/.webm).',
          tiktokStatus: 'failed',
        };
      }
      if (!mediaBuffer || mediaBuffer.length === 0) {
        return {
          ok: false,
          errorCode: 'MEDIA_MISSING',
          error: 'Arquivo de vídeo original não encontrado para envio ao TikTok.',
          tiktokStatus: 'failed',
        };
      }

      const ttEnvConfig = getEffectiveTikTokConfig(baseUrl ? `${baseUrl}/api/auth/tiktok/callback` : undefined);
      const ttPostCfg = post.tiktokConfig;
      const mode: TikTokPublishMode =
        ttPostCfg?.mode || (ttEnvConfig.directPostEnabled ? ttEnvConfig.defaultPublishMode : 'upload_draft');

      // Safety gate: Direct Post requires explicit owner confirmation and non-empty privacy level
      if (mode === 'direct_post') {
        if (!ttPostCfg?.confirmedByOwner) {
          return {
            ok: false,
            errorCode: 'TIKTOK_CONFIRMATION_REQUIRED',
            error:
              'Publicação direta no TikTok bloqueada: é obrigatória a confirmação explícita do dono (privacidade, interações, divulgação comercial e IA) antes de enviar.',
            errorHint: 'Abra o post na Fila ou no Calendário, revise as opções da conta TikTok e confirme para publicar.',
            tiktokStatus: 'failed',
            tiktokMode: 'direct_post',
          };
        }
        if (!ttPostCfg.privacyLevel || !ttPostCfg.privacyLevel.trim()) {
          return {
            ok: false,
            errorCode: 'TIKTOK_PRIVACY_REQUIRED',
            error: 'Selecione explicitamente o nível de privacidade do vídeo no TikTok antes de publicar.',
            tiktokStatus: 'failed',
            tiktokMode: 'direct_post',
          };
        }
      }

      const chunkPlan = computeTikTokChunkPlan(mediaBuffer.length);
      const initEndpoint =
        mode === 'direct_post'
          ? `${bases.tiktok}/v2/post/publish/video/init/`
          : `${bases.tiktok}/v2/post/publish/inbox/video/init/`;

      const captionWithTags = composeSafeNetworkCaption(
        ttPostCfg?.title?.trim() || caption,
        post.hashtags,
      ).slice(0, 2200);

      const initPayload: Record<string, unknown> = {
        source_info: {
          source: 'FILE_UPLOAD',
          video_size: mediaBuffer.length,
          chunk_size: chunkPlan.chunkSize,
          total_chunk_count: chunkPlan.totalChunkCount,
        },
      };

      if (mode === 'direct_post' && ttPostCfg) {
        initPayload.post_info = {
          title: captionWithTags,
          privacy_level: ttPostCfg.privacyLevel,
          disable_comment: Boolean(ttPostCfg.disableComment),
          disable_duet: Boolean(ttPostCfg.disableDuet),
          disable_stitch: Boolean(ttPostCfg.disableStitch),
          brand_content_toggle: Boolean(ttPostCfg.brandContentToggle),
          brand_organic_toggle: Boolean(ttPostCfg.brandOrganicToggle),
          is_aigc: Boolean(ttPostCfg.isAigc || post.aiGenerated),
        };
      }

      const initRes = await fetch(initEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify(initPayload),
      });
      const initParsed = await parseJsonSafe(initRes);
      const initErrObj = initParsed.json?.error as { code?: string; message?: string } | undefined;
      const initData = initParsed.json?.data as { publish_id?: string; upload_url?: string } | undefined;
      if (
        !initRes.ok ||
        (initErrObj?.code && initErrObj.code !== 'ok') ||
        !initData?.upload_url ||
        !initData?.publish_id
      ) {
        const err = extractApiError(initRes.status, initParsed, secrets);
        const code = initErrObj?.code && initErrObj.code !== 'ok' ? initErrObj.code : err.code;
        const msg = initErrObj?.message || err.message;
        return {
          ok: false,
          errorCode: code,
          error: `TikTok ${mode === 'direct_post' ? 'Direct Post' : 'rascunho'} init falhou (${code}): ${msg}`,
          errorHint:
            code === 'scope_not_authorized' || String(msg).toLowerCase().includes('scope')
              ? 'Autorize o escopo video.publish reconectando a conta TikTok em Contas.'
              : code === 'unaudited_client_can_only_post_to_private_accounts'
                ? 'App TikTok ainda em pré-auditoria: escolha "Somente eu (SELF_ONLY)" ou use conta privada no Sandbox.'
                : undefined,
          tiktokStatus: 'failed',
          tiktokMode: mode,
        };
      }

      const publishId = initData.publish_id;
      const uploadOut = await uploadBufferToTikTokInChunks(
        initData.upload_url,
        mediaBuffer,
        media.mimeType || 'video/mp4',
        chunkPlan,
        secrets,
      );
      if (!uploadOut.ok) {
        return {
          ok: false,
          errorCode: uploadOut.errorCode,
          error: uploadOut.error,
          tiktokStatus: 'failed',
          tiktokPublishId: publishId,
          tiktokMode: mode,
          tiktokPrivacyLevel: ttPostCfg?.privacyLevel,
        };
      }

      // Poll official Content Posting status endpoint
      const poll = await pollTikTokPublishStatus(accessToken, publishId, bases.tiktok, secrets);
      const cleanHandle = account.handle.replace(/^@/, '') || 'tiktok';
      const firstPublicId =
        Array.isArray(poll.publicPostIds) && poll.publicPostIds.length > 0
          ? String(poll.publicPostIds[0])
          : undefined;

      if (poll.status === 'FAILED') {
        return {
          ok: false,
          errorCode: poll.failReason || 'TIKTOK_PUBLISH_FAILED',
          error: `TikTok processamento falhou (${poll.failReason || 'FAILED'}).`,
          errorHint:
            poll.failReason === 'spam_risk_too_many_pending_share'
              ? 'Limite de envios pendentes atingido no TikTok. Publique/descarte rascunhos pendentes no app.'
              : poll.failReason === 'picture_size_check_failed' || poll.failReason === 'file_format_check_failed'
                ? 'Formato ou resolução recusados pelo TikTok. Use MP4 H.264 vertical 9:16.'
                : 'O arquivo original permanece seguro no Avatix Post para nova tentativa.',
          tiktokStatus: 'failed',
          tiktokPublishId: publishId,
          tiktokMode: mode,
          tiktokPrivacyLevel: ttPostCfg?.privacyLevel,
        };
      }

      if (mode === 'upload_draft' || poll.status === 'SEND_TO_USER_INBOX') {
        return {
          ok: true,
          externalPostId: publishId,
          publicUrl: `https://www.tiktok.com/@${cleanHandle}`,
          tiktokStatus: 'draft_sent',
          tiktokPublishId: publishId,
          tiktokMode: 'upload_draft',
          transcodeNotice: 'Rascunho enviado para a caixa de entrada do app TikTok para revisão e publicação final.',
        };
      }

      if (poll.status === 'PUBLISH_COMPLETE') {
        const isRestricted =
          ttPostCfg?.privacyLevel === 'SELF_ONLY' || !ttEnvConfig.auditApproved;
        const postUrl = firstPublicId
          ? `https://www.tiktok.com/@${cleanHandle}/video/${firstPublicId}`
          : `https://www.tiktok.com/@${cleanHandle}`;
        return {
          ok: true,
          externalPostId: firstPublicId || publishId,
          publicUrl: postUrl,
          tiktokStatus: isRestricted ? 'private_restricted' : 'published',
          tiktokPublishId: publishId,
          tiktokMode: 'direct_post',
          tiktokPrivacyLevel: ttPostCfg?.privacyLevel,
          ...(isRestricted
            ? {
                transcodeNotice:
                  ttPostCfg?.privacyLevel === 'SELF_ONLY'
                    ? 'Publicado como Privado / Somente eu (SELF_ONLY).'
                    : 'Enviado via Direct Post antes da auditoria TikTok — a visualização pode ficar restrita até a aprovação.',
              }
            : {}),
        };
      }

      // Still PROCESSING_UPLOAD / PROCESSING_DOWNLOAD after bounded polls
      return {
        ok: true,
        externalPostId: publishId,
        publicUrl: `https://www.tiktok.com/@${cleanHandle}`,
        tiktokStatus: 'publishing',
        tiktokPublishId: publishId,
        tiktokMode: mode,
        tiktokPrivacyLevel: ttPostCfg?.privacyLevel,
        transcodeNotice: `TikTok ainda processando o vídeo (publish_id: ${publishId}). Confira no app TikTok em instantes.`,
      };
    }

    return {
      ok: false,
      errorCode: 'PROVIDER_UNSUPPORTED',
      error: `Provedor ${account.provider} não suporta publicação direta.`,
    };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'NETWORK_EXCEPTION',
      error: sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 400),
    };
  }
}

const TIKTOK_CHUNK_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB per TikTok Content Posting API rules (5–64 MB)

export interface TikTokChunkPlan {
  chunkSize: number;
  totalChunkCount: number;
  totalSize: number;
}

export function computeTikTokChunkPlan(totalSize: number, preferredChunkSize = TIKTOK_CHUNK_SIZE_BYTES): TikTokChunkPlan {
  const safeTotal = Math.max(0, Math.floor(totalSize));
  if (safeTotal <= preferredChunkSize) {
    return {
      chunkSize: safeTotal,
      totalChunkCount: 1,
      totalSize: safeTotal,
    };
  }
  const chunkSize = Math.max(5 * 1024 * 1024, Math.min(64 * 1024 * 1024, preferredChunkSize));
  const totalChunkCount = Math.max(1, Math.floor(safeTotal / chunkSize));
  return {
    chunkSize,
    totalChunkCount,
    totalSize: safeTotal,
  };
}

export async function uploadBufferToTikTokInChunks(
  uploadUrl: string,
  mediaBuffer: Buffer,
  mimeType: string,
  plan: TikTokChunkPlan,
  secrets: Array<string | undefined> = [],
): Promise<{ ok: boolean; errorCode?: string; error?: string; chunksUploaded: number }> {
  const totalSize = mediaBuffer.length;
  let chunksUploaded = 0;

  for (let i = 0; i < plan.totalChunkCount; i += 1) {
    const start = i * plan.chunkSize;
    const isLast = i === plan.totalChunkCount - 1;
    const endExclusive = isLast ? totalSize : Math.min(totalSize, start + plan.chunkSize);
    const slice = mediaBuffer.subarray(start, endExclusive);
    const endInclusive = endExclusive - 1;

    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': mimeType || 'video/mp4',
        'Content-Range': `bytes ${start}-${endInclusive}/${totalSize}`,
        'Content-Length': String(slice.length),
      },
      body: new Uint8Array(slice),
    });

    if (!putRes.ok) {
      const putParsed = await parseJsonSafe(putRes);
      const err = extractApiError(putRes.status, putParsed, secrets);
      return {
        ok: false,
        errorCode: err.code,
        error: `TikTok upload falhou na parte ${i + 1}/${plan.totalChunkCount} (${err.code}): ${err.message}`,
        chunksUploaded,
      };
    }
    chunksUploaded += 1;
  }

  return { ok: true, chunksUploaded };
}

export interface TikTokPollOutcome {
  status: 'PUBLISH_COMPLETE' | 'SEND_TO_USER_INBOX' | 'PROCESSING_UPLOAD' | 'PROCESSING_DOWNLOAD' | 'FAILED' | 'UNKNOWN';
  failReason?: string;
  publicPostIds?: Array<string | number>;
  uploadedBytes?: number;
  attempts: number;
}

export async function pollTikTokPublishStatus(
  accessToken: string,
  publishId: string,
  tiktokApiBase?: string,
  secrets: Array<string | undefined> = [],
): Promise<TikTokPollOutcome> {
  const base = (tiktokApiBase || getApiBaseOverrides().tiktok).replace(/\/+$/, '');
  const rawDelay = Number(process.env.AVATIX_TIKTOK_POLL_DELAY_MS);
  const delayMs = Number.isFinite(rawDelay) && rawDelay >= 0 ? rawDelay : 1200;
  const maxAttempts = 6;
  let lastStatus: TikTokPollOutcome['status'] = 'PROCESSING_UPLOAD';
  let lastFailReason: string | undefined;
  let lastPublicIds: Array<string | number> | undefined;
  let lastUploadedBytes: number | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${base}/v2/post/publish/status/fetch/`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({ publish_id: publishId }),
        signal: AbortSignal.timeout(15_000),
      });
      const parsed = await parseJsonSafe(res);
      const dataNode = parsed.json?.data as
        | {
            status?: string;
            fail_reason?: string;
            publicaly_available_post_id?: Array<string | number>;
            uploaded_bytes?: number;
          }
        | undefined;
      const errNode = parsed.json?.error as { code?: string; message?: string } | undefined;

      if (!res.ok || (errNode?.code && errNode.code !== 'ok')) {
        lastFailReason = sanitizeSecretText(errNode?.message || errNode?.code || `HTTP_${res.status}`, secrets);
      } else if (dataNode?.status) {
        const rawStatus = String(dataNode.status).toUpperCase();
        if (
          rawStatus === 'PUBLISH_COMPLETE' ||
          rawStatus === 'SEND_TO_USER_INBOX' ||
          rawStatus === 'PROCESSING_UPLOAD' ||
          rawStatus === 'PROCESSING_DOWNLOAD' ||
          rawStatus === 'FAILED'
        ) {
          lastStatus = rawStatus;
        } else {
          lastStatus = 'UNKNOWN';
        }
        if (dataNode.fail_reason) lastFailReason = String(dataNode.fail_reason);
        if (Array.isArray(dataNode.publicaly_available_post_id)) {
          lastPublicIds = dataNode.publicaly_available_post_id;
        }
        if (typeof dataNode.uploaded_bytes === 'number') {
          lastUploadedBytes = dataNode.uploaded_bytes;
        }

        if (
          lastStatus === 'PUBLISH_COMPLETE' ||
          lastStatus === 'SEND_TO_USER_INBOX' ||
          lastStatus === 'FAILED'
        ) {
          return {
            status: lastStatus,
            failReason: lastFailReason,
            publicPostIds: lastPublicIds,
            uploadedBytes: lastUploadedBytes,
            attempts: attempt,
          };
        }
      }
    } catch {
      // transient network retry
    }

    if (attempt < maxAttempts && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return {
    status: lastStatus,
    failReason: lastFailReason,
    publicPostIds: lastPublicIds,
    uploadedBytes: lastUploadedBytes,
    attempts: maxAttempts,
  };
}

export async function fetchTikTokCreatorInfo(accessToken: string): Promise<
  | { ok: true; creatorInfo: TikTokCreatorInfo }
  | { ok: false; errorCode: string; error: string }
> {
  const bases = getApiBaseOverrides();
  const secrets = [accessToken];
  try {
    const res = await fetch(`${bases.tiktok}/v2/post/publish/creator_info/query/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15_000),
    });
    const parsed = await parseJsonSafe(res);
    const errNode = parsed.json?.error as { code?: string; message?: string } | undefined;
    const dataNode = parsed.json?.data as
      | {
          creator_avatar_url?: string;
          creator_username?: string;
          creator_nickname?: string;
          privacy_level_options?: unknown;
          comment_disabled?: boolean;
          duet_disabled?: boolean;
          stitch_disabled?: boolean;
          max_video_post_duration_sec?: number;
        }
      | undefined;

    if (!res.ok || (errNode?.code && errNode.code !== 'ok') || !dataNode) {
      const err = extractApiError(res.status, parsed, secrets);
      const code = errNode?.code && errNode.code !== 'ok' ? errNode.code : err.code;
      const msg = sanitizeSecretText(errNode?.message || err.message, secrets);
      return {
        ok: false,
        errorCode: code,
        error:
          code === 'scope_not_authorized'
            ? 'Escopo video.publish ainda não foi autorizado nesta conta TikTok. Clique em "Revincular" em Contas para habilitar Direct Post.'
            : `Não foi possível consultar opções da conta no TikTok (${code}): ${msg}`,
      };
    }

    const privacyLevelOptions = Array.isArray(dataNode.privacy_level_options)
      ? dataNode.privacy_level_options.map((v) => String(v)).filter(Boolean)
      : [];

    return {
      ok: true,
      creatorInfo: {
        creatorAvatarUrl: dataNode.creator_avatar_url ? String(dataNode.creator_avatar_url) : undefined,
        creatorUsername: dataNode.creator_username ? String(dataNode.creator_username).replace(/^@/, '') : undefined,
        creatorNickname: dataNode.creator_nickname ? String(dataNode.creator_nickname) : undefined,
        privacyLevelOptions,
        commentDisabled: Boolean(dataNode.comment_disabled),
        duetDisabled: Boolean(dataNode.duet_disabled),
        stitchDisabled: Boolean(dataNode.stitch_disabled),
        maxVideoPostDurationSec:
          typeof dataNode.max_video_post_duration_sec === 'number' && dataNode.max_video_post_duration_sec > 0
            ? dataNode.max_video_post_duration_sec
            : 600,
      },
    };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'NETWORK_EXCEPTION',
      error: sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 320),
    };
  }
}

const ALLOWED_FACEBOOK_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'fb.com',
  'www.fb.com',
]);

const RESERVED_FB_PATHS = new Set([
  'home',
  'login',
  'dialog',
  'sharer',
  'share',
  'watch',
  'groups',
  'events',
  'marketplace',
  'pages',
  'settings',
  'help',
  'privacy',
  'policies',
  'story.php',
  'permalink.php',
  'photo.php',
  'video.php',
]);

/**
 * Strictly parses a numeric Page ID or an official facebook.com / fb.com link.
 * NEVER performs any HTTP request to the user-supplied URL (prevents SSRF).
 */
export function parseManualMetaPageInput(rawInput: string): {
  ok: boolean;
  identifier?: string;
  kind?: 'id' | 'slug';
  error?: string;
} {
  const input = String(rawInput || '').trim();
  if (!input) {
    return { ok: false, error: 'Informe o ID numérico ou o link oficial da Página do Facebook.' };
  }
  if (input.length > 300) {
    return { ok: false, error: 'Entrada muito longa. Cole apenas o ID ou o link da Página.' };
  }

  // Plain numeric Page ID (digits only)
  if (/^\d{5,30}$/.test(input)) {
    return { ok: true, identifier: input, kind: 'id' };
  }

  // Plain username slug without slashes or protocol
  if (/^[A-Za-z0-9._-]{3,100}$/.test(input) && !input.includes('..')) {
    return { ok: true, identifier: input.replace(/^@/, ''), kind: 'slug' };
  }

  let parsedUrl: URL;
  try {
    const withProto = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    parsedUrl = new URL(withProto);
  } catch {
    return { ok: false, error: 'Formato inválido. Use o ID numérico ou um link https://www.facebook.com/...' };
  }

  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    return { ok: false, error: 'Use apenas link https:// do Facebook ou o ID numérico.' };
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (!ALLOWED_FACEBOOK_HOSTS.has(host)) {
    return {
      ok: false,
      error: 'Apenas links oficiais de facebook.com ou fb.com (ou o ID numérico da Página) são permitidos.',
    };
  }

  const idParam = parsedUrl.searchParams.get('id')?.trim();
  if (idParam && /^\d{5,30}$/.test(idParam)) {
    return { ok: true, identifier: idParam, kind: 'id' };
  }

  const segments = parsedUrl.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return { ok: false, error: 'O link informado não contém o identificador da Página.' };
  }

  // Support /pages/Nome-Da-Pagina/123456789012345 and /p/Nome-123456789012345/
  if (segments[0].toLowerCase() === 'pages') {
    const tail = segments[segments.length - 1];
    if (/^\d{5,30}$/.test(tail)) {
      return { ok: true, identifier: tail, kind: 'id' };
    }
    return { ok: false, error: 'Link de Página incompleto. Copie o endereço completo ou use o ID numérico.' };
  }

  if (segments[0].toLowerCase() === 'p' && segments[1]) {
    const matchDigits = segments[1].match(/(\d{8,30})$/);
    if (matchDigits) {
      return { ok: true, identifier: matchDigits[1], kind: 'id' };
    }
  }

  const first = segments[0];
  if (RESERVED_FB_PATHS.has(first.toLowerCase())) {
    return { ok: false, error: 'Esse link não aponta para uma Página do Facebook válida.' };
  }

  if (/^\d{5,30}$/.test(first)) {
    return { ok: true, identifier: first, kind: 'id' };
  }

  if (!/^[A-Za-z0-9._-]{2,100}$/.test(first)) {
    return { ok: false, error: 'Nome da Página inválido no link informado.' };
  }

  return { ok: true, identifier: first, kind: 'slug' };
}

export async function lookupManualMetaPageByInput(
  rawInput: string,
  candidateTokens: string[],
): Promise<{
  ok: boolean;
  page?: MetaAuthorizedPage;
  tokenUsed?: string;
  identifierMasked?: string;
  error?: string;
}> {
  const parsedInput = parseManualMetaPageInput(rawInput);
  if (!parsedInput.ok || !parsedInput.identifier) {
    return { ok: false, error: parsedInput.error || 'Entrada inválida.' };
  }
  const identifier = parsedInput.identifier;
  const identifierMasked = maskMetaTargetId(identifier);
  const tokens = Array.from(new Set(candidateTokens.map((t) => String(t || '').trim()).filter(Boolean)));
  if (tokens.length === 0) {
    return {
      ok: false,
      identifierMasked,
      error: 'Conecte primeiro sua conta Meta via OAuth para validar a Página com segurança.',
    };
  }

  const bases = getApiBaseOverrides();
  const secrets = [
    ...tokens,
    process.env.META_APP_SECRET,
    process.env.INSTAGRAM_APP_SECRET,
  ];
  const fieldCandidates = [
    META_PAGE_FIELDS_PRIMARY,
    META_PAGE_FIELDS_NO_IG,
    META_PAGE_FIELDS_BARE_WITH_TOKEN,
    META_PAGE_FIELDS_IDENTITY_IG,
    META_PAGE_FIELDS_IDENTITY_MIN,
  ];

  let lastError = 'Não foi possível validar esta Página na API oficial da Meta.';
  for (const token of tokens) {
    for (const fields of fieldCandidates) {
      try {
        const qs = new URLSearchParams({ fields, access_token: token });
        const res = await fetch(`${bases.graphFb}/${encodeURIComponent(identifier)}?${qs.toString()}`);
        const parsed = await parseJsonSafe(res);
        if (res.ok && parsed.json?.id) {
          const raw = parsed.json as RawMetaPageNode;
          const pageId = String(raw.id).trim();
          const hasDedicated = Boolean(raw.access_token && raw.access_token !== token);
          const rawIg = raw.instagram_business_account?.id
            ? raw.instagram_business_account
            : raw.connected_instagram_account?.id
              ? raw.connected_instagram_account
              : undefined;
          const page: MetaAuthorizedPage = {
            pageId,
            pageName: String(raw.name || 'Página do Facebook').trim().slice(0, 120),
            username: raw.username ? String(raw.username).replace(/^@/, '') : undefined,
            avatarUrl: raw.picture?.data?.url ? String(raw.picture.data.url) : undefined,
            source: 'manual_lookup',
            pageAccessToken: hasDedicated ? String(raw.access_token) : '',
            hasDedicatedPageToken: hasDedicated,
            pendingToken: !hasDedicated,
            instagramBusiness: rawIg?.id
              ? {
                  id: String(rawIg.id),
                  username: rawIg.username ? String(rawIg.username).replace(/^@/, '') : undefined,
                  name: rawIg.name ? String(rawIg.name).trim().slice(0, 120) : undefined,
                  avatarUrl: rawIg.profile_picture_url ? String(rawIg.profile_picture_url) : undefined,
                }
              : undefined,
          };
          return {
            ok: true,
            page,
            tokenUsed: token,
            identifierMasked: maskMetaTargetId(pageId),
          };
        }
        const err = extractApiError(res.status, parsed, secrets);
        lastError = `Meta (${err.code}): ${err.message}`;
        if (err.code === '190') break;
      } catch (err) {
        lastError = sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 260);
      }
    }
  }

  return {
    ok: false,
    identifierMasked,
    error: lastError,
  };
}

