import type { AccountType, MetaAuthorizedPageInfo, SocialProvider } from '../src/types.ts';
import { decryptString, signMediaDownloadToken } from './crypto.ts';
import { resolveRuntimeBaseUrl, type StoredAccount, type StoredMedia, type StoredPost } from './store.ts';

export interface MetaAuthorizedPage extends MetaAuthorizedPageInfo {
  pageAccessToken: string;
}

export interface FetchedAccountProfile {
  handle: string;
  displayName: string;
  externalId?: string;
  avatarUrl?: string;
  accountType?: AccountType;
  pageId?: string;
  pageAccessToken?: string;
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

interface RawMetaPageNode {
  id?: string;
  name?: string;
  username?: string;
  picture?: { data?: { url?: string } };
  access_token?: string;
  instagram_business_account?: {
    id?: string;
    username?: string;
    name?: string;
    profile_picture_url?: string;
  };
  connected_instagram_account?: {
    id?: string;
    username?: string;
    name?: string;
    profile_picture_url?: string;
  };
}

export async function fetchMetaAuthorizedPages(
  accessToken: string,
): Promise<{ pages: MetaAuthorizedPage[]; error?: string }> {
  const bases = getApiBaseOverrides();
  const secrets = [accessToken, process.env.META_APP_SECRET];
  const qs = new URLSearchParams({
    fields:
      'id,name,username,picture{url},access_token,instagram_business_account{id,username,name,profile_picture_url},connected_instagram_account{id,username,name,profile_picture_url}',
    limit: '100',
    access_token: accessToken,
  });

  const collected: MetaAuthorizedPage[] = [];
  let nextUrl: string | undefined = `${bases.graphFb}/me/accounts?${qs.toString()}`;
  let pageLoops = 0;

  while (nextUrl && pageLoops < 5) {
    pageLoops += 1;
    const res = await fetch(nextUrl);
    const parsed = await parseJsonSafe(res);
    if (!res.ok || !parsed.json) {
      const err = extractApiError(res.status, parsed, secrets);
      return { pages: collected, error: `${err.code}: ${err.message}` };
    }
    const rawList = Array.isArray(parsed.json.data) ? (parsed.json.data as RawMetaPageNode[]) : [];
    for (const p of rawList) {
      if (!p.id) continue;
      const ig = p.instagram_business_account?.id
        ? p.instagram_business_account
        : p.connected_instagram_account?.id
          ? p.connected_instagram_account
          : undefined;
      collected.push({
        pageId: String(p.id),
        pageName: (p.name || 'Página do Facebook').trim().slice(0, 120),
        username: p.username ? String(p.username).replace(/^@/, '') : undefined,
        avatarUrl: p.picture?.data?.url ? String(p.picture.data.url) : undefined,
        pageAccessToken: p.access_token ? String(p.access_token) : accessToken,
        instagramBusiness: ig?.id
          ? {
              id: String(ig.id),
              username: ig.username ? String(ig.username).replace(/^@/, '') : undefined,
              name: ig.name ? String(ig.name).trim().slice(0, 120) : undefined,
              avatarUrl: ig.profile_picture_url ? String(ig.profile_picture_url) : undefined,
            }
          : undefined,
      });
    }
    const paging = parsed.json.paging as { next?: string } | undefined;
    nextUrl = typeof paging?.next === 'string' && paging.next.startsWith('https://') ? paging.next : undefined;
  }

  return { pages: collected };
}

export async function fetchAccountProfile(
  provider: SocialProvider,
  accessToken: string,
  options?: { preferredPageId?: string },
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
      const metaPages = await fetchMetaAuthorizedPages(accessToken);
      const pagesWithIg = metaPages.pages.filter((p) => Boolean(p.instagramBusiness?.id));
      const matchedPage =
        (options?.preferredPageId
          ? pagesWithIg.find((p) => p.pageId === options.preferredPageId)
          : undefined) || pagesWithIg[0];

      if (matchedPage?.instagramBusiness) {
        const ig = matchedPage.instagramBusiness;
        const handle = ig.username
          ? `@${ig.username}`
          : ig.name || matchedPage.pageName || 'Instagram';
        const displayName = (ig.name || ig.username || matchedPage.pageName || 'Instagram').trim().slice(0, 120);
        return {
          handle: handle.slice(0, 100),
          displayName,
          externalId: ig.id,
          avatarUrl: ig.avatarUrl || matchedPage.avatarUrl,
          accountType: 'business',
          pageId: matchedPage.pageId,
          pageAccessToken: matchedPage.pageAccessToken,
          availablePagesCount: metaPages.pages.length,
        };
      }

      // Fallback 1: Official Instagram Graph /me (when authenticated directly with IG User token)
      const igMeQs = new URLSearchParams({
        fields: 'user_id,id,username,name,profile_picture_url',
        access_token: accessToken,
      });
      const igMeRes = await fetch(`${bases.graphIg}/me?${igMeQs.toString()}`);
      const igMeParsed = await parseJsonSafe(igMeRes);
      if (igMeRes.ok && igMeParsed.json && (igMeParsed.json.user_id || igMeParsed.json.id)) {
        const ig = igMeParsed.json as {
          user_id?: string;
          id?: string;
          username?: string;
          name?: string;
          profile_picture_url?: string;
        };
        const igId = String(ig.user_id || ig.id);
        const handle = ig.username ? `@${String(ig.username).replace(/^@/, '')}` : ig.name || 'Instagram';
        return {
          handle: handle.slice(0, 100),
          displayName: (ig.name || handle).slice(0, 120),
          externalId: igId,
          avatarUrl: ig.profile_picture_url ? String(ig.profile_picture_url) : undefined,
          accountType: 'business',
          availablePagesCount: metaPages.pages.length,
        };
      }

      // Never store a Facebook personal user ID as Instagram externalId!
      const meQs = new URLSearchParams({
        fields: 'name,picture{url}',
        access_token: accessToken,
      });
      const meRes = await fetch(`${bases.graphFb}/me?${meQs.toString()}`);
      const meParsed = await parseJsonSafe(meRes);
      const errDetail = metaPages.error
        ? `Erro ao buscar Páginas da Meta: ${metaPages.error}`
        : metaPages.pages.length === 0
          ? 'Nenhuma Página do Facebook autorizada no login da Meta. Clique em "Reconectar escolhendo Página", marque a Página conectada ao seu Instagram e conceda pages_show_list.'
          : `Página(s) autorizada(s) (${metaPages.pages.map((p) => p.pageName).join(', ')}), mas nenhuma retornou conta Instagram Profissional vinculada. Conecte seu @ do Instagram à Página no Meta Central de Contas e clique em "Atualizar conta".`;

      if (meRes.ok && meParsed.json) {
        const me = meParsed.json as { name?: string; picture?: { data?: { url?: string } } };
        return {
          handle: 'Instagram sem vínculo de Página',
          displayName: (me.name || 'Instagram Profissional').slice(0, 120),
          externalId: undefined,
          pageId: undefined,
          avatarUrl: me.picture?.data?.url ? String(me.picture.data.url) : undefined,
          accountType: 'business',
          profileFetchError: errDetail,
          availablePagesCount: metaPages.pages.length,
        };
      }

      return {
        handle: 'Instagram sem vínculo',
        displayName: 'Instagram Profissional',
        externalId: undefined,
        pageId: undefined,
        accountType: 'business',
        profileFetchError: errDetail,
        availablePagesCount: metaPages.pages.length,
      };
    }

    if (provider === 'facebook') {
      const metaPages = await fetchMetaAuthorizedPages(accessToken);
      if (metaPages.pages.length > 0) {
        const page =
          (options?.preferredPageId
            ? metaPages.pages.find((p) => p.pageId === options.preferredPageId)
            : undefined) || metaPages.pages[0];
        const handle = page.username ? `@${page.username}` : page.pageName;
        return {
          handle: handle.slice(0, 100),
          displayName: page.pageName,
          externalId: page.pageId,
          pageId: page.pageId,
          pageAccessToken: page.pageAccessToken,
          avatarUrl: page.avatarUrl,
          accountType: 'page',
          availablePagesCount: metaPages.pages.length,
        };
      }

      const meQs = new URLSearchParams({
        fields: 'name,picture{url}',
        access_token: accessToken,
      });
      const meRes = await fetch(`${bases.graphFb}/me?${meQs.toString()}`);
      const meParsed = await parseJsonSafe(meRes);
      const pageWarn = metaPages.error
        ? `Erro ao listar Páginas Facebook: ${metaPages.error}`
        : 'Nenhuma Página do Facebook autorizada no login da Meta. Clique em "Reconectar escolhendo Página", selecione sua Página na tela da Meta e permita pages_show_list e pages_manage_posts.';

      if (meRes.ok && meParsed.json) {
        const me = meParsed.json as { name?: string; picture?: { data?: { url?: string } } };
        return {
          handle: 'Sem Página selecionada',
          displayName: (me.name || 'Perfil Facebook').slice(0, 120),
          externalId: undefined,
          pageId: undefined,
          avatarUrl: me.picture?.data?.url ? String(me.picture.data.url) : undefined,
          accountType: 'personal',
          profileFetchError: pageWarn,
          availablePagesCount: 0,
        };
      }

      return {
        handle: 'Sem Página selecionada',
        displayName: 'Página do Facebook',
        externalId: undefined,
        pageId: undefined,
        accountType: 'page',
        profileFetchError: pageWarn,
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
        const refreshed = await fetchAccountProfile('facebook', accessToken);
        if (refreshed.pageId && refreshed.pageAccessToken) {
          pageId = refreshed.pageId;
          tokenToUse = refreshed.pageAccessToken;
          account.pageId = refreshed.pageId;
          account.accountType = 'page';
          account.displayName = refreshed.displayName;
          account.handle = refreshed.handle;
          account.avatarUrl = refreshed.avatarUrl;
        }
      }
      if (!pageId) {
        return {
          ok: false,
          errorCode: 'FACEBOOK_PAGE_REQUIRED',
          error:
            'Nenhuma Página do Facebook autorizada encontrada para publicar (pages_manage_posts exige uma Página do Facebook, não perfil pessoal).',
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
      let igUserId = account.externalId || '';
      // Never blindly trust a legacy externalId that has no linked Facebook Page unless verified via IG Login
      if (!igUserId || !account.pageId) {
        const refreshed = await fetchAccountProfile('instagram', accessToken, {
          preferredPageId: account.pageId,
        });
        if (refreshed.externalId) {
          igUserId = refreshed.externalId;
          account.externalId = refreshed.externalId;
          account.pageId = refreshed.pageId;
          account.displayName = refreshed.displayName;
          account.handle = refreshed.handle;
          account.avatarUrl = refreshed.avatarUrl;
          account.profileFetchError = undefined;
        } else if (!account.pageId) {
          igUserId = '';
          account.externalId = undefined;
          account.profileFetchError = refreshed.profileFetchError;
        }
      }
      if (!igUserId) {
        return {
          ok: false,
          errorCode: 'INSTAGRAM_BUSINESS_NOT_FOUND',
          error:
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
