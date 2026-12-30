import type {
  AccountType,
  MetaAuthorizedPageInfo,
  MetaDiscoveryDiagnostic,
  MetaDiscoveryErrorCode,
  MetaGranularScopeDiagnostic,
  MetaRouteDiagnostic,
  SocialProvider,
} from '../src/types.ts';
import { decryptString, signMediaDownloadToken } from './crypto.ts';
import { resolveRuntimeBaseUrl, type StoredAccount, type StoredMedia, type StoredPost } from './store.ts';

export interface MetaAuthorizedPage extends MetaAuthorizedPageInfo {
  pageAccessToken: string;
  hasDedicatedPageToken?: boolean;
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

export function buildSignedMediaUrl(media: StoredMedia, baseUrl?: string): string {
  const cleanBase = resolveRuntimeBaseUrl(baseUrl);
  const { exp, sig } = signMediaDownloadToken(media.id, media.userId, 900);
  return `${cleanBase}/api/media/public/${encodeURIComponent(media.id)}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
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
  lastErrorText?: string;
}

function classifyMetaGraphError(code?: string, message?: string): {
  isExpired: boolean;
  isDevOrReview: boolean;
} {
  const c = String(code || '').trim();
  const m = String(message || '').toLowerCase();
  const isExpired =
    c === '190' ||
    m.includes('session has expired') ||
    m.includes('invalid oauth') ||
    m.includes('error validating access token');
  const isDevOrReview =
    c === '10' ||
    c === '200' ||
    m.includes('app not active') ||
    m.includes('app review') ||
    m.includes('development mode') ||
    m.includes('does not have capability') ||
    m.includes('requires app review');
  return { isExpired, isDevOrReview };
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
    lastErrorText,
  };
}

const META_PAGE_FIELDS =
  'id,name,username,picture{url},access_token,tasks,instagram_business_account{id,username,name,profile_picture_url},connected_instagram_account{id,username,name,profile_picture_url}';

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
    owned_page: 5,
    me_accounts: 4,
    page_token: 3,
    granular_target: 2,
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
    const hasDedicated = Boolean(p.access_token && p.access_token !== accessToken);
    const pageToken = p.access_token
      ? String(p.access_token)
      : existing?.pageAccessToken || accessToken;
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
      hasDedicatedPageToken: Boolean(existing?.hasDedicatedPageToken || hasDedicated),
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
    const META_PAGE_FIELDS_MIN =
      'id,name,username,access_token,instagram_business_account{id,username,name,profile_picture_url}';
    const META_PAGE_FIELDS_BARE = 'id,name,access_token';

    const enrichSinglePageById = async (
      pageId: string,
      source: NonNullable<MetaAuthorizedPageInfo['source']>,
    ): Promise<{ ok: boolean; error?: string; notPage?: boolean }> => {
      const candidates = [META_PAGE_FIELDS, META_PAGE_FIELDS_MIN, META_PAGE_FIELDS_BARE];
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
          return { ok: true };
        }
        const err = extractApiError(nodeRes.status, nodeParsed, secrets);
        const flags = classifyMetaGraphError(err.code, err.message);
        if (flags.isExpired) hasExpiredError = true;
        if (flags.isDevOrReview) hasDevOrReviewError = true;
        lastErr = `${err.code}: ${err.message}`;
        // If node isn't a Page (e.g. IGUser or Business), don't loop bare fields unless field ACL issue
        if (err.code === '100' && /nonexisting field/i.test(err.message)) {
          return { ok: false, error: lastErr, notPage: true };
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

      const firstAttempt = await tryFieldSet(META_PAGE_FIELDS);
      count = firstAttempt.count;
      routeError = firstAttempt.error;

      // Fallback when rich META_PAGE_FIELDS gets dropped or blocked on client/business pages
      if (count === 0) {
        const minAttempt = await tryFieldSet(META_PAGE_FIELDS_MIN);
        if (minAttempt.count > 0) {
          count = minAttempt.count;
          routeError = undefined;
          for (const p of Array.from(pageMap.values())) {
            if (!p.avatarUrl || !p.tasks) {
              await enrichSinglePageById(p.pageId, source);
            }
          }
        } else {
          const bareAttempt = await tryFieldSet(META_PAGE_FIELDS_BARE);
          if (bareAttempt.count > 0) {
            count = bareAttempt.count;
            routeError = undefined;
            for (const p of Array.from(pageMap.values())) {
              await enrichSinglePageById(p.pageId, source);
            }
          } else if (!routeError && minAttempt.error) {
            routeError = minAttempt.error;
          }
        }
      }

      return { count, error: routeError };
    };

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

    // Route 3: ALL granular_scopes target_ids from debug_token (not just hardcoded 5 scopes)
    const igScopeKeys = new Set([
      'instagram_basic',
      'instagram_content_publish',
      'instagram_manage_insights',
      'instagram_manage_comments',
      'instagram_business_basic',
      'instagram_business_content_publish',
    ]);
    const businessScopeKeys = new Set(['business_management', 'ads_management', 'ads_read']);

    const allPageOrAssetTargetIds = new Set<string>();
    const allIgTargetIds = new Set<string>();
    const allBusinessTargetIds = new Set<string>();

    for (const [scopeKey, ids] of tokenInfo.rawTargetIdsByScope.entries()) {
      for (const rawId of ids) {
        if (!rawId) continue;
        if (igScopeKeys.has(scopeKey)) {
          allIgTargetIds.add(rawId);
        } else if (businessScopeKeys.has(scopeKey)) {
          allBusinessTargetIds.add(rawId);
        } else {
          allPageOrAssetTargetIds.add(rawId);
        }
      }
    }

    // Inspect any Business IDs returned inside business_management granular target_ids even if /me/businesses was empty!
    for (const bizTargetId of Array.from(allBusinessTargetIds).slice(0, 15)) {
      await inspectBusinessPages(bizTargetId);
      // Could also be a Page ID in rare setups if not already a business
      if (!pageMap.has(bizTargetId)) {
        const probe = await enrichSinglePageById(bizTargetId, 'granular_target');
        if (probe.ok) granularFoundCountInc();
      }
    }

    const pageTargetIds = Array.from(allPageOrAssetTargetIds).slice(0, 35);
    const igTargetIds = Array.from(allIgTargetIds).slice(0, 35);

    let granularFound = 0;
    function granularFoundCountInc() {
      granularFound += 1;
    }
    let granularError: string | undefined;

    for (const targetId of pageTargetIds) {
      const existingPage = pageMap.get(targetId);
      const alreadyHasFull =
        Boolean(existingPage) &&
        Boolean(existingPage?.instagramBusiness?.id) &&
        Boolean(existingPage?.hasDedicatedPageToken);
      if (alreadyHasFull) {
        granularFound += 1;
        continue;
      }
      try {
        const outcome = await enrichSinglePageById(targetId, 'granular_target');
        if (outcome.ok) {
          granularFound += 1;
        } else if (outcome.error) {
          granularError = granularError || outcome.error;
        }
      } catch (err) {
        granularError =
          granularError ||
          sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 240);
      }
    }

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
        }
      } catch {
        // ignore optional IG target error if Page lookup already captured error
      }
    }

    routes.push({
      route: 'granular_scopes/{id}',
      count: granularFound,
      status:
        pageTargetIds.length === 0 && igTargetIds.length === 0 && allBusinessTargetIds.size === 0
          ? 'empty'
          : granularFound > 0
            ? 'ok'
            : granularError
              ? 'error'
              : 'empty',
      ...(granularError ? { error: granularError } : {}),
    });

    // Route 3b: Known Page IDs already stored on this user's Meta accounts (e.g., Instagram linked to client Page!)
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
          continue;
        }
        try {
          const outcome = await enrichSinglePageById(knownPageId, 'granular_target');
          if (outcome.ok) {
            knownFound += 1;
          } else if (outcome.error) {
            knownError = knownError || outcome.error;
          }
        } catch (err) {
          knownError =
            knownError ||
            sanitizeSecretText(err instanceof Error ? err.message : String(err), secrets).slice(0, 240);
        }
      }
      routes.push({
        route: 'known_accounts/{pageId}',
        count: knownFound,
        status: knownFound > 0 ? 'ok' : knownError ? 'error' : 'empty',
        ...(knownError && knownFound === 0 ? { error: knownError } : {}),
      });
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

  if (tokenInfo.isValid === false || hasExpiredError) {
    diagnosisCode = 'TOKEN_EXPIRED';
    recommendedAction = 'reconnect_oauth';
    diagnosisSummary =
      'Token da Meta expirado ou revogado (código 190). Clique em "Reconectar OAuth" para renovar.';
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
              ? `A Meta retornou apenas Página(s) já vinculada(s) (${alreadyLinkedNames}) e nenhuma nova Página. Use o seletor ou clique em "Incluir business_management" / "Autorizar outras Páginas na Meta".`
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

async function pollContainerUntilReady(
  url: string,
  secrets: Array<string | undefined>,
  maxAttempts = 8,
): Promise<{ ok: boolean; error?: string; code?: string }> {
  for (let i = 0; i < maxAttempts; i += 1) {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await fetch(url);
    const parsed = await parseJsonSafe(res);
    if (!res.ok || !parsed.json) {
      const err = extractApiError(res.status, parsed, secrets);
      return { ok: false, code: err.code, error: err.message };
    }
    const status = String(parsed.json.status_code || parsed.json.status || '').toUpperCase();
    if (status === 'FINISHED' || status === 'PUBLISHED' || !status) {
      return { ok: true };
    }
    if (status === 'ERROR' || status === 'EXPIRED') {
      return {
        ok: false,
        code: status,
        error: sanitizeSecretText(
          String(parsed.json.error_message || `Processamento da mídia falhou (${status}).`),
          secrets,
        ),
      };
    }
  }
  return { ok: true };
}

export async function publishToOfficialNetwork(params: {
  account: StoredAccount;
  post: StoredPost;
  media: StoredMedia;
  mediaBuffer: Buffer | null;
  caption: string;
  baseUrl?: string;
}): Promise<PublishNetworkOutput> {
  const { account, post, media, mediaBuffer, caption, baseUrl } = params;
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

  const finalCaption = [
    caption,
    post.hashtags.length > 0 ? post.hashtags.join(' ') : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .trim();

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

      const mediaUrl = buildSignedMediaUrl(media, baseUrl);
      const createBody = new URLSearchParams({
        access_token: accessToken,
        ...(finalCaption ? { caption: finalCaption } : {}),
        ...(media.mediaType === 'video'
          ? { media_type: 'REELS', video_url: mediaUrl }
          : { image_url: mediaUrl }),
      });

      const createRes = await fetch(`${bases.graphFb}/${encodeURIComponent(igUserId)}/media`, {
        method: 'POST',
        body: createBody,
      });
      const createParsed = await parseJsonSafe(createRes);
      const creationId = createParsed.json?.id ? String(createParsed.json.id) : '';
      if (!createRes.ok || !creationId) {
        const err = extractApiError(createRes.status, createParsed, secrets);
        if (err.code === '100' && err.message.includes('node type (User)')) {
          account.externalId = undefined;
          return {
            ok: false,
            errorCode: 'INSTAGRAM_BUSINESS_NOT_FOUND',
            error:
              'O ID armazenado pertencia ao usuário do Facebook, não à conta Instagram Profissional. Clique em "Reconectar escolhendo Página" para vincular o @ profissional.',
          };
        }
        return {
          ok: false,
          errorCode: err.code,
          error: `Instagram container falhou (${err.code}): ${err.message}`,
        };
      }

      if (media.mediaType === 'video') {
        const poll = await pollContainerUntilReady(
          `${bases.graphFb}/${encodeURIComponent(creationId)}?fields=status_code&access_token=${encodeURIComponent(accessToken)}`,
          secrets,
        );
        if (!poll.ok) {
          return { ok: false, errorCode: poll.code, error: `Instagram mídia: ${poll.error}` };
        }
      }

      const pubRes = await fetch(`${bases.graphFb}/${encodeURIComponent(igUserId)}/media_publish`, {
        method: 'POST',
        body: new URLSearchParams({ creation_id: creationId, access_token: accessToken }),
      });
      const pubParsed = await parseJsonSafe(pubRes);
      const publishedId = pubParsed.json?.id ? String(pubParsed.json.id) : '';
      if (!pubRes.ok || !publishedId) {
        const err = extractApiError(pubRes.status, pubParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `Instagram media_publish falhou (${err.code}): ${err.message}`,
        };
      }

      let permalink = '';
      try {
        const permRes = await fetch(
          `${bases.graphFb}/${encodeURIComponent(publishedId)}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`,
        );
        const permParsed = await parseJsonSafe(permRes);
        if (permRes.ok && permParsed.json?.permalink) {
          permalink = String(permParsed.json.permalink);
        }
      } catch {
        // ignore optional permalink lookup failure
      }

      const cleanHandle = account.handle.replace(/^@/, '') || 'instagram';
      return {
        ok: true,
        externalPostId: publishedId,
        publicUrl: permalink || `https://www.instagram.com/${cleanHandle}/`,
      };
    }

    // 5. Threads API (Container -> Publish via HTTPS signed media URL)
    if (account.provider === 'threads') {
      const threadsUserId = account.externalId || 'me';
      const mediaUrl = buildSignedMediaUrl(media, baseUrl);
      const createParams = new URLSearchParams({
        media_type: media.mediaType === 'video' ? 'VIDEO' : 'IMAGE',
        ...(media.mediaType === 'video' ? { video_url: mediaUrl } : { image_url: mediaUrl }),
        ...(finalCaption ? { text: finalCaption.slice(0, 500) } : {}),
        ...(post.aiGenerated ? { is_made_with_ai: 'true' } : {}),
        access_token: accessToken,
      });

      const createRes = await fetch(`${bases.threads}/${encodeURIComponent(threadsUserId)}/threads`, {
        method: 'POST',
        body: createParams,
      });
      const createParsed = await parseJsonSafe(createRes);
      const containerId = createParsed.json?.id ? String(createParsed.json.id) : '';
      if (!createRes.ok || !containerId) {
        const err = extractApiError(createRes.status, createParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `Threads container falhou (${err.code}): ${err.message}`,
        };
      }

      const poll = await pollContainerUntilReady(
        `${bases.threads}/${encodeURIComponent(containerId)}?fields=status,error_message&access_token=${encodeURIComponent(accessToken)}`,
        secrets,
        5,
      );
      if (!poll.ok) {
        return { ok: false, errorCode: poll.code, error: `Threads processamento falhou: ${poll.error}` };
      }

      const pubRes = await fetch(`${bases.threads}/${encodeURIComponent(threadsUserId)}/threads_publish`, {
        method: 'POST',
        body: new URLSearchParams({ creation_id: containerId, access_token: accessToken }),
      });
      const pubParsed = await parseJsonSafe(pubRes);
      const publishedId = pubParsed.json?.id ? String(pubParsed.json.id) : '';
      if (!pubRes.ok || !publishedId) {
        const err = extractApiError(pubRes.status, pubParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `Threads publish falhou (${err.code}): ${err.message}`,
        };
      }

      let permalink = '';
      try {
        const permRes = await fetch(
          `${bases.threads}/${encodeURIComponent(publishedId)}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`,
        );
        const permParsed = await parseJsonSafe(permRes);
        if (permRes.ok && permParsed.json?.permalink) {
          permalink = String(permParsed.json.permalink);
        }
      } catch {
        // ignore
      }

      const cleanHandle = account.handle.replace(/^@/, '') || 'threads';
      return {
        ok: true,
        externalPostId: publishedId,
        publicUrl: permalink || `https://www.threads.net/@${cleanHandle}/post/${publishedId}`,
      };
    }

    // 6. TikTok Content Posting API
    if (account.provider === 'tiktok') {
      if (media.mediaType !== 'video') {
        return {
          ok: false,
          errorCode: 'TIKTOK_VIDEO_REQUIRED',
          error: 'TikTok (escopo video.upload) exige arquivo de vídeo (.mp4/.mov/.webm).',
        };
      }
      if (!mediaBuffer) {
        return {
          ok: false,
          errorCode: 'MEDIA_MISSING',
          error: 'Arquivo de vídeo original não encontrado para envio ao TikTok.',
        };
      }

      const initRes = await fetch(`${bases.tiktok}/v2/post/publish/inbox/video/init/`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({
          source_info: {
            source: 'FILE_UPLOAD',
            video_size: mediaBuffer.length,
            chunk_size: mediaBuffer.length,
            total_chunk_count: 1,
          },
        }),
      });
      const initParsed = await parseJsonSafe(initRes);
      const initData = initParsed.json?.data as { publish_id?: string; upload_url?: string } | undefined;
      if (!initRes.ok || !initData?.upload_url || !initData?.publish_id) {
        const err = extractApiError(initRes.status, initParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `TikTok init falhou (${err.code}): ${err.message}`,
        };
      }

      const putRes = await fetch(initData.upload_url, {
        method: 'PUT',
        headers: {
          'Content-Type': media.mimeType || 'video/mp4',
          'Content-Range': `bytes 0-${mediaBuffer.length - 1}/${mediaBuffer.length}`,
          'Content-Length': String(mediaBuffer.length),
        },
        body: new Uint8Array(mediaBuffer),
      });
      if (!putRes.ok) {
        const putParsed = await parseJsonSafe(putRes);
        const err = extractApiError(putRes.status, putParsed, secrets);
        return {
          ok: false,
          errorCode: err.code,
          error: `TikTok upload falhou (${err.code}): ${err.message}`,
        };
      }

      const cleanHandle = account.handle.replace(/^@/, '') || 'tiktok';
      return {
        ok: true,
        externalPostId: initData.publish_id,
        publicUrl: `https://www.tiktok.com/@${cleanHandle}`,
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
