import crypto from 'node:crypto';
import type { Request } from 'express';
import type { MetaDiscoveryDiagnostic, SocialProvider } from '../src/types.ts';
import { fetchAccountProfile, type FetchedAccountProfile, type MetaAuthorizedPage } from './socialApi.ts';
import { getEffectiveTikTokConfig } from './store.ts';

export type OAuthPurpose = SocialProvider | 'google_login';

type MetaAuthFlow = 'facebook_oauth_classic' | 'facebook_login_business_config' | 'instagram_login' | 'unknown';

interface OAuthStateEntry {
  userId: string;
  provider: OAuthPurpose;
  nonceHash: string;
  codeVerifier: string;
  redirectUri: string;
  firebaseIdToken?: string;
  metaAuthFlow?: MetaAuthFlow;
  usedConfigId?: string;
  connectIntent?: 'new' | 'reconnect';
  reconnectAccountId?: string;
  expiresAt: number;
}

export interface MetaSelectionSession {
  token: string;
  userId: string;
  provider: 'facebook' | 'instagram';
  encryptedAccessToken: string;
  encryptedRefreshToken: string;
  tokenExpiresAt: string;
  pages: MetaAuthorizedPage[];
  diagnostic: MetaDiscoveryDiagnostic;
  alreadyLinkedOnly?: boolean;
  message?: string;
  expiresAt: number;
}

export interface ManualMetaPreviewSession {
  token: string;
  userId: string;
  page: MetaAuthorizedPage;
  encryptedUserToken: string;
  encryptedRefreshToken: string;
  tokenExpiresAt: string;
  sourceInputMasked: string;
  expiresAt: number;
}

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_STATE_ENTRIES = 500;

const globalRef = globalThis as unknown as {
  __avatixOauthStates?: Map<string, OAuthStateEntry>;
  __avatixMetaSelections?: Map<string, MetaSelectionSession>;
  __avatixMetaManualPreviews?: Map<string, ManualMetaPreviewSession>;
};

function getSelectionStore(): Map<string, MetaSelectionSession> {
  if (!globalRef.__avatixMetaSelections) {
    globalRef.__avatixMetaSelections = new Map<string, MetaSelectionSession>();
  }
  return globalRef.__avatixMetaSelections;
}

export function createMetaSelectionSession(
  data: Omit<MetaSelectionSession, 'token' | 'expiresAt'>,
): MetaSelectionSession {
  const store = getSelectionStore();
  const now = Date.now();
  for (const [k, v] of store.entries()) {
    if (v.expiresAt <= now) store.delete(k);
  }
  if (store.size >= 200) {
    const first = store.keys().next().value;
    if (first) store.delete(first);
  }
  const token = crypto.randomBytes(18).toString('base64url');
  const session: MetaSelectionSession = {
    ...data,
    token,
    expiresAt: now + STATE_TTL_MS,
  };
  store.set(token, session);
  return session;
}

export function getMetaSelectionSession(token: string, userId: string): MetaSelectionSession | null {
  const store = getSelectionStore();
  const session = store.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    store.delete(token);
    return null;
  }
  if (session.userId !== userId) return null;
  return session;
}

export function deleteMetaSelectionSession(token: string): void {
  getSelectionStore().delete(token);
}

function getManualPreviewStore(): Map<string, ManualMetaPreviewSession> {
  if (!globalRef.__avatixMetaManualPreviews) {
    globalRef.__avatixMetaManualPreviews = new Map<string, ManualMetaPreviewSession>();
  }
  return globalRef.__avatixMetaManualPreviews;
}

export function createManualMetaPreviewSession(
  data: Omit<ManualMetaPreviewSession, 'token' | 'expiresAt'>,
): ManualMetaPreviewSession {
  const store = getManualPreviewStore();
  const now = Date.now();
  for (const [k, v] of store.entries()) {
    if (v.expiresAt <= now) store.delete(k);
  }
  if (store.size >= 200) {
    const first = store.keys().next().value;
    if (first) store.delete(first);
  }
  const token = crypto.randomBytes(18).toString('base64url');
  const session: ManualMetaPreviewSession = {
    ...data,
    token,
    expiresAt: now + STATE_TTL_MS,
  };
  store.set(token, session);
  return session;
}

export function getManualMetaPreviewSession(token: string, userId: string): ManualMetaPreviewSession | null {
  const store = getManualPreviewStore();
  const session = store.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    store.delete(token);
    return null;
  }
  if (session.userId !== userId) return null;
  return session;
}

export function deleteManualMetaPreviewSession(token: string): void {
  getManualPreviewStore().delete(token);
}

function getStateStore(): Map<string, OAuthStateEntry> {
  if (!globalRef.__avatixOauthStates) {
    globalRef.__avatixOauthStates = new Map<string, OAuthStateEntry>();
  }
  return globalRef.__avatixOauthStates;
}

function getMetaOAuthBases() {
  return {
    graphFb: (process.env.AVATIX_FACEBOOK_GRAPH_BASE || 'https://graph.facebook.com/v21.0').replace(/\/+$/, ''),
    graphIg: (process.env.AVATIX_INSTAGRAM_GRAPH_BASE || 'https://graph.instagram.com').replace(/\/+$/, ''),
    igApi: (process.env.AVATIX_INSTAGRAM_API_BASE || 'https://api.instagram.com').replace(/\/+$/, ''),
  };
}

export function getMetaConfigId(provider: SocialProvider): string {
  if (provider === 'facebook') {
    return (
      process.env.META_FACEBOOK_LOGIN_CONFIG_ID?.trim() ||
      process.env.META_LOGIN_CONFIG_ID?.trim() ||
      ''
    );
  }
  if (provider === 'instagram') {
    return (
      process.env.META_INSTAGRAM_LOGIN_CONFIG_ID?.trim() ||
      process.env.META_LOGIN_CONFIG_ID?.trim() ||
      ''
    );
  }
  return '';
}

export function shouldUseInstagramDirectLogin(): boolean {
  const igId = process.env.INSTAGRAM_APP_ID?.trim();
  const igSecret = process.env.INSTAGRAM_APP_SECRET?.trim();
  if (!igId || !igSecret) return false;
  if (process.env.INSTAGRAM_USE_IG_LOGIN?.trim().toLowerCase() === 'true') return true;
  const metaConfigured = Boolean(process.env.META_APP_ID?.trim() && process.env.META_APP_SECRET?.trim());
  return !metaConfigured;
}

export function getAppBaseUrl(req?: Request): string {
  if (req) {
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim();
    if (rawHost) {
      const isLocal = rawHost.startsWith('localhost') || rawHost.startsWith('127.0.0.1');
      const proto = isLocal
        ? 'http'
        : String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
            .split(',')[0]
            .trim();
      return `${proto}://${rawHost}`.replace(/\/+$/, '');
    }
  }
  const configured = process.env.APP_URL?.trim();
  if (configured && configured !== 'MY_APP_URL') {
    return configured.replace(/\/+$/, '');
  }
  return 'https://post.avatix.com.br';
}

export function getCallbackUrl(provider?: OAuthPurpose, req?: Request): string {
  const baseUrl = getAppBaseUrl(req);
  if (provider === 'tiktok') {
    const customTiktokRedirect = process.env.TIKTOK_REDIRECT_URI?.trim();
    if (customTiktokRedirect) return customTiktokRedirect;
    return `${baseUrl}/api/auth/tiktok/callback`;
  }
  if (provider === 'instagram' && shouldUseInstagramDirectLogin()) {
    const customIgRedirect = process.env.INSTAGRAM_LOGIN_REDIRECT_URI?.trim();
    if (customIgRedirect) return customIgRedirect;
    return `${baseUrl}/auth/callback`;
  }
  if (provider === 'google_login') {
    const customGoogleRedirect = process.env.GOOGLE_LOGIN_REDIRECT_URI?.trim();
    if (customGoogleRedirect) return customGoogleRedirect;
    return `${baseUrl}/auth/callback`;
  }
  return `${baseUrl}/auth/callback`;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function getProviderEnv(provider: OAuthPurpose): {
  configured: boolean;
  clientId: string;
  clientSecret: string;
} {
  if (provider === 'instagram' && shouldUseInstagramDirectLogin()) {
    const clientId = process.env.INSTAGRAM_APP_ID?.trim() || '';
    const clientSecret = process.env.INSTAGRAM_APP_SECRET?.trim() || '';
    return { configured: Boolean(clientId && clientSecret), clientId, clientSecret };
  }
  if (provider === 'instagram' || provider === 'facebook') {
    const clientId = process.env.META_APP_ID?.trim() || '';
    const clientSecret = process.env.META_APP_SECRET?.trim() || '';
    return { configured: Boolean(clientId && clientSecret), clientId, clientSecret };
  }
  if (provider === 'threads') {
    const clientId = process.env.THREADS_APP_ID?.trim() || '';
    const clientSecret = process.env.THREADS_APP_SECRET?.trim() || '';
    return { configured: Boolean(clientId && clientSecret), clientId, clientSecret };
  }
  if (provider === 'tiktok') {
    const clientId = process.env.TIKTOK_CLIENT_KEY?.trim() || '';
    const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim() || '';
    return { configured: Boolean(clientId && clientSecret), clientId, clientSecret };
  }
  if (provider === 'youtube' || provider === 'google_drive' || provider === 'google_login') {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
    return { configured: Boolean(clientId && clientSecret), clientId, clientSecret };
  }
  const clientId = process.env.LINKEDIN_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET?.trim() || '';
  return { configured: Boolean(clientId && clientSecret), clientId, clientSecret };
}

export function buildAuthorizationUrl(params: {
  provider: OAuthPurpose;
  userId: string;
  firebaseIdToken?: string;
  rerequest?: boolean;
  includeBusiness?: boolean;
  connectIntent?: 'new' | 'reconnect';
  reconnectAccountId?: string;
  req?: Request;
}): { configured: boolean; url?: string; nonce?: string; redirectUri: string; reason?: string } {
  const env = getProviderEnv(params.provider);
  const redirectUri = getCallbackUrl(params.provider, params.req);

  if (!env.configured) {
    return {
      configured: false,
      redirectUri,
      reason:
        params.provider === 'google_login'
          ? 'Entrar com Google exige GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET configurados no servidor.'
          : params.provider === 'threads'
            ? 'Threads usa ID próprio da Meta (THREADS_APP_ID e THREADS_APP_SECRET, separado do META_APP_ID). Adicione nos Secrets para OAuth real ou use o modo demonstração.'
            : 'Credenciais OAuth de produção ainda não configuradas neste servidor (aprovação externa pendente). Use o modo demonstração sinalizado para testar.',
    };
  }

  const store = getStateStore();
  const now = Date.now();
  for (const [k, v] of store.entries()) {
    if (v.expiresAt <= now) store.delete(k);
  }
  if (store.size >= MAX_STATE_ENTRIES) {
    const firstKey = store.keys().next().value;
    if (firstKey) store.delete(firstKey);
  }

  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const pkce = createPkcePair();

  let metaAuthFlow: MetaAuthFlow | undefined;
  let usedConfigId: string | undefined;

  if (params.provider === 'instagram' && shouldUseInstagramDirectLogin()) {
    metaAuthFlow = 'instagram_login';
  } else if (params.provider === 'instagram' || params.provider === 'facebook') {
    const cfgId = getMetaConfigId(params.provider);
    if (cfgId) {
      metaAuthFlow = 'facebook_login_business_config';
      usedConfigId = cfgId;
    } else {
      metaAuthFlow = 'facebook_oauth_classic';
    }
  }

  store.set(state, {
    userId: params.userId,
    provider: params.provider,
    nonceHash: sha256Hex(nonce),
    codeVerifier: pkce.verifier,
    redirectUri,
    firebaseIdToken: params.firebaseIdToken,
    metaAuthFlow,
    usedConfigId,
    connectIntent: params.connectIntent,
    reconnectAccountId: params.reconnectAccountId,
    expiresAt: now + STATE_TTL_MS,
  });

  let url = '';
  if (params.provider === 'instagram' && metaAuthFlow === 'instagram_login') {
    const qs = new URLSearchParams({
      client_id: env.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'instagram_business_basic,instagram_business_content_publish',
      state,
    });
    url = `https://www.instagram.com/oauth/authorize?${qs.toString()}`;
  } else if (params.provider === 'instagram' || params.provider === 'facebook') {
    const includeBusiness =
      Boolean(params.includeBusiness) ||
      process.env.META_INCLUDE_BUSINESS_MANAGEMENT?.trim().toLowerCase() === 'true';

    const baseScopes =
      params.provider === 'instagram'
        ? ['instagram_basic', 'instagram_content_publish', 'pages_show_list', 'pages_read_engagement']
        : ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement'];
    if (includeBusiness) {
      baseScopes.push('business_management');
    }

    const qs = new URLSearchParams({
      client_id: env.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      return_scopes: 'true',
      state,
      ...(params.rerequest || params.includeBusiness || params.connectIntent === 'new'
        ? { auth_type: 'rerequest' }
        : {}),
    });

    if (usedConfigId) {
      qs.set('config_id', usedConfigId);
      qs.set('override_default_response_type', 'true');
      if (process.env.META_SEND_SCOPE_WITH_CONFIG_ID?.trim().toLowerCase() === 'true') {
        qs.set('scope', baseScopes.join(','));
      }
    } else {
      qs.set('scope', baseScopes.join(','));
    }

    url = `https://www.facebook.com/v21.0/dialog/oauth?${qs.toString()}`;
  } else if (params.provider === 'threads') {
    const qs = new URLSearchParams({
      client_id: env.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'threads_basic,threads_content_publish',
      state,
    });
    url = `https://www.threads.com/oauth/authorize?${qs.toString()}`;
  } else if (params.provider === 'tiktok') {
    const ttConfig = getEffectiveTikTokConfig(redirectUri);
    const qs = new URLSearchParams({
      client_key: env.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: ttConfig.requestedScopes.join(','),
      state,
    });
    url = `https://www.tiktok.com/v2/auth/authorize/?${qs.toString()}`;
  } else if (params.provider === 'google_login') {
    const qs = new URLSearchParams({
      client_id: env.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      prompt: 'select_account',
      state,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
    });
    url = `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`;
  } else if (params.provider === 'youtube' || params.provider === 'google_drive') {
    const scope =
      params.provider === 'youtube'
        ? 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly'
        : 'https://www.googleapis.com/auth/drive.readonly';
    const qs = new URLSearchParams({
      client_id: env.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      scope,
      state,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
    });
    url = `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`;
  } else {
    const qs = new URLSearchParams({
      client_id: env.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid profile email w_member_social',
      state,
    });
    url = `https://www.linkedin.com/oauth/v2/authorization?${qs.toString()}`;
  }

  return { configured: true, url, nonce, redirectUri };
}

export function consumeOAuthState(
  state: string,
  nonceCookie: string,
): OAuthStateEntry | null {
  const store = getStateStore();
  const entry = store.get(state);
  store.delete(state);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  if (!nonceCookie) return null;
  const expected = Buffer.from(entry.nonceHash, 'utf8');
  const provided = Buffer.from(sha256Hex(nonceCookie), 'utf8');
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
    return null;
  }
  return entry;
}

export async function exchangeGoogleLoginCode(params: {
  code: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<{ email: string; name: string; sub: string }> {
  const env = getProviderEnv('google_login');
  if (!env.configured) {
    throw new Error('Credenciais GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET não configuradas.');
  }

  const body = new URLSearchParams({
    client_id: env.clientId,
    client_secret: env.clientSecret,
    code: params.code,
    grant_type: 'authorization_code',
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    error_description?: string;
    error?: string;
  };
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || tokenData.error || 'Falha ao autenticar com o Google.');
  }

  const userRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  const profile = (await userRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };
  if (!userRes.ok || !profile.email || !profile.email_verified) {
    throw new Error('Conta Google sem e-mail verificado.');
  }

  return {
    sub: profile.sub || profile.email,
    email: profile.email.trim().toLowerCase(),
    name: (profile.name || profile.email.split('@')[0] || 'Usuário Google').trim().slice(0, 80),
  };
}

export async function exchangeCodeForTokens(params: {
  provider: SocialProvider;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  metaAuthFlow?: MetaAuthFlow;
  usedConfigId?: string;
  preferredPageId?: string;
  existingPageIds?: string[];
  connectIntent?: 'new' | 'reconnect';
  knownPageIds?: string[];
  knownIgIds?: string[];
}): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresInSec: number;
  profile: FetchedAccountProfile;
}> {
  const env = getProviderEnv(params.provider);
  if (!env.configured) {
    throw new Error('Credenciais OAuth não configuradas.');
  }

  const metaBases = getMetaOAuthBases();
  let accessToken = '';
  let refreshToken = '';
  let expiresInSec = 60 * 24 * 3600;
  let longLivedExchanged: boolean | undefined;
  let tiktokGrantedScopes: string[] | undefined;
  let tiktokOpenId: string | undefined;

  if (params.provider === 'instagram' && params.metaAuthFlow === 'instagram_login') {
    const body = new URLSearchParams({
      client_id: env.clientId,
      client_secret: env.clientSecret,
      grant_type: 'authorization_code',
      redirect_uri: params.redirectUri,
      code: params.code,
    });
    const res = await fetch(`${metaBases.igApi}/oauth/access_token`, { method: 'POST', body });
    const data = (await res.json()) as {
      access_token?: string;
      user_id?: string | number;
      error_message?: string;
    };
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_message || 'Falha ao trocar código do Instagram Login.');
    }
    accessToken = data.access_token;
    refreshToken = data.access_token;
    expiresInSec = 3600;
    longLivedExchanged = false;

    try {
      const longQs = new URLSearchParams({
        grant_type: 'ig_exchange_token',
        client_secret: env.clientSecret,
        access_token: accessToken,
      });
      const longRes = await fetch(`${metaBases.graphIg}/access_token?${longQs.toString()}`);
      const longData = (await longRes.json()) as { access_token?: string; expires_in?: number };
      if (longRes.ok && longData.access_token) {
        accessToken = longData.access_token;
        refreshToken = longData.access_token;
        expiresInSec = longData.expires_in || 60 * 24 * 3600;
        longLivedExchanged = true;
      }
    } catch {
      // Keep short-lived token if long-lived exchange fails
    }
  } else if (params.provider === 'instagram' || params.provider === 'facebook') {
    const qs = new URLSearchParams({
      client_id: env.clientId,
      client_secret: env.clientSecret,
      redirect_uri: params.redirectUri,
      code: params.code,
    });
    const res = await fetch(`${metaBases.graphFb}/oauth/access_token?${qs.toString()}`);
    const data = (await res.json()) as { access_token?: string; expires_in?: number; error?: { message?: string } };
    if (!res.ok || !data.access_token) {
      throw new Error(data.error?.message || 'Falha ao trocar código Meta.');
    }
    accessToken = data.access_token;
    refreshToken = data.access_token;
    expiresInSec = data.expires_in || 3600;
    longLivedExchanged = false;

    // Exchange immediately for long-lived 60-day user token BEFORE discovering Pages & IG
    try {
      const longQs = new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: env.clientId,
        client_secret: env.clientSecret,
        fb_exchange_token: accessToken,
      });
      const longRes = await fetch(`${metaBases.graphFb}/oauth/access_token?${longQs.toString()}`);
      const longData = (await longRes.json()) as { access_token?: string; expires_in?: number };
      if (longRes.ok && longData.access_token) {
        accessToken = longData.access_token;
        refreshToken = longData.access_token;
        expiresInSec = longData.expires_in || 60 * 24 * 3600;
        longLivedExchanged = true;
      }
    } catch {
      // Keep initial token safely if exchange temporarily failed
    }
  } else if (params.provider === 'threads') {
    const body = new URLSearchParams({
      client_id: env.clientId,
      client_secret: env.clientSecret,
      grant_type: 'authorization_code',
      redirect_uri: params.redirectUri,
      code: params.code,
    });
    const res = await fetch('https://graph.threads.net/oauth/access_token', { method: 'POST', body });
    const data = (await res.json()) as { access_token?: string; user_id?: string; error_message?: string };
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_message || 'Falha ao trocar código Threads.');
    }
    accessToken = data.access_token;
    refreshToken = data.access_token;
    expiresInSec = 60 * 24 * 3600;
  } else if (params.provider === 'tiktok') {
    const body = new URLSearchParams({
      client_key: env.clientId,
      client_secret: env.clientSecret,
      code: params.code,
      grant_type: 'authorization_code',
      redirect_uri: params.redirectUri,
    });
    const res = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      open_id?: string;
      scope?: string;
      error_description?: string;
      error?: string;
    };
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || data.error || 'Falha ao trocar código TikTok.');
    }
    accessToken = data.access_token;
    refreshToken = data.refresh_token || data.access_token;
    expiresInSec = data.expires_in || 86400;
    if (data.open_id) {
      tiktokOpenId = String(data.open_id).trim();
    }
    if (typeof data.scope === 'string' && data.scope.trim()) {
      tiktokGrantedScopes = data.scope
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  } else if (params.provider === 'youtube' || params.provider === 'google_drive') {
    const body = new URLSearchParams({
      client_id: env.clientId,
      client_secret: env.clientSecret,
      code: params.code,
      grant_type: 'authorization_code',
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    });
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error_description?: string;
    };
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || 'Falha ao trocar código Google.');
    }
    accessToken = data.access_token;
    refreshToken = data.refresh_token || data.access_token;
    expiresInSec = data.expires_in || 3600;
  } else {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: params.redirectUri,
      client_id: env.clientId,
      client_secret: env.clientSecret,
    });
    const res = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error_description?: string;
    };
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || 'Falha ao trocar código LinkedIn.');
    }
    accessToken = data.access_token;
    refreshToken = data.refresh_token || data.access_token;
    expiresInSec = data.expires_in || 60 * 24 * 3600;
  }

  const profile = await fetchAccountProfile(params.provider, accessToken, {
    preferredPageId: params.preferredPageId,
    existingPageIds: params.existingPageIds,
    connectIntent: params.connectIntent,
    knownPageIds: params.knownPageIds,
    knownIgIds: params.knownIgIds,
    authFlow: params.metaAuthFlow,
    usedConfigId: params.usedConfigId,
    longLivedExchanged,
  });
  if (params.provider === 'tiktok') {
    if (tiktokGrantedScopes && tiktokGrantedScopes.length > 0) {
      profile.metaPermissions = tiktokGrantedScopes;
    }
    if (!profile.externalId && tiktokOpenId) {
      profile.externalId = tiktokOpenId;
    }
  }
  return { accessToken, refreshToken, expiresInSec, profile };
}

export async function refreshProviderToken(params: {
  provider: SocialProvider;
  refreshToken: string;
  currentAccessToken: string;
  metaAuthFlow?: MetaAuthFlow;
}): Promise<{ accessToken: string; refreshToken: string; expiresInSec: number } | null> {
  const env = getProviderEnv(params.provider);
  if (!env.configured) return null;

  const metaBases = getMetaOAuthBases();

  try {
    if (params.provider === 'youtube' || params.provider === 'google_drive') {
      if (!params.refreshToken || params.refreshToken === params.currentAccessToken) return null;
      const body = new URLSearchParams({
        client_id: env.clientId,
        client_secret: env.clientSecret,
        refresh_token: params.refreshToken,
        grant_type: 'refresh_token',
      });
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const data = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!res.ok || !data.access_token) return null;
      return {
        accessToken: data.access_token,
        refreshToken: params.refreshToken,
        expiresInSec: data.expires_in || 3600,
      };
    }

    if (params.provider === 'tiktok') {
      if (!params.refreshToken || params.refreshToken === params.currentAccessToken) return null;
      const body = new URLSearchParams({
        client_key: env.clientId,
        client_secret: env.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: params.refreshToken,
      });
      const res = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (!res.ok || !data.access_token) return null;
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || params.refreshToken,
        expiresInSec: data.expires_in || 86400,
      };
    }

    if (params.provider === 'threads') {
      const qs = new URLSearchParams({
        grant_type: 'th_refresh_token',
        access_token: params.currentAccessToken,
      });
      const res = await fetch(`https://graph.threads.net/refresh_access_token?${qs.toString()}`);
      const data = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!res.ok || !data.access_token) return null;
      return {
        accessToken: data.access_token,
        refreshToken: data.access_token,
        expiresInSec: data.expires_in || 60 * 24 * 3600,
      };
    }

    if (params.provider === 'linkedin') {
      if (!params.refreshToken || params.refreshToken === params.currentAccessToken) return null;
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: params.refreshToken,
        client_id: env.clientId,
        client_secret: env.clientSecret,
      });
      const res = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (!res.ok || !data.access_token) return null;
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || params.refreshToken,
        expiresInSec: data.expires_in || 60 * 24 * 3600,
      };
    }

    if (params.provider === 'instagram' && params.metaAuthFlow === 'instagram_login') {
      const qs = new URLSearchParams({
        grant_type: 'ig_refresh_token',
        access_token: params.currentAccessToken,
      });
      const res = await fetch(`${metaBases.graphIg}/refresh_access_token?${qs.toString()}`);
      const data = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!res.ok || !data.access_token) return null;
      return {
        accessToken: data.access_token,
        refreshToken: data.access_token,
        expiresInSec: data.expires_in || 60 * 24 * 3600,
      };
    }

    // Instagram / Facebook long-lived token exchange
    const qs = new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: env.clientId,
      client_secret: env.clientSecret,
      fb_exchange_token: params.currentAccessToken,
    });
    const res = await fetch(`${metaBases.graphFb}/oauth/access_token?${qs.toString()}`);
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!res.ok || !data.access_token) return null;
    return {
      accessToken: data.access_token,
      refreshToken: data.access_token,
      expiresInSec: data.expires_in || 60 * 24 * 3600,
    };
  } catch {
    return null;
  }
}
