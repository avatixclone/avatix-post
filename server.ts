import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import multer from 'multer';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  PROVIDER_META,
  type AdminSnapshot,
  type DashboardSnapshot,
  type SocialProvider,
  type TikTokDirectPostConfig,
} from './src/types.ts';
import { validateAndNormalizeHashtags } from './src/lib/captionUtils.ts';
import {
  createDecryptedFileStream,
  decryptString,
  encryptBuffer,
  encryptFilesSequentiallyToFile,
  encryptString,
  hasPersistentKeys,
  hashPassword,
  newId,
  signSessionToken,
  timingSafeEqualString,
  verifyMediaDownloadToken,
  verifyPassword,
  verifySessionToken,
} from './server/crypto.ts';
import {
  cleanupStaleUploadSessions,
  computeUploadedChunkSummary,
  createChunkedUploadSession,
  deleteUploadSessionDir,
  finalizeChunkedUploadToMedia,
  getChunkFilePath,
  isValidUploadId,
  logUploadTechnicalEvent,
  mapNodeFsError,
  readUploadMeta,
  resolveSafeMimeType,
  streamRequestToChunkFile,
  validateVideoDurationServer,
  writeUploadMeta,
} from './server/chunkedUpload.ts';
import {
  cleanupExpiredDeliveryAssets,
  getPreparedDeliveryAsset,
  logMetaDeliveryEvent,
  prepareMetaDeliveryAsset,
} from './server/mediaDelivery.ts';
import {
  getSaoPauloDateAndHour,
  getSchedulerStatusSnapshot,
  isEmailAlertConfigured,
  loadDecryptedMediaBuffer,
  publishPostById,
  relinkAccountOnPosts,
  runDailyPermissionAlertCheck,
  runSchedulerTick,
  startScheduler,
  validateAccountPublishReadiness,
} from './server/publisher.ts';
import {
  MCP_TOOLS,
  generateMcpSecret,
  handleMcpGet,
  handleMcpJsonRpc,
  resolveMcpEndpointUrl,
} from './server/mcp.ts';
import {
  buildAuthorizationUrl,
  consumeOAuthState,
  createManualMetaPreviewSession,
  createMetaSelectionSession,
  deleteManualMetaPreviewSession,
  deleteMetaSelectionSession,
  exchangeCodeForTokens,
  exchangeGoogleLoginCode,
  getAppBaseUrl,
  getCallbackUrl,
  getManualMetaPreviewSession,
  getMetaSelectionSession,
  getProviderEnv,
  refreshProviderToken,
} from './server/oauth.ts';
import {
  fetchAccountProfile,
  fetchMetaAuthorizedPages,
  fetchTikTokCreatorInfo,
  getCachedSignedMedia,
  lookupManualMetaPageByInput,
  maskMetaTargetId,
} from './server/socialApi.ts';
import {
  ADMIN_EMAIL,
  APP_TIMEZONE,
  DATA_DIR,
  DEFAULT_FIRESTORE_ALERT_THRESHOLDS,
  MEDIA_DIR,
  THUMBS_DIR,
  UPLOADS_TMP_DIR,
  addAuditLog,
  applyLifetimeAdminPrivileges,
  computeStorageSummary,
  computeUploadLimits,
  computeUsageBreakdown,
  countPostsInMonth,
  countPostsThisMonth,
  getDb,
  getEffectiveTikTokConfig,
  getUserMediaDir,
  getUserPlan,
  getUserThumbsDir,
  isLifetimeAdminUser,
  rememberAppBaseUrl,
  resolvePlanMaxFileSizeMb,
  safeResolveInside,
  saveDb,
  toMonthKeyInSaoPaulo,
  toPublicAccount,
  toPublicMcpKey,
  toPublicMedia,
  toPublicPost,
  updateTikTokSettings,
  toPublicUser,
  type StoredAccount,
  type StoredHashtag,
  type StoredMcpKey,
  type StoredMedia,
  type StoredPost,
  type StoredUser,
} from './server/store.ts';
import { verifyFirebaseIdToken, type VerifiedFirebaseUser } from './server/firebaseAuth.ts';
import { getFirestoreUsageSnapshot } from './server/firestoreRest.ts';
import {
  cleanupMediaOriginalInFirestore,
  deleteAccountFromFirestore,
  deleteAllUserDataFromFirestore,
  deleteHashtagFromFirestore,
  deleteMediaFromFirestore,
  deletePostFromFirestore,
  ensureAndHydrateUserFromFirestore,
  ensureAndHydrateUserFromFirestoreWithMeta,
  persistAccountToFirestore,
  persistHashtagToFirestore,
  persistMcpKeyToFirestore,
  persistMediaToFirestore,
  persistPaymentToFirestore,
  persistPostToFirestore,
  syncUserProfileToFirestore,
  updateMediaOrderInFirestore,
} from './server/firestoreSync.ts';
import {
  activateAdsAddonAfterPayment,
  adjustCampaignBudgetWithConfirmation,
  buildAdsAdminOverview,
  buildAdsOverview,
  changeCampaignStatusWithConfirmation,
  createDraftCampaignFromPost,
  getAdsAddonConfig,
  grantAdsAccessByAdmin,
  resolveUserAdsAccess,
  setSelectedAdsAccounts,
  updateAdsAddonConfig,
} from './server/ads.ts';

const PORT = Number(process.env.PORT) || 3000;
const SESSION_COOKIE = 'avatix_session';
const ALLOWED_PROVIDERS: SocialProvider[] = [
  'instagram',
  'facebook',
  'threads',
  'tiktok',
  'youtube',
  'linkedin',
  'google_drive',
];
const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const ALLOWED_VIDEO_MIMES = ['video/mp4', 'video/quicktime', 'video/webm'];
const ALLOWED_MIMES = [...ALLOWED_IMAGE_MIMES, ...ALLOWED_VIDEO_MIMES];

interface AuthedRequest extends Request {
  user?: StoredUser;
  authSource?: 'bearer' | 'cookie';
  firebaseIdToken?: string;
  firebaseUser?: VerifiedFirebaseUser;
  quotaWarning?: string;
}

function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
  }
  return out;
}

function setSessionCookie(res: Response, token: string): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${72 * 3600}`,
  );
}

function clearSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`,
  );
}

function isSameOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (req.headers['x-requested-with'] === 'AvatixPost') return true;
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

async function extractUserAsync(
  req: AuthedRequest,
  forceFirestoreRefresh = false,
  allowManualRefresh = false,
): Promise<{
  user: StoredUser | null;
  source?: 'bearer' | 'cookie';
  firebaseIdToken?: string;
  firebaseUser?: VerifiedFirebaseUser;
  quotaWarning?: string;
}> {
  const authHeader = req.headers.authorization;
  const explicitFirebaseHeader = String(req.headers['x-firebase-id-token'] || '').trim();
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (bearerToken) {
    const claims = verifySessionToken(bearerToken);
    if (claims) {
      const found = getDb().users.find((u) => u.id === claims.uid) ?? null;
      return { user: found, source: 'bearer' };
    }
    const fbUser = await verifyFirebaseIdToken(bearerToken);
    if (fbUser) {
      let found = getDb().users.find((u) => u.id === fbUser.uid) ?? null;
      let quotaWarning: string | undefined;
      if (!found || forceFirestoreRefresh || allowManualRefresh) {
        const resMeta = await ensureAndHydrateUserFromFirestoreWithMeta(bearerToken, fbUser, {
          force: forceFirestoreRefresh,
          allowManualRefresh,
        });
        found = resMeta.user;
        quotaWarning = resMeta.quotaWarning;
      }
      return {
        user: found,
        source: 'bearer',
        firebaseIdToken: bearerToken,
        firebaseUser: fbUser,
        quotaWarning,
      };
    }
  }

  if (explicitFirebaseHeader) {
    const fbUser = await verifyFirebaseIdToken(explicitFirebaseHeader);
    if (fbUser) {
      let found = getDb().users.find((u) => u.id === fbUser.uid) ?? null;
      let quotaWarning: string | undefined;
      if (!found || forceFirestoreRefresh || allowManualRefresh) {
        const resMeta = await ensureAndHydrateUserFromFirestoreWithMeta(explicitFirebaseHeader, fbUser, {
          force: forceFirestoreRefresh,
          allowManualRefresh,
        });
        found = resMeta.user;
        quotaWarning = resMeta.quotaWarning;
      }
      return {
        user: found,
        source: 'bearer',
        firebaseIdToken: explicitFirebaseHeader,
        firebaseUser: fbUser,
        quotaWarning,
      };
    }
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE];
  if (cookieToken) {
    const claims = verifySessionToken(cookieToken);
    if (!claims) return { user: null };
    const found = getDb().users.find((u) => u.id === claims.uid) ?? null;
    return { user: found, source: 'cookie' };
  }
  return { user: null };
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  // Firestore economy: never unconditionally force-refresh on every GET /api/dashboard.
  // Only allow explicit manual refresh when ?fresh=1 (still debounced server-side >= 15s).
  const wantsFresh = req.path === '/api/dashboard' && req.method === 'GET' && req.query.fresh === '1';
  void extractUserAsync(req, false, wantsFresh)
    .then(({ user, source, firebaseIdToken, firebaseUser, quotaWarning }) => {
      if (!user) {
        res.status(401).json({ error: 'Sessão expirada ou não autenticada.' });
        return;
      }
      if (
        source === 'cookie' &&
        ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
        !isSameOrigin(req)
      ) {
        res.status(403).json({ error: 'Origem da requisição não autorizada.' });
        return;
      }
      req.user = user;
      req.authSource = source;
      req.firebaseIdToken = firebaseIdToken;
      req.firebaseUser = firebaseUser;
      req.quotaWarning = quotaWarning;
      if (firebaseIdToken && firebaseUser) {
        // Maintain HttpOnly session cookie so <img> thumbnail requests work seamlessly too
        setSessionCookie(res, signSessionToken({ uid: user.id, role: user.role }));
      }
      next();
    })
    .catch((err) => {
      const detail = err instanceof Error ? err.message : String(err);
      console.error('[Auth/Firestore Sync]', detail);
      const isQuota = /429|RESOURCE_EXHAUSTED|Quota limit/i.test(detail);
      res.status(isQuota ? 429 : 500).json({
        error: isQuota
          ? 'Limite de cota do Firestore atingido temporariamente. Aguarde alguns segundos e tente novamente.'
          : `Falha ao sincronizar sessão com o Firestore: ${detail.slice(0, 180)}`,
      });
    });
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (!req.user || req.user.role !== 'admin') {
      res.status(403).json({ error: 'Acesso restrito à administração Avatix.' });
      return;
    }
    next();
  });
}

function getOauthStatus(): Record<SocialProvider, { configured: boolean; approvalRequired: boolean }> {
  const metaOk = Boolean(process.env.META_APP_ID?.trim() && process.env.META_APP_SECRET?.trim());
  const threadsOk = Boolean(process.env.THREADS_APP_ID?.trim() && process.env.THREADS_APP_SECRET?.trim());
  const tiktokOk = Boolean(process.env.TIKTOK_CLIENT_KEY?.trim() && process.env.TIKTOK_CLIENT_SECRET?.trim());
  const googleOk = Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
  const linkedinOk = Boolean(process.env.LINKEDIN_CLIENT_ID?.trim() && process.env.LINKEDIN_CLIENT_SECRET?.trim());
  return {
    instagram: { configured: metaOk, approvalRequired: true },
    facebook: { configured: metaOk, approvalRequired: true },
    threads: { configured: threadsOk, approvalRequired: true },
    tiktok: { configured: tiktokOk, approvalRequired: true },
    youtube: { configured: googleOk, approvalRequired: true },
    linkedin: { configured: linkedinOk, approvalRequired: true },
    google_drive: { configured: googleOk, approvalRequired: true },
  };
}

function buildFallbackThumbSvg(filename: string, mediaType: 'image' | 'video'): string {
  const safeName = filename.replace(/[<>&"']/g, '').slice(0, 22) || 'Mídia';
  const label = mediaType === 'video' ? 'VÍDEO' : 'FOTO';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">
    <rect width="320" height="240" fill="#140B24"/>
    <rect x="20" y="20" width="280" height="200" rx="16" fill="#2A164F"/>
    <text x="160" y="108" fill="#A3E635" font-family="sans-serif" font-size="18" font-weight="700" text-anchor="middle">${label}</text>
    <text x="160" y="140" fill="#FAFAFA" font-family="sans-serif" font-size="13" text-anchor="middle">${safeName}</text>
  </svg>`;
}

function buildDashboardSnapshot(user: StoredUser, req?: Request, quotaWarning?: string): DashboardSnapshot {
  const db = getDb();
  const plan = getUserPlan(user);
  const userMedia = db.media
    .filter((m) => m.userId === user.id)
    .sort((a, b) => a.orderIndex - b.orderIndex);
  const mediaMap = new Map(userMedia.map((m) => [m.id, m]));
  const userPosts = db.posts
    .filter((p) => p.userId === user.id)
    .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());

  const asaasEnv: 'sandbox' | 'production' =
    process.env.ASAAS_ENV === 'production' ? 'production' : 'sandbox';
  const asaasConfigured =
    asaasEnv === 'production'
      ? Boolean(process.env.ASAAS_PROD_API_KEY?.trim() || process.env.ASAAS_API_KEY?.trim())
      : Boolean(process.env.ASAAS_SANDBOX_API_KEY?.trim() || process.env.ASAAS_API_KEY?.trim());
  const usage = computeUsageBreakdown(user.id);

  const userAccountsRaw = db.accounts.filter((a) => a.userId === user.id);
  // Deduplicate Google Drive cards so only 1 active/newest Drive card is shown
  const driveAccounts = userAccountsRaw
    .filter((a) => a.provider === 'google_drive' && a.status !== 'revoked')
    .sort((a, b) => Date.parse(b.lastCheckedAt || b.createdAt) - Date.parse(a.lastCheckedAt || a.createdAt));
  const keptDriveId = driveAccounts[0]?.id;
  const userAccounts = userAccountsRaw.filter(
    (a) => a.provider !== 'google_drive' || a.status === 'revoked' || a.id === keptDriveId,
  );
  const activeAccounts = userAccounts.filter((a) => a.status !== 'revoked');

  // Detect duplicate non-revoked social accounts sharing exact provider + official externalId
  const seenKeys = new Set<string>();
  let duplicateAccountsCount = 0;
  for (const a of activeAccounts) {
    if (a.provider === 'google_drive') continue;
    const ext = String(a.externalId || '').trim();
    if (!ext) continue;
    const key = `${a.provider}::${ext}`;
    if (seenKeys.has(key)) duplicateAccountsCount += 1;
    else seenKeys.add(key);
  }

  // Detect Meta @handles present in post history that are missing from active accounts (e.g. @avatix_ia regression)
  const activeMetaHandles = new Set(
    activeAccounts
      .filter((a) => a.provider === 'facebook' || a.provider === 'instagram')
      .flatMap((a) => [a.handle, a.igUsername ? `@${a.igUsername}` : ''])
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
  const missingMap = new Map<
    string,
    { provider: 'facebook' | 'instagram'; handle: string; displayName?: string; externalId?: string }
  >();
  for (const post of userPosts) {
    for (const r of post.results || []) {
      if (r.provider !== 'facebook' && r.provider !== 'instagram') continue;
      const cleanHandle = String(r.handle || '').trim();
      if (!cleanHandle.startsWith('@')) continue;
      const key = `${r.provider}::${cleanHandle.toLowerCase()}`;
      if (activeMetaHandles.has(cleanHandle.toLowerCase()) || missingMap.has(key)) continue;
      missingMap.set(key, {
        provider: r.provider,
        handle: cleanHandle,
        displayName: r.displayName,
        externalId: undefined,
      });
    }
  }

  return {
    user: toPublicUser(user),
    plan,
    plans: db.plans,
    accounts: userAccounts.map(toPublicAccount),
    media: userMedia.map(toPublicMedia),
    posts: userPosts.map((p) => toPublicPost(p, mediaMap)),
    hashtags: db.hashtags.filter((h) => h.userId === user.id).map(({ id, name, tags }) => ({ id, name, tags })),
    storage: computeStorageSummary(user.id, plan),
    uploadLimits: computeUploadLimits(
      user,
      plan,
      computeStorageSummary(user.id, plan),
      ALLOWED_IMAGE_MIMES,
      ALLOWED_VIDEO_MIMES,
    ),
    usage,
    payments: db.payments
      .filter((p) => p.userId === user.id)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    oauthStatus: getOauthStatus(),
    oauthCallbackUrl: getCallbackUrl(undefined, req),
    tiktokCallbackUrl: getCallbackUrl('tiktok', req),
    asaasConfigured,
    asaasEnv,
    monthlyPostCount: usage.currentMonthCount,
    mcpEndpointUrl: resolveMcpEndpointUrl(),
    mcpKeys: db.mcpKeys
      .filter((k) => k.userId === user.id)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map(toPublicMcpKey),
    mcpLogs: db.mcpLogs
      .filter((l) => l.userId === user.id)
      .slice(0, 60),
    scheduler: getSchedulerStatusSnapshot(user.id),
    missingMetaHandlesFromHistory: Array.from(missingMap.values()).slice(0, 12),
    duplicateAccountsCount,
    quotaWarning,
    adsAddonConfig: getAdsAddonConfig(),
    adsAccess: resolveUserAdsAccess(user),
    systemAlerts: (db.systemAlerts || [])
      .filter((a) => a.userId === user.id && !a.dismissedAt)
      .slice(0, 20),
    tiktokConfig: getEffectiveTikTokConfig(getCallbackUrl('tiktok', req)),
  };
}

function buildAdminSnapshot(): AdminSnapshot {
  const db = getDb();
  const userMap = new Map(db.users.map((u) => [u.id, u]));
  const planMap = new Map(db.plans.map((p) => [p.id, p]));

  return {
    users: db.users.map((u) => {
      const plan = getUserPlan(u);
      const storage = computeStorageSummary(u.id, plan);
      const userPosts = db.posts.filter((p) => p.userId === u.id);
      return {
        ...toPublicUser(u),
        accountsCount: db.accounts.filter(
          (a) => a.userId === u.id && a.provider !== 'google_drive' && a.status !== 'revoked',
        ).length,
        postsCount: userPosts.length,
        failedPostsCount: userPosts.filter((p) => p.status === 'failed' || p.status === 'partial').length,
        storageUsedBytes: storage.usedBytes,
      };
    }),
    plans: db.plans,
    payments: db.payments
      .slice()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((pay) => ({
        ...pay,
        userName: userMap.get(pay.userId)?.name ?? 'Cliente removido',
        userEmail: userMap.get(pay.userId)?.email ?? '—',
        planName: planMap.get(pay.planId)?.name ?? pay.planId,
      })),
    queue: db.posts
      .slice()
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 100)
      .map((p) => ({
        id: p.id,
        userEmail: userMap.get(p.userId)?.email ?? '—',
        status: p.status,
        scheduledAt: p.scheduledAt,
        retryCount: p.retryCount,
        lastError: p.lastError,
        accountsCount: p.accountIds.length,
        publishedAt: p.publishedAt,
      })),
    errors: db.posts
      .filter((p) => (p.status === 'failed' || p.status === 'partial') && p.lastError)
      .map((p) => ({
        id: p.id,
        userEmail: userMap.get(p.userId)?.email ?? '—',
        lastError: p.lastError || '',
        retryCount: p.retryCount,
        deadLetter: Boolean(p.deadLetter),
        scheduledAt: p.scheduledAt,
        updatedAt: p.updatedAt,
      })),
    archivedErrors: (db.archivedErrors || []).slice(0, 80).map((e) => ({
      id: e.id,
      postId: e.postId,
      userEmail: e.userEmail,
      lastError: e.lastError,
      retryCount: e.retryCount,
      scheduledAt: e.scheduledAt,
      archivedAt: e.archivedAt,
      reason: e.reason,
    })),
    auditLogs: db.auditLogs.slice(0, 80),
    scheduler: getSchedulerStatusSnapshot(),
    metaAccountsDiagnostics: db.accounts
      .filter(
        (a) =>
          (a.provider === 'facebook' || a.provider === 'instagram') &&
          a.mode === 'oauth' &&
          Boolean(a.metaDiagnostic),
      )
      .map((a) => ({
        accountId: a.id,
        userEmail: userMap.get(a.userId)?.email ?? '—',
        provider: a.provider as 'facebook' | 'instagram',
        displayName: a.displayName,
        handle: a.handle,
        pageId: a.pageId,
        linkedPageName: a.linkedPageName,
        igUsername: a.igUsername,
        diagnostic: a.metaDiagnostic!,
      })),
    firestoreUsage: getFirestoreUsageSnapshot(
      db.firestoreAlertThresholds?.dailyReads ?? DEFAULT_FIRESTORE_ALERT_THRESHOLDS.dailyReads,
      db.firestoreAlertThresholds?.dailyWrites ?? DEFAULT_FIRESTORE_ALERT_THRESHOLDS.dailyWrites,
    ),
    adsAddonConfig: getAdsAddonConfig(),
    adsAdminOverview: buildAdsAdminOverview(),
    mcpKeys: db.mcpKeys
      .slice()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((k) => {
        const owner = userMap.get(k.userId);
        const expMs = k.expiresAt ? Date.parse(k.expiresAt) : NaN;
        const status: 'active' | 'revoked' | 'expired' = k.revokedAt
          ? 'revoked'
          : !Number.isNaN(expMs) && expMs <= Date.now()
            ? 'expired'
            : 'active';
        return {
          ...toPublicMcpKey(k),
          userEmail: owner?.email ?? '—',
          userName: owner?.name ?? 'Cliente',
          status,
        };
      }),
    systemAlerts: (db.systemAlerts || []).filter((a) => !a.dismissedAt).slice(0, 40),
    dailyAlertStatus: {
      lastRunDateKey: db.lastDailyAlertDateKey,
      lastRunAt: db.lastDailyAlertRunAt,
      emailConfigured: isEmailAlertConfigured(),
      scheduleLabel: 'Diário às 07:30 (America/Sao_Paulo)',
      todayBlockedCount: (() => {
        const todayKey = getSaoPauloDateAndHour(new Date()).dateKey;
        return db.posts.filter((p) => {
          if (p.status === 'published' || p.status === 'draft') return false;
          const pk = getSaoPauloDateAndHour(new Date(p.scheduledAt)).dateKey;
          if (pk !== todayKey) return false;
          if (p.blockedByPermission) return true;
          return (p.accountIds || []).some((id) => {
            const acc = db.accounts.find((a) => a.id === id && a.userId === p.userId);
            return acc ? !validateAccountPublishReadiness(acc).ok : true;
          });
        }).length;
      })(),
    },
    tiktokConfig: getEffectiveTikTokConfig(),
  };
}

const legacyMulterDir = path.join(UPLOADS_TMP_DIR, '_legacy');
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        fs.mkdirSync(legacyMulterDir, { recursive: true });
        cb(null, legacyMulterDir);
      } catch (err) {
        cb(err instanceof Error ? err : new Error(String(err)), legacyMulterDir);
      }
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10);
      cb(null, `${newId('tmp')}${ext}`);
    },
  }),
  limits: {
    fileSize: 250 * 1024 * 1024, // hard ceiling; plan limit is enforced strictly before finalizing
    files: 100,
  },
  fileFilter: (_req, file, cb) => {
    const resolved = resolveSafeMimeType(file.originalname, file.mimetype);
    if (resolved) {
      file.mimetype = resolved;
      cb(null, true);
    } else {
      cb(new Error(`Formato não aceito (${file.mimetype || path.extname(file.originalname) || 'desconhecido'}). Envie JPG, PNG, WEBP, GIF, MP4, MOV ou WEBM.`));
    }
  },
});

async function bootstrapServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    rememberAppBaseUrl(getAppBaseUrl(req));
    if (process.env.NODE_ENV === 'production' && (req.secure || req.headers['x-forwarded-proto'] === 'https')) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
  app.use(express.json({ limit: '25mb' }));
  // Return structured JSON-RPC error when /api/mcp receives payloads > 25 MB (HTTP 413)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    const anyErr = err as { type?: string; status?: number };
    if (anyErr?.type === 'entity.too.large' || anyErr?.status === 413) {
      if (req.path === '/api/mcp') {
        res.status(413).json({
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32600,
            message:
              'Corpo JSON acima do limite de 25 MB do servidor (Base64 aumenta o tamanho em ~33%). Para vídeos grandes, envie via mediaUrl HTTPS ou use as ferramentas em partes: iniciar_upload_midia + enviar_parte_midia (partes de até 4 MB) + finalizar_upload_midia.',
          },
        });
        return;
      }
      if (req.path.startsWith('/api/')) {
        res.status(413).json({
          code: 'FILE_TOO_LARGE',
          error: 'A requisição excedeu o limite de tamanho do servidor. Para vídeos grandes, o envio é feito em partes de 4 MB.',
        });
        return;
      }
    }
    next(err);
  });

  const keys = hasPersistentKeys();
  if (!keys.session || !keys.encryption) {
    console.warn(
      '[Avatix Post] Usando chaves em memória para sessão/criptografia (configure SESSION_SECRET e TOKEN_ENCRYPTION_KEY em produção).',
    );
  }

  // Ensure initial directories and DB exist
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_TMP_DIR, { recursive: true });
  getDb();
  cleanupStaleUploadSessions();
  cleanupExpiredDeliveryAssets();
  setInterval(() => {
    cleanupStaleUploadSessions();
    cleanupExpiredDeliveryAssets();
  }, 60 * 60 * 1000).unref();
  startScheduler();

  // ---- Public Routes ----
  app.get(
    [
      '/tiktokXRRKbSCuY8NkqbIVvTqSG5CW6hTjejFo.txt',
      '/auth/callback/tiktokXRRKbSCuY8NkqbIVvTqSG5CW6hTjejFo.txt',
    ],
    (_req, res) => {
      const filePath = path.resolve(
        process.cwd(),
        'public/assets/aistudio/tiktokXRRKbSCuY8NkqbIVvTqSG5CW6hTjejFo_90b31c86.txt',
      );
      const content = fs.existsSync(filePath)
        ? fs.readFileSync(filePath, 'utf8').trim()
        : 'tiktok-developers-site-verification=XRRKbSCuY8NkqbIVvTqSG5CW6hTjejFo';
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.send(content);
    },
  );

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'avatix-post', scheduler: getSchedulerStatusSnapshot() });
  });

  const handleSchedulerTickRoute = async (req: AuthedRequest, res: Response) => {
    const cronSecret = process.env.CRON_SECRET?.trim();
    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerSecret = String(req.headers['x-scheduler-secret'] || '').trim();
    const hasValidCronSecret = Boolean(
      cronSecret &&
        ((bearer && timingSafeEqualString(bearer, cronSecret)) ||
          (headerSecret && timingSafeEqualString(headerSecret, cronSecret))),
    );

    const extracted = await extractUserAsync(req, false);
    const isAdminUser = extracted.user?.role === 'admin';

    if (cronSecret && !hasValidCronSecret && !isAdminUser) {
      res.status(401).json({ error: 'Token do agendador inválido ou sem permissão.' });
      return;
    }

    const trigger = isAdminUser ? 'manual_admin' : 'cron_endpoint';
    const outcome = await runSchedulerTick(trigger);
    res.json({
      ok: true,
      ...outcome,
      scheduler: getSchedulerStatusSnapshot(),
    });
  };

  app.get('/api/scheduler/tick', (req, res) => {
    void handleSchedulerTickRoute(req as AuthedRequest, res);
  });
  app.post('/api/scheduler/tick', (req, res) => {
    void handleSchedulerTickRoute(req as AuthedRequest, res);
  });

  app.get('/api/public/plans', (req, res) => {
    const db = getDb();
    res.json({
      plans: db.plans,
      oauthStatus: getOauthStatus(),
      googleLoginConfigured: getProviderEnv('google_login').configured,
      googleLoginCallbackUrl: getCallbackUrl('google_login', req),
      tiktokCallbackUrl: getCallbackUrl('tiktok', req),
      asaasConfigured: Boolean(process.env.ASAAS_API_KEY?.trim()),
    });
  });

  app.get('/api/auth/admin-status', (_req, res) => {
    const db = getDb();
    res.json({
      passcodeConfigured: Boolean(process.env.ADMIN_PASSCODE?.trim()),
      claimed: db.adminSetupClaimed,
    });
  });

  // ---- Auth Routes ----
  app.post('/api/auth/register', (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 120);
    const password = String(req.body?.password || '');
    const consent = Boolean(req.body?.lgpdConsent);

    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Informe seu nome completo.' });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Informe um e-mail válido.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Use uma senha com pelo menos 8 caracteres.' });
      return;
    }
    if (!consent) {
      res.status(400).json({ error: 'É necessário aceitar os Termos de Uso e a Política de Privacidade (LGPD).' });
      return;
    }

    const db = getDb();
    if (db.users.some((u) => u.email === email)) {
      res.status(409).json({ error: 'Este e-mail já está cadastrado. Faça login.' });
      return;
    }

    const isInitialAdmin = email === ADMIN_EMAIL;
    const now = new Date().toISOString();
    const user: StoredUser = {
      id: newId('usr'),
      name,
      email,
      passwordHash: hashPassword(password),
      role: isInitialAdmin ? 'admin' : 'user',
      planId: 'free',
      subscriptionStatus: 'demo',
      createdAt: now,
      lgpdConsentAt: now,
    };
    applyLifetimeAdminPrivileges(user);

    db.users.push(user);
    // Starter saved hashtag group for faster onboarding
    db.hashtags.push({
      id: newId('ht'),
      userId: user.id,
      name: 'Pequeno negócio BR',
      tags: '#pequenonegocio #empreendedorismo #novidades #dicas #brasil',
    });
    addAuditLog('user_register', `Novo cadastro na demo gratuita: ${email}`, user.id);
    saveDb();

    const token = signSessionToken({ uid: user.id, role: user.role });
    setSessionCookie(res, token);
    res.status(201).json({
      token,
      user: toPublicUser(user),
      dashboard: buildDashboardSnapshot(user),
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const db = getDb();
    const user = db.users.find((u) => u.email === email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'E-mail ou senha incorretos.' });
      return;
    }
    if (applyLifetimeAdminPrivileges(user)) {
      saveDb();
    }
    const token = signSessionToken({ uid: user.id, role: user.role });
    setSessionCookie(res, token);
    res.json({
      token,
      user: toPublicUser(user),
      dashboard: buildDashboardSnapshot(user),
    });
  });

  app.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/dashboard', requireAuth, (req: AuthedRequest, res) => {
    res.json(buildDashboardSnapshot(req.user!, req, req.quotaWarning));
  });

  app.get('/api/auth/google/url', (req, res) => {
    const result = buildAuthorizationUrl({ provider: 'google_login', userId: 'google_login', req });
    if (!result.configured) {
      res.json({ configured: false, redirectUri: result.redirectUri, reason: result.reason });
      return;
    }
    if (result.nonce) {
      res.setHeader(
        'Set-Cookie',
        `oauth_state_nonce=${encodeURIComponent(result.nonce)}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=600`,
      );
    }
    res.json({ configured: true, url: result.url, redirectUri: result.redirectUri });
  });

  const completeGoogleLogin = async (params: {
    code: string;
    redirectUri: string;
    codeVerifier: string;
    res: Response;
  }) => {
    const { code, redirectUri, codeVerifier, res } = params;
    const renderLoginHtml = (
      type: 'OAUTH_LOGIN_SUCCESS' | 'OAUTH_LOGIN_ERROR',
      message: string,
      token?: string,
    ) => {
      const safeMsg = message.replace(/[<>&"']/g, '');
      const safeToken = token ? token.replace(/[^a-zA-Z0-9._-]/g, '') : '';
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!doctype html><html lang="pt-BR"><body><script>
        if (window.opener) {
          window.opener.postMessage({ type: '${type}', message: '${safeMsg}', token: '${safeToken}' }, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      </script><p style="font-family:sans-serif;padding:24px">${safeMsg}</p></body></html>`);
    };

    try {
      const profile = await exchangeGoogleLoginCode({ code, redirectUri, codeVerifier });
      const db = getDb();
      let user = db.users.find((u) => u.email === profile.email);
      const now = new Date().toISOString();
      if (!user) {
        user = {
          id: newId('usr'),
          name: profile.name,
          email: profile.email,
          passwordHash: hashPassword(newId('gpass')),
          role: profile.email === ADMIN_EMAIL ? 'admin' : 'user',
          planId: 'free',
          subscriptionStatus: 'demo',
          createdAt: now,
          lgpdConsentAt: now,
        };
        db.users.push(user);
        db.hashtags.push({
          id: newId('ht'),
          userId: user.id,
          name: 'Pequeno negócio BR',
          tags: '#pequenonegocio #empreendedorismo #novidades #dicas #brasil',
        });
        addAuditLog('user_register_google', `Novo cadastro via Google: ${profile.email}`, user.id);
      } else {
        addAuditLog('user_login_google', `Login via Google: ${profile.email}`, user.id);
      }
      applyLifetimeAdminPrivileges(user);
      saveDb();

      const token = signSessionToken({ uid: user.id, role: user.role });
      setSessionCookie(res, token);
      renderLoginHtml('OAUTH_LOGIN_SUCCESS', 'Login com Google concluído. Esta janela será fechada.', token);
    } catch (err) {
      res.status(400);
      renderLoginHtml('OAUTH_LOGIN_ERROR', err instanceof Error ? err.message : 'Falha ao autenticar com o Google.');
    }
  };

  const handleGoogleLoginCallback = async (req: Request, res: Response) => {
    const state = String(req.query.state || '');
    const code = String(req.query.code || '');
    const oauthErr = String(req.query.error_description || req.query.error || '');
    const cookies = parseCookies(req.headers.cookie);
    const nonce = cookies.oauth_state_nonce || '';

    res.setHeader(
      'Set-Cookie',
      'oauth_state_nonce=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0',
    );

    const renderErr = (msg: string) => {
      const safeMsg = msg.replace(/[<>&"']/g, '');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!doctype html><html lang="pt-BR"><body><script>
        if (window.opener) {
          window.opener.postMessage({ type: 'OAUTH_LOGIN_ERROR', message: '${safeMsg}' }, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      </script><p style="font-family:sans-serif;padding:24px">${safeMsg}</p></body></html>`);
    };

    if (oauthErr) {
      renderErr(`Login com Google cancelado: ${oauthErr}`);
      return;
    }

    const entry = consumeOAuthState(state, nonce);
    if (!entry || entry.provider !== 'google_login' || !code) {
      renderErr('Estado de login Google inválido ou expirado. Tente novamente.');
      return;
    }

    await completeGoogleLogin({
      code,
      redirectUri: entry.redirectUri,
      codeVerifier: entry.codeVerifier,
      res,
    });
  };

  app.get('/api/auth/google/callback', (req, res) => { void handleGoogleLoginCallback(req, res); });
  app.get('/api/auth/google/callback/', (req, res) => { void handleGoogleLoginCallback(req, res); });

  const collectUserMetaKnownIds = (userId: string) => {
    const db = getDb();
    const userMetaAccounts = db.accounts.filter(
      (a) =>
        a.userId === userId &&
        a.status !== 'revoked' &&
        (a.provider === 'facebook' || a.provider === 'instagram'),
    );
    const knownPageIds = Array.from(
      new Set(
        userMetaAccounts
          .flatMap((a) => [a.pageId, a.accountType === 'page' ? a.externalId : undefined])
          .filter((v): v is string => Boolean(v)),
      ),
    );
    const knownIgIds = Array.from(
      new Set(
        userMetaAccounts
          .flatMap((a) => [a.igUserId, a.provider === 'instagram' ? a.externalId : undefined])
          .filter((v): v is string => Boolean(v)),
      ),
    );
    return { knownPageIds, knownIgIds };
  };

  // ---- Real OAuth 2.0 Authorization URL & Popup Callback ----
  app.get('/api/oauth/:provider/url', requireAuth, (req: AuthedRequest, res) => {
    const provider = String(req.params.provider || '') as SocialProvider;
    if (!ALLOWED_PROVIDERS.includes(provider)) {
      res.status(400).json({ error: 'Provedor OAuth inválido.' });
      return;
    }
    const rerequest = req.query.rerequest === '1' || req.query.rerequest === 'true';
    const includeBusiness = req.query.business === '1' || req.query.includeBusiness === 'true';
    const reconnectAccountIdRaw = String(req.query.reconnectAccountId || '').trim();
    const db = getDb();
    const reconnectTarget = reconnectAccountIdRaw
      ? db.accounts.find(
          (a) => a.id === reconnectAccountIdRaw && a.userId === req.user!.id && a.provider === provider,
        )
      : undefined;
    const connectIntent: 'new' | 'reconnect' = reconnectTarget ? 'reconnect' : 'new';

    const result = buildAuthorizationUrl({
      provider,
      userId: req.user!.id,
      firebaseIdToken: req.firebaseIdToken,
      rerequest,
      includeBusiness,
      connectIntent,
      reconnectAccountId: reconnectTarget?.id,
      req,
    });
    if (!result.configured) {
      res.json({ mode: 'demo', configured: false, redirectUri: result.redirectUri, reason: result.reason });
      return;
    }
    if (result.nonce) {
      res.setHeader(
        'Set-Cookie',
        `oauth_state_nonce=${encodeURIComponent(result.nonce)}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=600`,
      );
    }
    res.json({ mode: 'oauth', configured: true, url: result.url, redirectUri: result.redirectUri });
  });

  const handleOAuthCallback = async (req: Request, res: Response) => {
    const state = String(req.query.state || '');
    const code = String(req.query.code || '');
    const oauthErr = String(req.query.error_description || req.query.error || '');
    const cookies = parseCookies(req.headers.cookie);
    const nonce = cookies.oauth_state_nonce || '';

    res.setHeader(
      'Set-Cookie',
      'oauth_state_nonce=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0',
    );

    const renderHtml = (
      type: 'OAUTH_AUTH_SUCCESS' | 'OAUTH_AUTH_ERROR',
      message: string,
      extra?: {
        accountId?: string;
        selectionToken?: string;
        alreadyLinkedOnly?: boolean;
        provider?: string;
        metaPagesCount?: number;
        requiresPageSelection?: boolean;
      },
    ) => {
      const safeMsg = message.replace(/[<>&"']/g, '');
      const payloadJson = JSON.stringify({
        type,
        message: safeMsg,
        ...(extra || {}),
      });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!doctype html><html lang="pt-BR"><body><script>
        if (window.opener) {
          window.opener.postMessage(${payloadJson}, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      </script><p style="font-family:sans-serif;padding:24px">${safeMsg}</p></body></html>`);
    };

    if (oauthErr) {
      renderHtml('OAUTH_AUTH_ERROR', `Autorização recusada: ${oauthErr}`);
      return;
    }
    const entry = consumeOAuthState(state, nonce);
    if (!entry || !code) {
      renderHtml('OAUTH_AUTH_ERROR', 'Estado OAuth inválido ou expirado. Tente novamente.');
      return;
    }

    if (entry.provider === 'google_login') {
      await completeGoogleLogin({
        code,
        redirectUri: entry.redirectUri,
        codeVerifier: entry.codeVerifier,
        res,
      });
      return;
    }

    try {
      const db = getDb();
      const user = db.users.find((u) => u.id === entry.userId);
      const now = new Date();
      const sameProviderAccounts = db.accounts.filter(
        (a) => a.userId === entry.userId && a.provider === entry.provider && a.status !== 'revoked',
      );
      const existingPageIds = Array.from(
        new Set(sameProviderAccounts.map((a) => a.pageId).filter((v): v is string => Boolean(v))),
      );
      const reconnectTarget = entry.reconnectAccountId
        ? sameProviderAccounts.find((a) => a.id === entry.reconnectAccountId)
        : undefined;
      const connectIntent: 'new' | 'reconnect' = reconnectTarget
        ? 'reconnect'
        : entry.connectIntent || 'new';
      const { knownPageIds, knownIgIds } = collectUserMetaKnownIds(entry.userId);

      const tokens = await exchangeCodeForTokens({
        provider: entry.provider,
        code,
        redirectUri: entry.redirectUri,
        codeVerifier: entry.codeVerifier,
        metaAuthFlow: entry.metaAuthFlow,
        usedConfigId: entry.usedConfigId,
        preferredPageId: reconnectTarget?.pageId,
        existingPageIds,
        connectIntent,
        knownPageIds,
        knownIgIds,
      });
      const prof = tokens.profile;

      const encryptedAccess = encryptString(tokens.accessToken);
      const encryptedRefresh = encryptString(tokens.refreshToken);
      const tokenExpiresIso = new Date(now.getTime() + tokens.expiresInSec * 1000).toISOString();

      // When connecting a NEW Facebook Page / Instagram account (without reconnectAccountId):
      // NEVER overwrite an existing valid Page (like Avatix) if Meta returned multiple pages, only already-linked Pages, or 0 Pages!
      if (
        (entry.provider === 'facebook' || entry.provider === 'instagram') &&
        connectIntent === 'new' &&
        (prof.requiresPageSelection || (!prof.pageId && !prof.externalId && sameProviderAccounts.length > 0))
      ) {
        const discoveredPages = prof.discoveredPages || [];
        const eligiblePages =
          entry.provider === 'instagram'
            ? discoveredPages.filter((p) => Boolean(p.instagramBusiness?.id))
            : discoveredPages;
        const alreadyLinkedOnly =
          eligiblePages.length > 0 && eligiblePages.every((p) => existingPageIds.includes(p.pageId));

        const session = createMetaSelectionSession({
          userId: entry.userId,
          provider: entry.provider,
          encryptedAccessToken: encryptedAccess,
          encryptedRefreshToken: encryptedRefresh,
          tokenExpiresAt: tokenExpiresIso,
          pages: discoveredPages,
          diagnostic: prof.metaDiagnostic || {
            checkedAt: now.toISOString(),
            authFlow: entry.metaAuthFlow || 'unknown',
            permissionsGranted: prof.metaPermissions || [],
            permissionsDeclined: [],
            granularScopes: [],
            routes: [],
            totalUniquePages: discoveredPages.length,
            pagesWithInstagram: discoveredPages.filter((p) => Boolean(p.instagramBusiness?.id)).length,
            diagnosisCode: 'NONE_AUTHORIZED',
            diagnosisSummary: prof.profileFetchError || 'Nenhuma nova Página encontrada.',
            recommendedAction: 'reconnect_choose_page',
          },
          alreadyLinkedOnly,
          message: prof.profileFetchError,
        });

        addAuditLog(
          'meta_selection_opened',
          `Autorização ${PROVIDER_META[entry.provider].shortName} aberta para seleção/diagnóstico (${discoveredPages.length} Página(s), intent=new).`,
          entry.userId,
        );
        saveDb();
        renderHtml(
          'OAUTH_AUTH_SUCCESS',
          alreadyLinkedOnly
            ? 'A Meta retornou apenas Página(s) já vinculada(s). Confira o diagnóstico e escolha ou reautorize.'
            : discoveredPages.length === 0
              ? 'Nenhuma nova Página retornada pela Meta. Confira o diagnóstico.'
              : 'Selecione a(s) nova(s) Página(s) para vincular em separado.',
          {
            selectionToken: session.token,
            alreadyLinkedOnly,
            provider: entry.provider,
            metaPagesCount: discoveredPages.length,
            requiresPageSelection: true,
          },
        );
        return;
      }

      // Cross-enrich linkedPageName on matching Meta accounts for the same user
      const crossSyncMetaLinkedPageName = (sourceAcc: StoredAccount) => {
        if (!sourceAcc.pageId || !sourceAcc.linkedPageName) return;
        for (const peer of db.accounts) {
          if (peer.userId !== entry.userId || peer.id === sourceAcc.id || peer.status === 'revoked') continue;
          if (
            (peer.provider === 'instagram' &&
              (peer.pageId === sourceAcc.pageId ||
                (sourceAcc.igUserId && peer.externalId === sourceAcc.igUserId)) &&
              !peer.linkedPageName) ||
            (peer.provider === 'facebook' && peer.pageId === sourceAcc.pageId && !peer.linkedPageName)
          ) {
            peer.pageId = sourceAcc.pageId;
            peer.linkedPageName = sourceAcc.linkedPageName;
            void persistAccountToFirestore(entry.firebaseIdToken, peer, false).catch(() => undefined);
          }
        }
      };

      let existing: StoredAccount | undefined;
      if (reconnectTarget) {
        existing = reconnectTarget;
      } else {
        existing = db.accounts.find((a) => {
          if (a.userId !== entry.userId || a.provider !== entry.provider || a.status === 'revoked') return false;
          // STRICT IDENTITY: Meta accounts are matched strictly by provider + official externalId (or pageId for Facebook).
          // NEVER match an unrelated incomplete/existing card on connectIntent === 'new'!
          if (entry.provider === 'facebook') {
            if (prof.pageId && a.pageId === prof.pageId) return true;
            if (prof.externalId && a.externalId === prof.externalId) return true;
            return false;
          }
          if (entry.provider === 'instagram') {
            if (prof.externalId && (a.externalId === prof.externalId || a.igUserId === prof.externalId)) return true;
            return false;
          }
          if (prof.externalId && a.externalId === prof.externalId) return true;
          if (!a.externalId && a.handle === `@${entry.provider}_oauth`) return true;
          if (entry.provider === 'linkedin' && a.accountType !== 'page') {
            return true;
          }
          return false;
        });
      }

      const markTargetDiagOutcome = (
        diag: typeof prof.metaDiagnostic,
        pageId?: string,
        outcomeStatus: 'card_created' | 'already_linked' = 'card_created',
      ): typeof prof.metaDiagnostic => {
        if (!diag?.targetDiagnostics || !pageId) return diag;
        const masked = maskMetaTargetId(pageId);
        return {
          ...diag,
          targetDiagnostics: diag.targetDiagnostics.map((td) =>
            td.targetIdMasked === masked
              ? {
                  ...td,
                  status: td.hasPageToken ? outcomeStatus : ('pending_token' as const),
                  becameCard: td.hasPageToken,
                }
              : td,
          ),
        };
      };

      if (existing) {
        if (reconnectTarget && prof.requiresPageSelection) {
          // Keep reconnect target identity intact until user selects Page in modal, just refresh OAuth token + diagnostic
          existing.metaPermissions = prof.metaPermissions;
          existing.metaDiagnostic = prof.metaDiagnostic;
          existing.profileFetchError = prof.profileFetchError;
          existing.status = 'active';
          existing.mode = 'oauth';
          existing.encryptedAccessToken = encryptedAccess;
          existing.encryptedRefreshToken = encryptedRefresh;
          existing.tokenExpiresAt = tokenExpiresIso;
          existing.lastCheckedAt = now.toISOString();

          await persistAccountToFirestore(entry.firebaseIdToken, existing, false);
          saveDb();
          renderHtml(
            'OAUTH_AUTH_SUCCESS',
            `Escolha qual Página associar à conta ${existing.displayName}.`,
            {
              accountId: existing.id,
              provider: entry.provider,
              metaPagesCount: prof.availablePagesCount,
              requiresPageSelection: true,
            },
          );
          return;
        }

        existing.handle = prof.handle;
        existing.displayName = prof.displayName;
        existing.externalId = prof.externalId;
        existing.avatarUrl = prof.avatarUrl;
        existing.accountType = prof.accountType;
        existing.pageId = prof.pageId;
        existing.linkedPageName = prof.linkedPageName;
        existing.igUserId = prof.igUserId;
        existing.igUsername = prof.igUsername;
        existing.igDisplayName = prof.igDisplayName;
        existing.igAvatarUrl = prof.igAvatarUrl;
        existing.metaTasks = prof.metaTasks;
        existing.metaPermissions = prof.metaPermissions;
        existing.metaDiagnostic = markTargetDiagOutcome(prof.metaDiagnostic, prof.pageId, 'already_linked');
        existing.profileFetchError = prof.profileFetchError;
        existing.status = 'active';
        existing.mode = 'oauth';
        existing.encryptedAccessToken = encryptedAccess;
        existing.encryptedRefreshToken = encryptedRefresh;
        existing.encryptedPageAccessToken = prof.pageAccessToken
          ? encryptString(prof.pageAccessToken)
          : undefined;
        existing.tokenExpiresAt = tokenExpiresIso;
        existing.lastCheckedAt = now.toISOString();

        await persistAccountToFirestore(entry.firebaseIdToken, existing, false);
        crossSyncMetaLinkedPageName(existing);
        const relinkInfo = relinkAccountOnPosts(entry.userId, existing, reconnectTarget ? [reconnectTarget.id] : undefined);
        for (const pid of relinkInfo.updatedPostIds) {
          const updatedPost = db.posts.find((p) => p.id === pid);
          if (updatedPost) await persistPostToFirestore(entry.firebaseIdToken, updatedPost, false);
        }
        addAuditLog(
          'account_oauth',
          `Conta ${PROVIDER_META[entry.provider].shortName} (${existing.displayName}) atualizada via OAuth${relinkInfo.relinkedPostsCount > 0 ? ` — ${relinkInfo.relinkedPostsCount} post(s) revinculado(s) sem duplicar` : ''}.`,
          entry.userId,
        );
        saveDb();
        renderHtml(
          'OAUTH_AUTH_SUCCESS',
          `Conta ${existing.displayName} reconectada com sucesso. Esta janela será fechada.`,
          {
            accountId: existing.id,
            provider: entry.provider,
            metaPagesCount: prof.availablePagesCount,
            requiresPageSelection: prof.requiresPageSelection,
          },
        );
        return;
      }

      if (user && entry.provider !== 'google_drive') {
        const plan = getUserPlan(user);
        const activeSocialCount = db.accounts.filter(
          (a) => a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
        ).length;
        if (activeSocialCount >= plan.maxAccounts) {
          res.status(403);
          renderHtml(
            'OAUTH_AUTH_ERROR',
            `Seu plano ${plan.name} permite até ${plan.maxAccounts} conta(s) vinculada(s). Faça upgrade ou desvincule uma conta antiga.`,
          );
          return;
        }
      }

      const account: StoredAccount = {
        id: newId('acc'),
        userId: entry.userId,
        provider: entry.provider,
        handle: prof.handle,
        displayName: prof.displayName,
        externalId: prof.externalId,
        avatarUrl: prof.avatarUrl,
        accountType: prof.accountType,
        pageId: prof.pageId,
        linkedPageName: prof.linkedPageName,
        igUserId: prof.igUserId,
        igUsername: prof.igUsername,
        igDisplayName: prof.igDisplayName,
        igAvatarUrl: prof.igAvatarUrl,
        metaTasks: prof.metaTasks,
        metaPermissions: prof.metaPermissions,
        metaDiagnostic: markTargetDiagOutcome(prof.metaDiagnostic, prof.pageId, 'card_created'),
        profileFetchError: prof.profileFetchError,
        status: 'active',
        mode: 'oauth',
        encryptedAccessToken: encryptedAccess,
        encryptedRefreshToken: encryptedRefresh,
        encryptedPageAccessToken: prof.pageAccessToken
          ? encryptString(prof.pageAccessToken)
          : undefined,
        tokenExpiresAt: tokenExpiresIso,
        rateLimitRemaining: PROVIDER_META[entry.provider].rateLimitPerDay,
        lastCheckedAt: now.toISOString(),
        createdAt: now.toISOString(),
      };
      await persistAccountToFirestore(entry.firebaseIdToken, account, true);
      db.accounts.push(account);
      crossSyncMetaLinkedPageName(account);
      const relinkCreated = relinkAccountOnPosts(entry.userId, account);
      for (const pid of relinkCreated.updatedPostIds) {
        const updatedPost = db.posts.find((p) => p.id === pid);
        if (updatedPost) await persistPostToFirestore(entry.firebaseIdToken, updatedPost, false);
      }
      addAuditLog(
        'account_oauth',
        `Conta ${PROVIDER_META[entry.provider].shortName} (${account.displayName}) conectada via OAuth oficial${relinkCreated.relinkedPostsCount > 0 ? ` — ${relinkCreated.relinkedPostsCount} post(s) revinculado(s) sem duplicar` : ''}.`,
        entry.userId,
      );
      saveDb();
      renderHtml(
        'OAUTH_AUTH_SUCCESS',
        `Conta ${account.displayName} conectada com sucesso. Esta janela será fechada.`,
        {
          accountId: account.id,
          provider: entry.provider,
          metaPagesCount: prof.availablePagesCount,
          requiresPageSelection: prof.requiresPageSelection,
        },
      );
    } catch (err) {
      res.status(400);
      renderHtml('OAUTH_AUTH_ERROR', err instanceof Error ? err.message : 'Falha na troca OAuth.');
    }
  };

  app.get('/auth/callback', (req, res) => { void handleOAuthCallback(req, res); });
  app.get('/auth/callback/', (req, res) => { void handleOAuthCallback(req, res); });
  app.get('/api/auth/tiktok/callback', (req, res) => { void handleOAuthCallback(req, res); });
  app.get('/api/auth/tiktok/callback/', (req, res) => { void handleOAuthCallback(req, res); });

  app.post('/api/accounts/connect', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const plan = getUserPlan(user);
    const provider = String(req.body?.provider || '') as SocialProvider;
    const handleRaw = String(req.body?.handle || '').trim().slice(0, 60);
    const displayName = String(req.body?.displayName || '').trim().slice(0, 80);

    if (!ALLOWED_PROVIDERS.includes(provider)) {
      res.status(400).json({ error: 'Rede social inválida.' });
      return;
    }

    const activeSocialCount = db.accounts.filter(
      (a) => a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
    ).length;

    if (provider !== 'google_drive' && activeSocialCount >= plan.maxAccounts) {
      res.status(403).json({
        error: `Seu plano ${plan.name} permite até ${plan.maxAccounts} conta(s) vinculada(s). Faça upgrade para vincular mais redes.`,
      });
      return;
    }

    const cleanHandle = handleRaw
      ? handleRaw.startsWith('@')
        ? handleRaw
        : `@${handleRaw}`
      : `@${user.name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 14) || 'minhamarca'}`;

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000).toISOString();

    const account: StoredAccount = {
      id: newId('acc'),
      userId: user.id,
      provider,
      handle: cleanHandle,
      displayName: displayName || `${PROVIDER_META[provider].shortName} de ${user.name}`,
      status: 'active',
      mode: 'demo',
      encryptedAccessToken: encryptString(`avatix_token_${provider}_${newId()}`),
      encryptedRefreshToken: encryptString(`avatix_refresh_${provider}_${newId()}`),
      tokenExpiresAt: expiresAt,
      rateLimitRemaining: PROVIDER_META[provider].rateLimitPerDay,
      lastCheckedAt: now.toISOString(),
      createdAt: now.toISOString(),
    };

    try {
      await persistAccountToFirestore(req.firebaseIdToken, account, true);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Falha ao gravar conta no Firestore.',
      });
      return;
    }

    db.accounts.push(account);
    addAuditLog(
      'account_linked',
      `Conta ${PROVIDER_META[provider].shortName} vinculada (${account.mode === 'demo' ? 'modo demonstração' : 'OAuth'}).`,
      user.id,
    );
    saveDb();

    res.status(201).json({ account: toPublicAccount(account), dashboard: buildDashboardSnapshot(user, req) });
  });

  app.get('/api/oauth/meta-selection/:token', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const session = getMetaSelectionSession(String(req.params.token || ''), user.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão de seleção Meta expirada. Inicie "Vincular" novamente.' });
      return;
    }
    const db = getDb();
    const sameProvider = db.accounts.filter(
      (a) => a.userId === user.id && a.provider === session.provider && a.status !== 'revoked',
    );
    const alreadyLinkedPageIds = Array.from(
      new Set(sameProvider.map((a) => a.pageId).filter((v): v is string => Boolean(v))),
    );
    const alreadyLinkedIgIds = Array.from(
      new Set(sameProvider.flatMap((a) => [a.igUserId, a.externalId]).filter((v): v is string => Boolean(v))),
    );
    res.json({
      provider: session.provider,
      alreadyLinkedOnly: session.alreadyLinkedOnly,
      alreadyLinkedPageIds,
      alreadyLinkedIgIds,
      error: session.message,
      diagnostic: session.diagnostic,
      pages: session.pages.map(({ pageAccessToken: _omit, ...publicPage }) => publicPage),
    });
  });

  app.post('/api/oauth/meta-selection/:token/confirm', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const session = getMetaSelectionSession(String(req.params.token || ''), user.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão de seleção Meta expirada. Clique em Vincular novamente.' });
      return;
    }
    const pageIds = Array.isArray(req.body?.pageIds)
      ? Array.from(new Set((req.body.pageIds as unknown[]).map((v) => String(v).trim()).filter(Boolean)))
      : [];
    if (pageIds.length === 0) {
      res.status(400).json({ error: 'Selecione ao menos uma Página para vincular.' });
      return;
    }

    let chosenPages = session.pages.filter((p) => pageIds.includes(p.pageId));
    if (session.provider === 'instagram') {
      chosenPages = chosenPages.filter((p) => Boolean(p.instagramBusiness?.id));
    }
    if (chosenPages.length === 0) {
      res.status(400).json({
        error:
          session.provider === 'instagram'
            ? 'Nenhuma das Páginas selecionadas possui Instagram Profissional vinculado.'
            : 'Nenhuma das Páginas selecionadas está disponível nesta autorização.',
      });
      return;
    }

    if (session.provider === 'facebook') {
      const pendingPages = chosenPages.filter((p) => p.pendingToken || !p.hasDedicatedPageToken || !p.pageAccessToken);
      if (pendingPages.length > 0 && pendingPages.length === chosenPages.length) {
        res.status(400).json({
          error: `A Página "${pendingPages[0].pageName}" foi encontrada, mas a Meta não liberou o token de publicação. Clique em "Reconectar incluindo a empresa desta Página".`,
        });
        return;
      }
      chosenPages = chosenPages.filter((p) => !p.pendingToken && Boolean(p.hasDedicatedPageToken) && Boolean(p.pageAccessToken));
    }

    const db = getDb();
    const plan = getUserPlan(user);
    const nowIso = new Date().toISOString();
    let addedCount = 0;
    let updatedCount = 0;

    for (const page of chosenPages) {
      const ig = page.instagramBusiness;
      const existingCard = db.accounts.find(
        (a) =>
          a.userId === user.id &&
          a.provider === session.provider &&
          a.status !== 'revoked' &&
          (session.provider === 'facebook'
            ? a.pageId === page.pageId || a.externalId === page.pageId
            : Boolean(ig?.id && (a.externalId === ig.id || a.igUserId === ig.id))),
      );

      if (existingCard) {
        if (session.provider === 'facebook') {
          existingCard.displayName = page.pageName;
          existingCard.handle = page.username ? `@${page.username}` : page.pageName;
          existingCard.externalId = page.pageId;
          existingCard.pageId = page.pageId;
          existingCard.avatarUrl = page.avatarUrl || existingCard.avatarUrl;
          existingCard.accountType = 'page';
          existingCard.linkedPageName = page.pageName;
          existingCard.igUserId = ig?.id;
          existingCard.igUsername = ig?.username?.replace(/^@/, '');
          existingCard.igDisplayName = ig?.name;
          existingCard.igAvatarUrl = ig?.avatarUrl;
        } else {
          existingCard.displayName = (ig!.name || ig!.username || page.pageName).slice(0, 120);
          existingCard.handle = ig!.username
            ? `@${ig!.username.replace(/^@/, '')}`
            : existingCard.displayName;
          existingCard.externalId = ig!.id;
          existingCard.pageId = page.pageId;
          existingCard.avatarUrl = ig!.avatarUrl || page.avatarUrl || existingCard.avatarUrl;
          existingCard.accountType = 'business';
          existingCard.linkedPageName = page.pageName;
          existingCard.igUserId = ig!.id;
          existingCard.igUsername = ig!.username?.replace(/^@/, '');
          existingCard.igDisplayName = existingCard.displayName;
          existingCard.igAvatarUrl = ig!.avatarUrl || page.avatarUrl;
        }
        existingCard.metaTasks = page.tasks;
        existingCard.metaPermissions = session.diagnostic.permissionsGranted;
        existingCard.metaDiagnostic = {
          ...session.diagnostic,
          diagnosisCode: 'OK',
          recommendedAction: 'none',
          diagnosisSummary:
            session.provider === 'facebook'
              ? `Página "${page.pageName}" atualizada e pronta para publicar.`
              : `${existingCard.handle} vinculado via Página "${page.pageName}".`,
        };
        existingCard.encryptedAccessToken = session.encryptedAccessToken;
        existingCard.encryptedRefreshToken = session.encryptedRefreshToken;
        existingCard.encryptedPageAccessToken = encryptString(page.pageAccessToken);
        existingCard.tokenExpiresAt = session.tokenExpiresAt;
        existingCard.profileFetchError = undefined;
        existingCard.status = 'active';
        existingCard.lastCheckedAt = nowIso;
        await persistAccountToFirestore(req.firebaseIdToken, existingCard, false);
        updatedCount += 1;
        continue;
      }

      const activeSocialCount = db.accounts.filter(
        (a) => a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
      ).length;
      if (activeSocialCount >= plan.maxAccounts) {
        res.status(403).json({
          error: `Seu plano ${plan.name} permite até ${plan.maxAccounts} conta(s). ${addedCount} adicionada(s) antes do limite.`,
        });
        return;
      }

      const newAcc: StoredAccount = {
        id: newId('acc'),
        userId: user.id,
        provider: session.provider,
        handle:
          session.provider === 'facebook'
            ? page.username
              ? `@${page.username}`
              : page.pageName
            : ig!.username
              ? `@${ig!.username.replace(/^@/, '')}`
              : ig!.name || page.pageName,
        displayName:
          session.provider === 'facebook'
            ? page.pageName
            : (ig!.name || ig!.username || page.pageName).slice(0, 120),
        externalId: session.provider === 'facebook' ? page.pageId : ig!.id,
        avatarUrl: session.provider === 'facebook' ? page.avatarUrl : ig!.avatarUrl || page.avatarUrl,
        accountType: session.provider === 'facebook' ? 'page' : 'business',
        pageId: page.pageId,
        linkedPageName: page.pageName,
        igUserId: ig?.id,
        igUsername: ig?.username?.replace(/^@/, ''),
        igDisplayName: ig?.name,
        igAvatarUrl: ig?.avatarUrl || page.avatarUrl,
        metaTasks: page.tasks,
        metaPermissions: session.diagnostic.permissionsGranted,
        metaDiagnostic: {
          ...session.diagnostic,
          diagnosisCode: 'OK',
          recommendedAction: 'none',
          diagnosisSummary:
            session.provider === 'facebook'
              ? `Página "${page.pageName}" vinculada e pronta para publicar.`
              : `${ig!.username ? `@${ig!.username.replace(/^@/, '')}` : page.pageName} vinculado via Página "${page.pageName}".`,
        },
        status: 'active',
        mode: 'oauth',
        encryptedAccessToken: session.encryptedAccessToken,
        encryptedRefreshToken: session.encryptedRefreshToken,
        encryptedPageAccessToken: encryptString(page.pageAccessToken),
        tokenExpiresAt: session.tokenExpiresAt,
        rateLimitRemaining: PROVIDER_META[session.provider].rateLimitPerDay,
        lastCheckedAt: nowIso,
        createdAt: nowIso,
      };
      await persistAccountToFirestore(req.firebaseIdToken, newAcc, true);
      db.accounts.push(newAcc);
      addedCount += 1;
    }

    // Cross-sync linkedPageName/pageId across peer FB/IG accounts of the same user
    for (const page of chosenPages) {
      const igId = page.instagramBusiness?.id;
      for (const peer of db.accounts) {
        if (peer.userId !== user.id || peer.status === 'revoked') continue;
        if (
          peer.provider === 'instagram' &&
          ((peer.pageId && peer.pageId === page.pageId) ||
            (igId && (peer.externalId === igId || peer.igUserId === igId)) ||
            (page.instagramBusiness?.username &&
              peer.igUsername?.toLowerCase() === page.instagramBusiness.username.replace(/^@/, '').toLowerCase()))
        ) {
          if (!peer.pageId || !peer.linkedPageName) {
            peer.pageId = peer.pageId || page.pageId;
            peer.linkedPageName = peer.linkedPageName || page.pageName;
            await persistAccountToFirestore(req.firebaseIdToken, peer, false).catch(() => undefined);
          }
        }
      }
    }

    deleteMetaSelectionSession(session.token);
    addAuditLog(
      'meta_pages_selected',
      `Página(s) Meta vinculada(s) em ${PROVIDER_META[session.provider].shortName}: ${chosenPages.map((p) => p.pageName).join(', ')}.`,
      user.id,
    );
    saveDb();
    res.json({ added: addedCount, updated: updatedCount, dashboard: buildDashboardSnapshot(user, req) });
  });

  const refreshSingleAccount = async (account: StoredAccount, firebaseIdToken?: string) => {
    const now = new Date();
    if (account.mode === 'demo') {
      account.tokenExpiresAt = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000).toISOString();
      account.status = 'active';
      account.lastCheckedAt = now.toISOString();
      await persistAccountToFirestore(firebaseIdToken, account, false);
      return { refreshedProfile: false };
    }

    let currentAccess = '';
    let currentRefresh = '';
    try {
      const { decryptString } = await import('./server/crypto.ts');
      currentAccess = decryptString(account.encryptedAccessToken);
      currentRefresh = decryptString(account.encryptedRefreshToken);
    } catch {
      account.status = 'expired';
      account.profileFetchError = 'Não foi possível descriptografar o token armazenado. Reconecte via OAuth.';
      account.lastCheckedAt = now.toISOString();
      await persistAccountToFirestore(firebaseIdToken, account, false);
      return { refreshedProfile: false };
    }

    const expiresMs = new Date(account.tokenExpiresAt).getTime();
    let activeAccess = currentAccess;
    const refreshed = await refreshProviderToken({
      provider: account.provider,
      refreshToken: currentRefresh,
      currentAccessToken: currentAccess,
      metaAuthFlow: account.metaDiagnostic?.authFlow,
    });
    if (refreshed) {
      activeAccess = refreshed.accessToken;
      account.encryptedAccessToken = encryptString(refreshed.accessToken);
      account.encryptedRefreshToken = encryptString(refreshed.refreshToken);
      account.tokenExpiresAt = new Date(now.getTime() + refreshed.expiresInSec * 1000).toISOString();
      account.status = 'active';
    } else if (!Number.isNaN(expiresMs) && expiresMs <= now.getTime()) {
      account.status = 'expired';
    } else {
      account.status = 'active';
    }

    const { knownPageIds, knownIgIds } = collectUserMetaKnownIds(account.userId);
    const prof = await fetchAccountProfile(account.provider, activeAccess, {
      preferredPageId: account.pageId,
      knownPageIds,
      knownIgIds,
      authFlow: account.metaDiagnostic?.authFlow,
      usedConfigId: account.metaDiagnostic?.usedConfigId,
      longLivedExchanged: account.metaDiagnostic?.longLivedExchanged ?? Boolean(refreshed),
    });
    if (!prof.profileFetchError) {
      account.handle = prof.handle;
      account.displayName = prof.displayName;
      account.externalId = prof.externalId;
      account.avatarUrl = prof.avatarUrl;
      account.accountType = prof.accountType;
      account.pageId = prof.pageId || account.pageId;
      account.linkedPageName = prof.linkedPageName || account.linkedPageName;
      account.igUserId = prof.igUserId;
      account.igUsername = prof.igUsername;
      account.igDisplayName = prof.igDisplayName;
      account.igAvatarUrl = prof.igAvatarUrl;
      account.metaTasks = prof.metaTasks;
      account.metaPermissions =
        prof.metaPermissions ?? (account.provider === 'tiktok' ? account.metaPermissions : undefined);
      account.metaDiagnostic = prof.metaDiagnostic;
      account.profileFetchError = undefined;
      if (prof.pageAccessToken) {
        account.encryptedPageAccessToken = encryptString(prof.pageAccessToken);
      }
    } else {
      // Preserve valid existing linked Page identity while updating diagnostics and syncing missing fields
      if (account.provider === 'instagram') {
        account.externalId = prof.externalId || account.externalId;
        account.pageId = prof.pageId || account.pageId;
        if (prof.handle && !prof.handle.includes('sem vínculo')) account.handle = prof.handle;
        account.linkedPageName = prof.linkedPageName || account.linkedPageName;
        account.igUserId = prof.igUserId || account.igUserId;
        account.igUsername = prof.igUsername || account.igUsername;
        account.igDisplayName = prof.igDisplayName || account.igDisplayName;
        account.igAvatarUrl = prof.igAvatarUrl || account.igAvatarUrl;
        account.metaTasks = prof.metaTasks || account.metaTasks;
        account.metaPermissions = prof.metaPermissions;
        account.metaDiagnostic = prof.metaDiagnostic;
        if (prof.pageAccessToken) {
          account.encryptedPageAccessToken = encryptString(prof.pageAccessToken);
        }
        if (prof.displayName && prof.displayName !== 'Instagram Profissional') {
          account.displayName = prof.displayName;
        }
        if (prof.avatarUrl) account.avatarUrl = prof.avatarUrl;
      } else if (account.provider === 'facebook') {
        account.pageId = prof.pageId || account.pageId;
        account.externalId = prof.externalId || account.externalId;
        account.accountType = prof.accountType || account.accountType || 'personal';
        if (prof.handle && prof.handle !== 'Sem Página selecionada') account.handle = prof.handle;
        account.linkedPageName = prof.linkedPageName || account.linkedPageName;
        account.igUserId = prof.igUserId || account.igUserId;
        account.igUsername = prof.igUsername || account.igUsername;
        account.igDisplayName = prof.igDisplayName || account.igDisplayName;
        account.igAvatarUrl = prof.igAvatarUrl || account.igAvatarUrl;
        account.metaTasks = prof.metaTasks || account.metaTasks;
        account.metaPermissions = prof.metaPermissions;
        account.metaDiagnostic = prof.metaDiagnostic;
        if (prof.pageAccessToken) {
          account.encryptedPageAccessToken = encryptString(prof.pageAccessToken);
        }
        if (prof.displayName && prof.displayName !== 'Página do Facebook') {
          account.displayName = prof.displayName;
        }
        if (prof.avatarUrl) account.avatarUrl = prof.avatarUrl;
      } else if (account.provider === 'linkedin') {
        if (account.handle.includes('@') || account.handle.endsWith('_oauth')) {
          account.handle = prof.handle;
        }
        if (prof.displayName && prof.displayName !== 'LinkedIn') {
          account.displayName = prof.displayName;
        }
        if (prof.avatarUrl) account.avatarUrl = prof.avatarUrl;
      } else if (account.provider === 'google_drive') {
        account.handle = prof.handle;
        account.displayName = prof.displayName;
      } else {
        if (prof.externalId && !account.externalId) account.externalId = prof.externalId;
        if (prof.avatarUrl && !account.avatarUrl) account.avatarUrl = prof.avatarUrl;
        if (prof.accountType && !account.accountType) account.accountType = prof.accountType;
        if (
          (account.handle.endsWith('_oauth') || account.handle === '@youtube_canal' || account.handle === '@linkedin_perfil') &&
          prof.displayName
        ) {
          account.displayName = prof.displayName;
          account.handle = prof.handle;
        }
      }
      account.profileFetchError = prof.profileFetchError;
    }

    // Cross-link linkedPageName from peer user accounts if missing
    if (account.provider === 'instagram' && !account.linkedPageName) {
      const db = getDb();
      const matchingFb = db.accounts.find(
        (a) =>
          a.userId === account.userId &&
          a.provider === 'facebook' &&
          a.status !== 'revoked' &&
          ((account.pageId && a.pageId === account.pageId) ||
            (account.externalId && a.igUserId === account.externalId) ||
            (account.igUsername && a.igUsername?.toLowerCase() === account.igUsername.toLowerCase())),
      );
      if (matchingFb) {
        account.pageId = account.pageId || matchingFb.pageId;
        account.linkedPageName = matchingFb.linkedPageName || matchingFb.displayName;
      }
    }

    account.lastCheckedAt = now.toISOString();
    await persistAccountToFirestore(firebaseIdToken, account, false);
    return { refreshedProfile: !prof.profileFetchError };
  };

  app.get('/api/accounts/:id/meta-pages', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const account = db.accounts.find((a) => a.id === req.params.id && a.userId === user.id);
    if (!account) {
      res.status(404).json({ error: 'Conta vinculada não encontrada.' });
      return;
    }
    if (account.provider !== 'facebook' && account.provider !== 'instagram') {
      res.status(400).json({ error: 'Listagem de Páginas disponível apenas para Facebook e Instagram.' });
      return;
    }
    if (account.mode !== 'oauth') {
      res.status(400).json({ error: 'Conecte via OAuth oficial da Meta para listar suas Páginas reais.' });
      return;
    }

    let accessToken = '';
    try {
      const { decryptString } = await import('./server/crypto.ts');
      accessToken = decryptString(account.encryptedAccessToken);
    } catch {
      res.status(400).json({ error: 'Não foi possível ler o token desta conta. Reconecte via OAuth.' });
      return;
    }

    const { knownPageIds, knownIgIds } = collectUserMetaKnownIds(user.id);
    const metaResult = await fetchMetaAuthorizedPages(accessToken, {
      provider: account.provider,
      authFlow: account.metaDiagnostic?.authFlow,
      usedConfigId: account.metaDiagnostic?.usedConfigId,
      longLivedExchanged: account.metaDiagnostic?.longLivedExchanged,
      knownPageIds,
      knownIgIds,
    });
    account.metaDiagnostic = metaResult.diagnostic;
    account.metaPermissions = metaResult.diagnostic.permissionsGranted;
    account.lastCheckedAt = new Date().toISOString();
    await persistAccountToFirestore(req.firebaseIdToken, account, false).catch(() => undefined);
    saveDb();

    const sameProvider = db.accounts.filter(
      (a) => a.userId === user.id && a.provider === account.provider && a.status !== 'revoked',
    );
    const alreadyLinkedPageIds = Array.from(
      new Set(sameProvider.map((a) => a.pageId).filter((v): v is string => Boolean(v))),
    );
    const alreadyLinkedIgIds = Array.from(
      new Set(sameProvider.flatMap((a) => [a.igUserId, a.externalId]).filter((v): v is string => Boolean(v))),
    );

    res.json({
      provider: account.provider,
      currentPageId: account.pageId,
      currentExternalId: account.externalId,
      alreadyLinkedPageIds,
      alreadyLinkedIgIds,
      error: metaResult.error,
      diagnostic: metaResult.diagnostic,
      pages: metaResult.pages.map(({ pageAccessToken: _omit, ...publicPage }) => publicPage),
    });
  });

  app.get('/api/accounts/:id/meta-diagnostic', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const account = db.accounts.find((a) => a.id === req.params.id && a.userId === user.id);
    if (!account) {
      res.status(404).json({ error: 'Conta vinculada não encontrada.' });
      return;
    }
    if (account.provider !== 'facebook' && account.provider !== 'instagram') {
      res.status(400).json({ error: 'Diagnóstico Meta disponível apenas para Facebook e Instagram.' });
      return;
    }
    if (account.mode !== 'oauth') {
      res.status(400).json({ error: 'Conecte via OAuth oficial da Meta para diagnosticar o token.' });
      return;
    }

    let accessToken = '';
    try {
      const { decryptString } = await import('./server/crypto.ts');
      accessToken = decryptString(account.encryptedAccessToken);
    } catch {
      res.status(400).json({ error: 'Token da conta inválido. Reconecte via OAuth.' });
      return;
    }

    const { knownPageIds, knownIgIds } = collectUserMetaKnownIds(user.id);
    const metaResult = await fetchMetaAuthorizedPages(accessToken, {
      provider: account.provider,
      authFlow: account.metaDiagnostic?.authFlow,
      usedConfigId: account.metaDiagnostic?.usedConfigId,
      longLivedExchanged: account.metaDiagnostic?.longLivedExchanged,
      knownPageIds,
      knownIgIds,
    });
    account.metaDiagnostic = metaResult.diagnostic;
    account.metaPermissions = metaResult.diagnostic.permissionsGranted;
    account.lastCheckedAt = new Date().toISOString();
    await persistAccountToFirestore(req.firebaseIdToken, account, false);
    saveDb();

    res.json({
      account: toPublicAccount(account),
      diagnostic: metaResult.diagnostic,
      error: metaResult.error,
      pages: metaResult.pages.map(({ pageAccessToken: _omit, ...publicPage }) => publicPage),
    });
  });

  app.post('/api/accounts/:id/select-pages', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const account = db.accounts.find((a) => a.id === req.params.id && a.userId === user.id);
    if (!account) {
      res.status(404).json({ error: 'Conta vinculada não encontrada.' });
      return;
    }
    if (account.provider !== 'facebook' && account.provider !== 'instagram') {
      res.status(400).json({ error: 'Seleção de Páginas disponível apenas para Facebook e Instagram.' });
      return;
    }
    const pageIds = Array.isArray(req.body?.pageIds)
      ? Array.from(new Set((req.body.pageIds as unknown[]).map((v) => String(v).trim()).filter(Boolean)))
      : [];
    if (pageIds.length === 0) {
      res.status(400).json({ error: 'Selecione ao menos uma Página autorizada.' });
      return;
    }

    let accessToken = '';
    try {
      const { decryptString } = await import('./server/crypto.ts');
      accessToken = decryptString(account.encryptedAccessToken);
    } catch {
      res.status(400).json({ error: 'Token da conta inválido. Reconecte via OAuth.' });
      return;
    }

    const { knownPageIds, knownIgIds } = collectUserMetaKnownIds(user.id);
    const metaResult = await fetchMetaAuthorizedPages(accessToken, {
      provider: account.provider,
      authFlow: account.metaDiagnostic?.authFlow,
      usedConfigId: account.metaDiagnostic?.usedConfigId,
      longLivedExchanged: account.metaDiagnostic?.longLivedExchanged,
      knownPageIds,
      knownIgIds,
    });
    const chosenPages = metaResult.pages.filter((p) => pageIds.includes(p.pageId));
    if (chosenPages.length === 0) {
      res.status(404).json({
        error:
          metaResult.error ||
          'Nenhuma das Páginas selecionadas foi retornada pela Meta. Use "Reconectar escolhendo Página".',
      });
      return;
    }

    if (account.provider === 'instagram') {
      const validIgPages = chosenPages.filter((p) => Boolean(p.instagramBusiness?.id));
      if (validIgPages.length === 0) {
        res.status(400).json({
          error:
            'A(s) Página(s) selecionada(s) não possuem conta Instagram Profissional conectada no Meta Central de Contas.',
        });
        return;
      }
      chosenPages.splice(0, chosenPages.length, ...validIgPages);
    }

    const nowIso = new Date().toISOString();
    const applyPageToAccount = (target: StoredAccount, page: (typeof chosenPages)[number]) => {
      const ig = page.instagramBusiness;
      if (account.provider === 'facebook') {
        target.displayName = page.pageName;
        target.handle = page.username ? `@${page.username}` : page.pageName;
        target.externalId = page.pageId;
        target.pageId = page.pageId;
        target.avatarUrl = page.avatarUrl;
        target.accountType = 'page';
        target.linkedPageName = page.pageName;
        target.igUserId = ig?.id;
        target.igUsername = ig?.username?.replace(/^@/, '');
        target.igDisplayName = ig?.name;
        target.igAvatarUrl = ig?.avatarUrl;
      } else {
        target.displayName = (ig!.name || ig!.username || page.pageName).slice(0, 120);
        target.handle = ig!.username ? `@${ig!.username.replace(/^@/, '')}` : target.displayName;
        target.externalId = ig!.id;
        target.pageId = page.pageId;
        target.avatarUrl = ig!.avatarUrl || page.avatarUrl;
        target.accountType = 'business';
        target.linkedPageName = page.pageName;
        target.igUserId = ig!.id;
        target.igUsername = ig!.username?.replace(/^@/, '');
        target.igDisplayName = target.displayName;
        target.igAvatarUrl = ig!.avatarUrl || page.avatarUrl;
      }
      target.metaTasks = page.tasks;
      target.metaPermissions = metaResult.diagnostic.permissionsGranted;
      target.metaDiagnostic = {
        ...metaResult.diagnostic,
        diagnosisCode:
          metaResult.diagnostic.diagnosisCode === 'MISSING_PAGES_MANAGE_POSTS' ||
          metaResult.diagnostic.diagnosisCode === 'MISSING_IG_PUBLISH_PERMISSION'
            ? metaResult.diagnostic.diagnosisCode
            : 'OK',
        recommendedAction:
          metaResult.diagnostic.diagnosisCode === 'MISSING_PAGES_MANAGE_POSTS' ||
          metaResult.diagnostic.diagnosisCode === 'MISSING_IG_PUBLISH_PERMISSION'
            ? 'reconnect_grant_permission'
            : 'none',
        diagnosisSummary:
          account.provider === 'facebook'
            ? `Página "${page.pageName}" selecionada e pronta para publicar.`
            : `${target.handle} vinculado via Página "${page.pageName}".`,
      };
      target.encryptedPageAccessToken = encryptString(page.pageAccessToken);
      target.profileFetchError = undefined;
      target.status = 'active';
      target.lastCheckedAt = nowIso;
    };

    // STRICT IDENTITY GUARD: Never overwrite an existing valid Instagram (e.g. @avatix_ia)
    // or Facebook Page (e.g. Avatix) with a different official ID!
    const matchingPageForOrigin = chosenPages.find((p) =>
      account.provider === 'facebook'
        ? account.pageId === p.pageId || account.externalId === p.pageId
        : Boolean(p.instagramBusiness?.id && (account.externalId === p.instagramBusiness.id || account.igUserId === p.instagramBusiness.id)),
    );
    const originIsUnbound =
      account.provider === 'facebook'
        ? !account.pageId && !account.externalId
        : !account.externalId;
    const firstForOrigin = matchingPageForOrigin || (originIsUnbound ? chosenPages[0] : undefined);
    const remainingPages = firstForOrigin
      ? chosenPages.filter((p) => p.pageId !== firstForOrigin.pageId)
      : chosenPages;

    let updatedCount = 0;
    if (firstForOrigin) {
      if (account.provider === 'facebook' && (firstForOrigin.pendingToken || !firstForOrigin.pageAccessToken)) {
        res.status(400).json({
          error: `A Página "${firstForOrigin.pageName}" está sem token de publicação da Meta. Clique em "Reconectar incluindo a empresa desta Página".`,
        });
        return;
      }
      applyPageToAccount(account, firstForOrigin);
      await persistAccountToFirestore(req.firebaseIdToken, account, false);
      updatedCount += 1;
    }

    let addedCount = 0;
    const plan = getUserPlan(user);
    for (const extraPage of remainingPages) {
      if (account.provider === 'facebook' && (extraPage.pendingToken || !extraPage.pageAccessToken)) {
        continue;
      }
      const alreadyLinked = db.accounts.find(
        (a) =>
          a.userId === user.id &&
          a.provider === account.provider &&
          a.status !== 'revoked' &&
          (account.provider === 'facebook'
            ? a.pageId === extraPage.pageId || a.externalId === extraPage.pageId
            : Boolean(
                extraPage.instagramBusiness?.id &&
                  (a.externalId === extraPage.instagramBusiness.id ||
                    a.igUserId === extraPage.instagramBusiness.id),
              )),
      );
      if (alreadyLinked) {
        applyPageToAccount(alreadyLinked, extraPage);
        await persistAccountToFirestore(req.firebaseIdToken, alreadyLinked, false);
        updatedCount += 1;
        continue;
      }

      const activeSocialCount = db.accounts.filter(
        (a) => a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
      ).length;
      if (activeSocialCount >= plan.maxAccounts) {
        break;
      }

      const newAcc: StoredAccount = {
        id: newId('acc'),
        userId: user.id,
        provider: account.provider,
        handle: '',
        displayName: '',
        status: 'active',
        mode: 'oauth',
        encryptedAccessToken: account.encryptedAccessToken,
        encryptedRefreshToken: account.encryptedRefreshToken,
        tokenExpiresAt: account.tokenExpiresAt,
        rateLimitRemaining: PROVIDER_META[account.provider].rateLimitPerDay,
        lastCheckedAt: nowIso,
        createdAt: nowIso,
      };
      applyPageToAccount(newAcc, extraPage);
      await persistAccountToFirestore(req.firebaseIdToken, newAcc, true);
      db.accounts.push(newAcc);
      addedCount += 1;
    }

    const relinkFromPage = relinkAccountOnPosts(user.id, account);
    for (const pid of relinkFromPage.updatedPostIds) {
      const updatedPost = db.posts.find((p) => p.id === pid);
      if (updatedPost) await persistPostToFirestore(req.firebaseIdToken, updatedPost, false);
    }
    addAuditLog(
      'meta_pages_selected',
      `Página(s) Meta configurada(s) em ${PROVIDER_META[account.provider].shortName}: ${chosenPages.map((p) => p.pageName).join(', ')}.`,
      user.id,
    );
    saveDb();
    res.json({ updated: updatedCount, added: addedCount, relinkedPostsCount: relinkFromPage.relinkedPostsCount, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/accounts/refresh-all', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const accounts = db.accounts.filter((a) => a.userId === user.id && a.status !== 'revoked');
    let updatedProfiles = 0;
    for (const acc of accounts) {
      const outcome = await refreshSingleAccount(acc, req.firebaseIdToken);
      if (outcome.refreshedProfile) updatedProfiles += 1;
    }
    addAuditLog(
      'account_refreshed',
      `Atualização em lote executada (${accounts.length} conta(s), ${updatedProfiles} perfil(is) oficial(is) sincronizado(s)).`,
      user.id,
    );
    saveDb();
    res.json({ updatedProfiles, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/accounts/:id/refresh', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const account = db.accounts.find((a) => a.id === req.params.id && a.userId === user.id);
    if (!account) {
      res.status(404).json({ error: 'Conta vinculada não encontrada.' });
      return;
    }
    const outcome = await refreshSingleAccount(account, req.firebaseIdToken);
    addAuditLog(
      'account_refreshed',
      `Conta ${PROVIDER_META[account.provider].shortName} (${account.displayName}) atualizada.`,
      user.id,
    );
    saveDb();
    res.json({
      account: toPublicAccount(account),
      refreshedProfile: outcome.refreshedProfile,
      dashboard: buildDashboardSnapshot(user, req),
    });
  });

  // ---- Secure Manual Facebook Page ID/Link Fallback ----
  app.post('/api/accounts/meta-manual/preview', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const rawInput = String(req.body?.input || '').trim();
    if (!rawInput) {
      res.status(400).json({ error: 'Informe o ID numérico ou o link oficial da Página do Facebook.' });
      return;
    }
    const db = getDb();
    const metaAccounts = db.accounts
      .filter(
        (a) =>
          a.userId === user.id &&
          (a.provider === 'facebook' || a.provider === 'instagram') &&
          a.status !== 'revoked' &&
          Boolean(a.encryptedAccessToken),
      )
      .sort((a, b) => (Date.parse(b.lastCheckedAt || '') || 0) - (Date.parse(a.lastCheckedAt || '') || 0));

    if (metaAccounts.length === 0) {
      res.status(400).json({
        error: 'Conecte ao menos uma conta Facebook ou Instagram via OAuth antes de validar uma Página pelo ID/link.',
      });
      return;
    }

    const { decryptString } = await import('./server/crypto.ts');
    const tokenPairs: Array<{ token: string; acc: StoredAccount }> = [];
    for (const acc of metaAccounts) {
      try {
        const tok = decryptString(acc.encryptedAccessToken);
        if (tok && !tokenPairs.some((tp) => tp.token === tok)) {
          tokenPairs.push({ token: tok, acc });
        }
      } catch {
        // skip unreadable token
      }
    }

    const lookup = await lookupManualMetaPageByInput(
      rawInput,
      tokenPairs.map((tp) => tp.token),
    );
    if (!lookup.ok || !lookup.page) {
      res.status(400).json({
        error: lookup.error || 'Não foi possível validar essa Página na API oficial da Meta.',
      });
      return;
    }

    const matchedSource = tokenPairs.find((tp) => tp.token === lookup.tokenUsed)?.acc || metaAccounts[0];
    const previewSession = createManualMetaPreviewSession({
      userId: user.id,
      page: lookup.page,
      encryptedUserToken: matchedSource.encryptedAccessToken,
      encryptedRefreshToken: matchedSource.encryptedRefreshToken,
      tokenExpiresAt: matchedSource.tokenExpiresAt,
      sourceInputMasked: lookup.identifierMasked || maskMetaTargetId(lookup.page.pageId),
    });

    const alreadyLinked = db.accounts.some(
      (a) =>
        a.userId === user.id &&
        a.provider === 'facebook' &&
        a.status !== 'revoked' &&
        (a.pageId === lookup.page!.pageId || a.externalId === lookup.page!.pageId),
    );

    const { pageAccessToken: _omit, ...publicPage } = lookup.page;
    res.json({
      previewToken: previewSession.token,
      alreadyLinked,
      page: {
        ...publicPage,
        pageIdMasked: maskMetaTargetId(lookup.page.pageId),
      },
    });
  });

  app.post('/api/accounts/meta-manual/confirm', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const previewToken = String(req.body?.previewToken || '').trim();
    const session = getManualMetaPreviewSession(previewToken, user.id);
    if (!session) {
      res.status(404).json({ error: 'Prévia expirada. Valide novamente o ID ou link da Página.' });
      return;
    }
    const page = session.page;
    if (page.pendingToken || !page.hasDedicatedPageToken || !page.pageAccessToken) {
      res.status(400).json({
        error: `A Página "${page.pageName}" foi encontrada, mas a Meta não liberou o token de publicação. Clique em "Reconectar incluindo a empresa desta Página".`,
      });
      return;
    }

    const db = getDb();
    const nowIso = new Date().toISOString();
    const existing = db.accounts.find(
      (a) =>
        a.userId === user.id &&
        a.provider === 'facebook' &&
        a.status !== 'revoked' &&
        (a.pageId === page.pageId || a.externalId === page.pageId),
    );

    if (existing) {
      existing.displayName = page.pageName;
      existing.handle = page.username ? `@${page.username}` : page.pageName;
      existing.externalId = page.pageId;
      existing.pageId = page.pageId;
      existing.linkedPageName = page.pageName;
      existing.avatarUrl = page.avatarUrl || existing.avatarUrl;
      existing.accountType = 'page';
      existing.igUserId = page.instagramBusiness?.id || existing.igUserId;
      existing.igUsername = page.instagramBusiness?.username || existing.igUsername;
      existing.igDisplayName = page.instagramBusiness?.name || existing.igDisplayName;
      existing.igAvatarUrl = page.instagramBusiness?.avatarUrl || existing.igAvatarUrl;
      existing.encryptedAccessToken = session.encryptedUserToken;
      existing.encryptedRefreshToken = session.encryptedRefreshToken;
      existing.encryptedPageAccessToken = encryptString(page.pageAccessToken);
      existing.tokenExpiresAt = session.tokenExpiresAt;
      existing.profileFetchError = undefined;
      existing.status = 'active';
      existing.lastCheckedAt = nowIso;
      await persistAccountToFirestore(req.firebaseIdToken, existing, false);
      deleteManualMetaPreviewSession(previewToken);
      addAuditLog('meta_manual_page_updated', `Página Facebook "${page.pageName}" atualizada após validação manual.`, user.id);
      saveDb();
      res.json({ updated: 1, added: 0, dashboard: buildDashboardSnapshot(user, req) });
      return;
    }

    const plan = getUserPlan(user);
    const activeSocialCount = db.accounts.filter(
      (a) => a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
    ).length;
    if (activeSocialCount >= plan.maxAccounts) {
      res.status(403).json({
        error: `Seu plano ${plan.name} permite até ${plan.maxAccounts} conta(s) vinculada(s). Faça upgrade ou desvincule uma conta antiga.`,
      });
      return;
    }

    const newAcc: StoredAccount = {
      id: newId('acc'),
      userId: user.id,
      provider: 'facebook',
      handle: page.username ? `@${page.username}` : page.pageName,
      displayName: page.pageName,
      externalId: page.pageId,
      avatarUrl: page.avatarUrl,
      accountType: 'page',
      pageId: page.pageId,
      linkedPageName: page.pageName,
      igUserId: page.instagramBusiness?.id,
      igUsername: page.instagramBusiness?.username,
      igDisplayName: page.instagramBusiness?.name,
      igAvatarUrl: page.instagramBusiness?.avatarUrl,
      status: 'active',
      mode: 'oauth',
      encryptedAccessToken: session.encryptedUserToken,
      encryptedRefreshToken: session.encryptedRefreshToken,
      encryptedPageAccessToken: encryptString(page.pageAccessToken),
      tokenExpiresAt: session.tokenExpiresAt,
      rateLimitRemaining: PROVIDER_META.facebook.rateLimitPerDay,
      lastCheckedAt: nowIso,
      createdAt: nowIso,
      metaDiagnostic: {
        checkedAt: nowIso,
        authFlow: 'facebook_oauth_classic',
        permissionsGranted: [],
        permissionsDeclined: [],
        granularScopes: [],
        routes: [{ route: 'manual_lookup', count: 1, status: 'ok' }],
        targetDiagnostics: [
          {
            targetIdMasked: maskMetaTargetId(page.pageId),
            scopeOrRoute: 'manual_lookup',
            pageName: page.pageName,
            status: 'card_created',
            becameCard: true,
            hasPageToken: true,
          },
        ],
        totalUniquePages: 1,
        pagesWithInstagram: page.instagramBusiness?.id ? 1 : 0,
        diagnosisCode: 'OK',
        diagnosisSummary: `Página "${page.pageName}" validada manualmente na Meta e pronta para publicar.`,
        recommendedAction: 'none',
      },
    };
    await persistAccountToFirestore(req.firebaseIdToken, newAcc, true);
    db.accounts.push(newAcc);
    deleteManualMetaPreviewSession(previewToken);
    addAuditLog('meta_manual_page_added', `Página Facebook "${page.pageName}" vinculada após validação manual.`, user.id);
    saveDb();
    res.status(201).json({ updated: 0, added: 1, dashboard: buildDashboardSnapshot(user, req) });
  });

  // ---- Safe deduplication preserving scheduled posts ----
  app.post('/api/accounts/deduplicate', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const userAccounts = db.accounts.filter((a) => a.userId === user.id && a.status !== 'revoked');
    const score = (a: StoredAccount): number => {
      let s = 0;
      if (a.status === 'active') s += 100;
      if (a.pageId) s += 20;
      if (a.linkedPageName) s += 15;
      if (a.encryptedPageAccessToken) s += 30;
      if (!a.profileFetchError) s += 10;
      if (a.handle?.startsWith('@')) s += 5;
      return s;
    };

    const grouped = new Map<string, StoredAccount[]>();
    for (const acc of userAccounts) {
      const ext = String(acc.externalId || '').trim();
      if (!ext) continue;
      const key = `${acc.provider}::${ext}`;
      const list = grouped.get(key) || [];
      list.push(acc);
      grouped.set(key, list);
    }

    let removedCount = 0;
    const remap = new Map<string, string>();
    for (const list of grouped.values()) {
      if (list.length <= 1) continue;
      list.sort((a, b) => {
        const diff = score(b) - score(a);
        if (diff !== 0) return diff;
        return (Date.parse(b.lastCheckedAt || '') || 0) - (Date.parse(a.lastCheckedAt || '') || 0);
      });
      const keeper = list[0];
      for (const dup of list.slice(1)) {
        remap.set(dup.id, keeper.id);
        await deleteAccountFromFirestore(req.firebaseIdToken, user.id, dup.id);
        db.accounts = db.accounts.filter((a) => a.id !== dup.id);
        removedCount += 1;
      }
    }

    if (remap.size > 0) {
      for (const post of db.posts) {
        if (post.userId !== user.id) continue;
        let changed = false;
        const nextIds = Array.from(
          new Set(
            post.accountIds.map((id) => {
              const target = remap.get(id);
              if (target) {
                changed = true;
                return target;
              }
              return id;
            }),
          ),
        );
        if (changed) {
          post.accountIds = nextIds;
          post.updatedAt = new Date().toISOString();
          if (post.status !== 'published') {
            await persistPostToFirestore(req.firebaseIdToken, post, false);
          }
        }
      }
      addAuditLog('accounts_deduplicated', `${removedCount} card(s) duplicado(s) consolidado(s) preservando agendamentos.`, user.id);
      saveDb();
    }

    res.json({ removedCount, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/accounts/:id/simulate-expiry', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const account = db.accounts.find((a) => a.id === req.params.id && a.userId === user.id);
    if (!account) {
      res.status(404).json({ error: 'Conta não encontrada.' });
      return;
    }
    account.status = req.body?.expired ? 'expired' : 'expiring_soon';
    account.tokenExpiresAt = req.body?.expired
      ? new Date(Date.now() - 3600_000).toISOString()
      : new Date(Date.now() + 48 * 3600_000).toISOString();
    account.lastCheckedAt = new Date().toISOString();
    await persistAccountToFirestore(req.firebaseIdToken, account, false);
    saveDb();
    res.json({ account: toPublicAccount(account), dashboard: buildDashboardSnapshot(user, req) });
  });

  app.delete('/api/accounts/:id', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const idx = db.accounts.findIndex((a) => a.id === req.params.id && a.userId === user.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Conta vinculada não encontrada.' });
      return;
    }
    const [removed] = db.accounts.splice(idx, 1);
    await deleteAccountFromFirestore(req.firebaseIdToken, user.id, removed.id);
    // Remove accountId from scheduled posts so nothing breaks silently
    for (const post of db.posts) {
      if (post.userId === user.id && post.accountIds.includes(removed.id)) {
        post.accountIds = post.accountIds.filter((id) => id !== removed.id);
        post.updatedAt = new Date().toISOString();
        if (post.status !== 'published') {
          await persistPostToFirestore(req.firebaseIdToken, post, false);
        }
      }
    }
    addAuditLog(
      'account_revoked',
      `Conta ${PROVIDER_META[removed.provider].shortName} (${removed.handle}) desvinculada e token destruído.`,
      user.id,
    );
    saveDb();
    res.json({ ok: true, dashboard: buildDashboardSnapshot(user, req) });
  });

  // ---- Chunked Resumable Media Upload (4 MB parts, streaming disk + AES-256-GCM) ----
  app.post('/api/media/upload/init', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const plan = getUserPlan(user);
    const storage = computeStorageSummary(user.id, plan);
    const limits = computeUploadLimits(user, plan, storage, ALLOWED_IMAGE_MIMES, ALLOWED_VIDEO_MIMES);

    const filename = path.basename(String(req.body?.filename || '').trim()).slice(0, 120);
    const rawMime = String(req.body?.mimeType || '').trim();
    const totalBytes = Number(req.body?.totalBytes);
    const lastModified = Number(req.body?.lastModified) || 0;
    const durationSec =
      typeof req.body?.durationSec === 'number' && Number.isFinite(req.body.durationSec)
        ? req.body.durationSec
        : undefined;
    const width =
      typeof req.body?.width === 'number' && Number.isFinite(req.body.width) ? req.body.width : undefined;
    const height =
      typeof req.body?.height === 'number' && Number.isFinite(req.body.height) ? req.body.height : undefined;
    const aspectRatioLabel =
      typeof req.body?.aspectRatioLabel === 'string' ? req.body.aspectRatioLabel.slice(0, 24) : undefined;
    const isVertical916 =
      typeof req.body?.isVertical916 === 'boolean' ? req.body.isVertical916 : undefined;
    const thumbDataUrl = typeof req.body?.thumbDataUrl === 'string' ? req.body.thumbDataUrl : undefined;

    if (!filename || !Number.isFinite(totalBytes) || totalBytes <= 0) {
      logUploadTechnicalEvent({
        stage: 'init',
        status: 'rejected',
        userId: user.id,
        sizeBytes: Number.isFinite(totalBytes) ? totalBytes : undefined,
        mimeType: rawMime,
        code: 'INVALID_INIT',
        message: 'Nome do arquivo ou tamanho inválido.',
      });
      res.status(400).json({
        code: 'INVALID_FILE',
        error: 'Arquivo inválido ou vazio. Escolha uma foto ou vídeo válido.',
      });
      return;
    }

    const resolvedMime = resolveSafeMimeType(filename, rawMime);
    if (!resolvedMime) {
      logUploadTechnicalEvent({
        stage: 'init',
        status: 'rejected',
        userId: user.id,
        sizeBytes: totalBytes,
        mimeType: rawMime || path.extname(filename),
        code: 'FORMAT_NOT_SUPPORTED',
        message: 'Formato não permitido.',
      });
      res.status(415).json({
        code: 'FORMAT_NOT_SUPPORTED',
        error: `Formato não aceito (${rawMime || path.extname(filename) || 'desconhecido'}). Envie JPG, PNG, WEBP, GIF, MP4, MOV ou WEBM.`,
      });
      return;
    }

    if (totalBytes > limits.maxFileSizeBytes) {
      const fileMb = (totalBytes / (1024 * 1024)).toFixed(1).replace('.', ',');
      logUploadTechnicalEvent({
        stage: 'init',
        status: 'rejected',
        userId: user.id,
        sizeBytes: totalBytes,
        mimeType: resolvedMime,
        durationSec,
        code: 'FILE_TOO_LARGE',
        message: `Excede limite do plano (${limits.maxFileSizeMb} MB).`,
      });
      res.status(413).json({
        code: 'FILE_TOO_LARGE',
        error: `Arquivo grande demais (${fileMb} MB). O limite por arquivo no seu plano ${plan.name} é de ${limits.maxFileSizeMb} MB.`,
        maxFileSizeBytes: limits.maxFileSizeBytes,
        maxFileSizeMb: limits.maxFileSizeMb,
      });
      return;
    }

    const durationErr = validateVideoDurationServer(durationSec);
    if (durationErr) {
      logUploadTechnicalEvent({
        stage: 'init',
        status: 'rejected',
        userId: user.id,
        sizeBytes: totalBytes,
        mimeType: resolvedMime,
        durationSec,
        code: 'DURATION_TOO_LONG',
        message: durationErr,
      });
      res.status(400).json({ code: 'DURATION_TOO_LONG', error: durationErr });
      return;
    }

    if (storage.usedBytes + totalBytes > storage.limitBytes) {
      const freeMb = (Math.max(0, storage.limitBytes - storage.usedBytes) / (1024 * 1024))
        .toFixed(1)
        .replace('.', ',');
      const fileMb = (totalBytes / (1024 * 1024)).toFixed(1).replace('.', ',');
      logUploadTechnicalEvent({
        stage: 'init',
        status: 'rejected',
        userId: user.id,
        sizeBytes: totalBytes,
        mimeType: resolvedMime,
        code: 'STORAGE_FULL',
        message: `Espaço insuficiente no plano (${freeMb} MB livres).`,
      });
      res.status(403).json({
        code: 'STORAGE_FULL',
        error: `Espaço insuficiente no plano ${plan.name}: este arquivo tem ${fileMb} MB, mas restam ${freeMb} MB livres.`,
      });
      return;
    }

    try {
      const { meta, resumed } = createChunkedUploadSession({
        userId: user.id,
        filename,
        mimeType: resolvedMime,
        totalBytes,
        lastModified,
        thumbDataUrl,
        width,
        height,
        durationSec,
        aspectRatioLabel,
        isVertical916,
      });

      if (meta.status === 'completed' && meta.completedMediaId) {
        const db = getDb();
        const existingMedia = db.media.find(
          (m) => m.id === meta.completedMediaId && m.userId === user.id,
        );
        if (existingMedia) {
          logUploadTechnicalEvent({
            stage: 'init',
            status: 'ok',
            uploadId: meta.uploadId,
            userId: user.id,
            sizeBytes: meta.totalBytes,
            mimeType: meta.mimeType,
            message: 'Upload já concluído anteriormente (idempotente).',
          });
          res.json({
            uploadId: meta.uploadId,
            alreadyCompleted: true,
            resumed: true,
            chunkSizeBytes: meta.chunkSizeBytes,
            totalChunks: meta.totalChunks,
            uploadedChunks: Array.from({ length: meta.totalChunks }, (_, i) => i),
            receivedBytes: meta.totalBytes,
            media: toPublicMedia(existingMedia),
            dashboard: buildDashboardSnapshot(user, req),
          });
          return;
        }
      }

      const summary = computeUploadedChunkSummary(meta);
      logUploadTechnicalEvent({
        stage: 'init',
        status: 'ok',
        uploadId: meta.uploadId,
        userId: user.id,
        sizeBytes: meta.totalBytes,
        mimeType: meta.mimeType,
        durationSec: meta.durationSec,
        totalChunks: meta.totalChunks,
        message: resumed
          ? `Sessão retomada (${summary.uploadedChunks.length}/${meta.totalChunks} partes já recebidas).`
          : `Sessão iniciada (${meta.totalChunks} partes de ${(meta.chunkSizeBytes / (1024 * 1024)).toFixed(0)} MB).`,
      });
      res.status(resumed ? 200 : 201).json({
        uploadId: meta.uploadId,
        alreadyCompleted: false,
        resumed,
        chunkSizeBytes: meta.chunkSizeBytes,
        totalChunks: meta.totalChunks,
        uploadedChunks: summary.uploadedChunks,
        receivedBytes: summary.receivedBytes,
        totalBytes: meta.totalBytes,
        storageLocationLabel: limits.storageLocationLabel,
      });
    } catch (err) {
      const mapped = mapNodeFsError(err);
      logUploadTechnicalEvent({
        stage: 'init',
        status: 'error',
        userId: user.id,
        sizeBytes: totalBytes,
        mimeType: resolvedMime,
        code: mapped.code,
        message: err instanceof Error ? err.message : String(err),
      });
      res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.get('/api/media/upload/:uploadId/status', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const uploadId = String(req.params.uploadId || '');
    if (!isValidUploadId(uploadId)) {
      res.status(400).json({ code: 'INVALID_UPLOAD_ID', error: 'Identificador de envio inválido.' });
      return;
    }
    const meta = readUploadMeta(user.id, uploadId);
    if (!meta) {
      res.status(404).json({
        code: 'UPLOAD_EXPIRED',
        error: 'Este envio temporário expirou ou já foi finalizado. Envie o arquivo novamente.',
      });
      return;
    }
    const summary = computeUploadedChunkSummary(meta);
    let media: ReturnType<typeof toPublicMedia> | undefined;
    if (meta.status === 'completed' && meta.completedMediaId) {
      const found = getDb().media.find((m) => m.id === meta.completedMediaId && m.userId === user.id);
      if (found) media = toPublicMedia(found);
    }
    res.json({
      uploadId: meta.uploadId,
      status: meta.status,
      filename: meta.filename,
      mimeType: meta.mimeType,
      totalBytes: meta.totalBytes,
      chunkSizeBytes: meta.chunkSizeBytes,
      totalChunks: meta.totalChunks,
      uploadedChunks: summary.uploadedChunks,
      receivedBytes: summary.receivedBytes,
      media,
    });
  });

  app.put('/api/media/upload/:uploadId/chunk/:index', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const uploadId = String(req.params.uploadId || '');
    const chunkIndex = Number(req.params.index);
    const startedAt = Date.now();

    if (!isValidUploadId(uploadId)) {
      res.status(400).json({ code: 'INVALID_UPLOAD_ID', error: 'Identificador de envio inválido.' });
      return;
    }
    const meta = readUploadMeta(user.id, uploadId);
    if (!meta) {
      res.status(404).json({
        code: 'UPLOAD_EXPIRED',
        error: 'Sessão de envio não encontrada ou expirada. Clique em Tentar de novo para reiniciar.',
      });
      return;
    }
    if (meta.status === 'completed') {
      res.json({
        ok: true,
        alreadyCompleted: true,
        chunkIndex,
        receivedBytes: meta.totalBytes,
      });
      return;
    }
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= meta.totalChunks) {
      res.status(400).json({
        code: 'INVALID_CHUNK_INDEX',
        error: `Índice de parte inválido (${req.params.index}).`,
      });
      return;
    }

    const startByte = chunkIndex * meta.chunkSizeBytes;
    const expectedChunkBytes = Math.min(meta.chunkSizeBytes, meta.totalBytes - startByte);
    const contentLengthHeader = Number(req.headers['content-length']);
    if (Number.isFinite(contentLengthHeader) && contentLengthHeader > expectedChunkBytes + 1024) {
      res.status(413).json({
        code: 'CHUNK_TOO_LARGE',
        error: `Parte ${chunkIndex + 1}/${meta.totalChunks} excede o tamanho esperado.`,
      });
      return;
    }

    // Idempotent fast-path if chunk is already completely saved on disk
    const existingRecordedSize = meta.uploadedChunks[String(chunkIndex)];
    if (existingRecordedSize === expectedChunkBytes) {
      const existingPath = getChunkFilePath(user.id, uploadId, chunkIndex);
      if (fs.existsSync(existingPath)) {
        const summary = computeUploadedChunkSummary(meta);
        res.json({
          ok: true,
          reused: true,
          chunkIndex,
          writtenBytes: existingRecordedSize,
          receivedBytes: summary.receivedBytes,
          uploadedChunksCount: summary.uploadedChunks.length,
          totalChunks: meta.totalChunks,
        });
        return;
      }
    }

    void streamRequestToChunkFile({
      req,
      userId: user.id,
      uploadId,
      chunkIndex,
      expectedChunkBytes,
    })
      .then((writtenBytes) => {
        const latestMeta = readUploadMeta(user.id, uploadId) || meta;
        latestMeta.uploadedChunks[String(chunkIndex)] = writtenBytes;
        latestMeta.updatedAt = new Date().toISOString();
        writeUploadMeta(latestMeta);
        const summary = computeUploadedChunkSummary(latestMeta);
        logUploadTechnicalEvent({
          stage: 'chunk',
          status: 'ok',
          uploadId,
          userId: user.id,
          sizeBytes: writtenBytes,
          mimeType: latestMeta.mimeType,
          chunkIndex,
          totalChunks: latestMeta.totalChunks,
          elapsedMs: Date.now() - startedAt,
        });
        res.json({
          ok: true,
          chunkIndex,
          writtenBytes,
          receivedBytes: summary.receivedBytes,
          uploadedChunksCount: summary.uploadedChunks.length,
          totalChunks: latestMeta.totalChunks,
        });
      })
      .catch((err) => {
        const rawMsg = err instanceof Error ? err.message : String(err);
        if (rawMsg.startsWith('CLIENT_ABORTED')) {
          logUploadTechnicalEvent({
            stage: 'chunk',
            status: 'error',
            uploadId,
            userId: user.id,
            mimeType: meta.mimeType,
            chunkIndex,
            totalChunks: meta.totalChunks,
            elapsedMs: Date.now() - startedAt,
            code: 'CLIENT_ABORTED',
            message: rawMsg,
          });
          if (!res.headersSent) {
            res.status(408).json({
              code: 'CONNECTION_DROPPED',
              error: `Conexão interrompida na parte ${chunkIndex + 1}/${meta.totalChunks}. Clique em Retomar para continuar de onde parou.`,
            });
          }
          return;
        }
        if (rawMsg.startsWith('CHUNK_SIZE_MISMATCH') || rawMsg.startsWith('CHUNK_TOO_LARGE')) {
          logUploadTechnicalEvent({
            stage: 'chunk',
            status: 'rejected',
            uploadId,
            userId: user.id,
            mimeType: meta.mimeType,
            chunkIndex,
            totalChunks: meta.totalChunks,
            code: 'CHUNK_INVALID',
            message: rawMsg,
          });
          if (!res.headersSent) {
            res.status(400).json({
              code: 'CHUNK_INVALID',
              error: `Parte ${chunkIndex + 1}/${meta.totalChunks} chegou incompleta. Clique em Retomar para reenviar apenas esta parte.`,
            });
          }
          return;
        }
        const mapped = mapNodeFsError(err);
        logUploadTechnicalEvent({
          stage: 'chunk',
          status: 'error',
          uploadId,
          userId: user.id,
          mimeType: meta.mimeType,
          chunkIndex,
          totalChunks: meta.totalChunks,
          elapsedMs: Date.now() - startedAt,
          code: mapped.code,
          message: rawMsg,
        });
        if (!res.headersSent) {
          res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
        }
      });
  });

  app.post('/api/media/upload/:uploadId/complete', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const uploadId = String(req.params.uploadId || '');
    const startedAt = Date.now();
    if (!isValidUploadId(uploadId)) {
      res.status(400).json({ code: 'INVALID_UPLOAD_ID', error: 'Identificador de envio inválido.' });
      return;
    }
    const meta = readUploadMeta(user.id, uploadId);
    if (!meta) {
      res.status(404).json({
        code: 'UPLOAD_EXPIRED',
        error: 'Sessão de envio não encontrada ou expirada. Envie o arquivo novamente.',
      });
      return;
    }

    // Idempotent completion check
    if (meta.status === 'completed' && meta.completedMediaId) {
      const existingMedia = getDb().media.find(
        (m) => m.id === meta.completedMediaId && m.userId === user.id,
      );
      if (existingMedia) {
        res.json({
          uploaded: toPublicMedia(existingMedia),
          alreadyCompleted: true,
          dashboard: buildDashboardSnapshot(user, req),
        });
        return;
      }
    }

    if (meta.status === 'completing') {
      res.status(409).json({
        code: 'SERVER_BUSY',
        error: 'Este arquivo já está sendo finalizado e criptografado. Aguarde alguns segundos.',
      });
      return;
    }

    // Allow client to supply final thumbnail/metadata on completion if it wasn't ready at init
    if (typeof req.body?.thumbDataUrl === 'string' && req.body.thumbDataUrl.startsWith('data:image/')) {
      meta.thumbDataUrl = req.body.thumbDataUrl.slice(0, 200_000);
    }

    meta.status = 'completing';
    meta.updatedAt = new Date().toISOString();
    writeUploadMeta(meta);

    try {
      const { item, encAbsolute, totalEncryptedBytes } = await finalizeChunkedUploadToMedia({
        meta,
        buildFallbackThumbSvg,
      });

      // Persist metadata (and stream encrypted file to GCS if configured; never buffer >5.5MB in RAM)
      const SMALL_BUFFER_THRESHOLD = 5 * 1024 * 1024;
      if (totalEncryptedBytes <= SMALL_BUFFER_THRESHOLD) {
        const encBuf = await fs.promises.readFile(encAbsolute);
        await persistMediaToFirestore(req.firebaseIdToken, item, encBuf);
      } else {
        await persistMediaToFirestore(req.firebaseIdToken, item, undefined, encAbsolute);
      }

      const db = getDb();
      db.media.push(item);
      meta.status = 'completed';
      meta.completedMediaId = item.id;
      meta.updatedAt = new Date().toISOString();
      writeUploadMeta(meta);

      addAuditLog(
        'media_upload',
        `Arquivo ${item.filename} (${(item.originalSizeBytes / (1024 * 1024)).toFixed(1)} MB) salvo em partes com criptografia AES-256-GCM.`,
        user.id,
      );
      saveDb();

      logUploadTechnicalEvent({
        stage: 'complete',
        status: 'ok',
        uploadId,
        userId: user.id,
        sizeBytes: item.originalSizeBytes,
        mimeType: item.mimeType,
        durationSec: item.durationSec,
        totalChunks: meta.totalChunks,
        elapsedMs: Date.now() - startedAt,
        message: `Criptografado e salvo (${item.id}).`,
      });

      res.status(201).json({
        uploaded: toPublicMedia(item),
        alreadyCompleted: false,
        dashboard: buildDashboardSnapshot(user, req),
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      meta.status = 'uploading';
      meta.updatedAt = new Date().toISOString();
      writeUploadMeta(meta);

      if (rawMsg.startsWith('MISSING_CHUNK:')) {
        const missingIdx = Number(rawMsg.split(':')[1] || 0);
        res.status(409).json({
          code: 'MISSING_CHUNK',
          missingChunkIndex: missingIdx,
          error: `Ainda falta a parte ${missingIdx + 1}/${meta.totalChunks}. Clique em Retomar para concluir sem duplicar.`,
        });
        return;
      }
      if (rawMsg.startsWith('TOTAL_SIZE_MISMATCH:')) {
        res.status(400).json({
          code: 'TOTAL_SIZE_MISMATCH',
          error: 'O tamanho total recebido não bate com o arquivo original. Clique em Tentar de novo.',
        });
        return;
      }
      const mapped = mapNodeFsError(err);
      logUploadTechnicalEvent({
        stage: 'complete',
        status: 'error',
        uploadId,
        userId: user.id,
        sizeBytes: meta.totalBytes,
        mimeType: meta.mimeType,
        durationSec: meta.durationSec,
        elapsedMs: Date.now() - startedAt,
        code: mapped.code,
        message: rawMsg,
      });
      res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
    }
  });

  app.delete('/api/media/upload/:uploadId', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const uploadId = String(req.params.uploadId || '');
    if (!isValidUploadId(uploadId)) {
      res.status(400).json({ error: 'Identificador inválido.' });
      return;
    }
    const meta = readUploadMeta(user.id, uploadId);
    if (meta && meta.status !== 'completed') {
      deleteUploadSessionDir(user.id, uploadId);
      logUploadTechnicalEvent({
        stage: 'abort',
        status: 'ok',
        uploadId,
        userId: user.id,
        message: 'Envio temporário cancelado pelo usuário.',
      });
    }
    res.json({ ok: true });
  });

  // ---- Legacy Single-Request Media Upload (now disk-streamed, zero RAM buffering) ----
  app.post('/api/media/upload', requireAuth, (req: AuthedRequest, res) => {
    const startedAt = Date.now();
    upload.array('files', 100)(req, res, (err) => {
      if (err) {
        const anyErr = err as { code?: string; message?: string };
        const isSizeLimit = anyErr.code === 'LIMIT_FILE_SIZE';
        const user = req.user;
        logUploadTechnicalEvent({
          stage: 'legacy_upload',
          status: 'rejected',
          userId: user?.id,
          code: anyErr.code || 'UPLOAD_REJECTED',
          message: anyErr.message || String(err),
        });
        res.status(isSizeLimit ? 413 : 400).json({
          code: isSizeLimit ? 'FILE_TOO_LARGE' : 'FORMAT_NOT_SUPPORTED',
          error: isSizeLimit
            ? 'Arquivo grande demais para envio único. Use o envio em partes (automático no painel Novo lote).'
            : anyErr.message || 'Falha ao validar arquivos enviados.',
        });
        return;
      }
      void (async () => {
        const user = req.user!;
        const db = getDb();
        const plan = getUserPlan(user);
        const files = (req.files as Express.Multer.File[]) || [];
        const cleanupTmpFiles = () => {
          for (const f of files) {
            if (f.path) {
              try {
                if (fs.existsSync(f.path)) fs.unlinkSync(f.path);
              } catch {
                // ignore
              }
            }
          }
        };

        try {
          if (files.length === 0) {
            res.status(400).json({ code: 'INVALID_FILE', error: 'Nenhum arquivo enviado.' });
            return;
          }

          const currentStorage = computeStorageSummary(user.id, plan);
          const maxFileSizeMb = resolvePlanMaxFileSizeMb(plan, isLifetimeAdminUser(user));
          const maxFileSizeBytes = maxFileSizeMb * 1024 * 1024;
          for (const f of files) {
            if (f.size > maxFileSizeBytes) {
              const fileMb = (f.size / (1024 * 1024)).toFixed(1).replace('.', ',');
              cleanupTmpFiles();
              res.status(413).json({
                code: 'FILE_TOO_LARGE',
                error: `Arquivo "${path.basename(f.originalname)}" (${fileMb} MB) excede o limite de ${maxFileSizeMb} MB por arquivo do plano ${plan.name}.`,
              });
              return;
            }
          }

          const incomingBytes = files.reduce((sum, f) => sum + f.size, 0);
          if (currentStorage.usedBytes + incomingBytes > currentStorage.limitBytes) {
            cleanupTmpFiles();
            res.status(403).json({
              code: 'STORAGE_FULL',
              error: `Espaço insuficiente no plano ${plan.name}. Libere espaço aguardando publicações automáticas ou faça upgrade.`,
            });
            return;
          }

          const rawThumbs = req.body?.thumbnails;
          let thumbsArray: string[] = [];
          if (typeof rawThumbs === 'string') {
            try {
              const parsed = JSON.parse(rawThumbs);
              if (Array.isArray(parsed)) thumbsArray = parsed;
            } catch {
              thumbsArray = [];
            }
          }

          const rawMetas = req.body?.metas;
          let metasArray: Array<{ width?: number; height?: number; durationSec?: number; aspectRatioLabel?: string; isVertical916?: boolean }> = [];
          if (typeof rawMetas === 'string') {
            try {
              const parsed = JSON.parse(rawMetas);
              if (Array.isArray(parsed)) metasArray = parsed;
            } catch {
              metasArray = [];
            }
          }

          const userMediaDir = getUserMediaDir(user.id);
          const userThumbsDir = getUserThumbsDir(user.id);
          const maxOrder = db.media
            .filter((m) => m.userId === user.id)
            .reduce((max, m) => Math.max(max, m.orderIndex), -1);

          const created: StoredMedia[] = [];
          for (let i = 0; i < files.length; i += 1) {
            const file = files[i];
            const mediaId = newId('med');
            const mediaType: 'image' | 'video' = file.mimetype.startsWith('video/') ? 'video' : 'image';
            const safeFilename = path.basename(file.originalname || `${mediaType}_${i + 1}`).slice(0, 120);

            const encRelative = path.join(user.id, `${mediaId}.enc`);
            const encAbsolute = safeResolveInside(MEDIA_DIR, encRelative);
            fs.mkdirSync(userMediaDir, { recursive: true });
            const { totalEncryptedBytes } = await encryptFilesSequentiallyToFile([file.path], encAbsolute);

            let thumbExt = 'svg';
            let thumbBuffer: Buffer;
            const candidateThumb = thumbsArray[i];
            if (typeof candidateThumb === 'string' && candidateThumb.startsWith('data:image/jpeg;base64,')) {
              thumbExt = 'jpg';
              thumbBuffer = Buffer.from(candidateThumb.replace('data:image/jpeg;base64,', ''), 'base64');
            } else if (ALLOWED_IMAGE_MIMES.includes(file.mimetype) && file.size <= 140 * 1024) {
              thumbExt = file.mimetype === 'image/png' ? 'png' : 'jpg';
              thumbBuffer = await fs.promises.readFile(file.path);
            } else {
              thumbExt = 'svg';
              thumbBuffer = Buffer.from(buildFallbackThumbSvg(safeFilename, mediaType), 'utf8');
            }

            const thumbMime =
              thumbExt === 'png' ? 'image/png' : thumbExt === 'svg' ? 'image/svg+xml' : 'image/jpeg';
            const thumbDataUrl =
              thumbBuffer.length <= 140 * 1024
                ? `data:${thumbMime};base64,${thumbBuffer.toString('base64')}`
                : `data:image/svg+xml;base64,${Buffer.from(buildFallbackThumbSvg(safeFilename, mediaType), 'utf8').toString('base64')}`;

            const thumbRelative = path.join(user.id, `${mediaId}.${thumbExt}`);
            const thumbAbsolute = safeResolveInside(THUMBS_DIR, thumbRelative);
            fs.mkdirSync(userThumbsDir, { recursive: true });
            await fs.promises.writeFile(thumbAbsolute, thumbBuffer);

            const metaInfo = metasArray[i] || {};
            const item: StoredMedia = {
              id: mediaId,
              userId: user.id,
              filename: safeFilename,
              mimeType: file.mimetype,
              mediaType,
              originalSizeBytes: file.size,
              thumbSizeBytes: thumbBuffer.length,
              source: 'upload',
              deleteFromDriveOnPublish: false,
              encryptedFilePath: encRelative,
              hasOriginalFile: true,
              thumbPath: thumbRelative,
              thumbDataUrl,
              width: typeof metaInfo.width === 'number' ? metaInfo.width : undefined,
              height: typeof metaInfo.height === 'number' ? metaInfo.height : undefined,
              aspectRatioLabel: typeof metaInfo.aspectRatioLabel === 'string' ? metaInfo.aspectRatioLabel.slice(0, 20) : undefined,
              isVertical916: typeof metaInfo.isVertical916 === 'boolean' ? metaInfo.isVertical916 : undefined,
              durationSec: typeof metaInfo.durationSec === 'number' ? metaInfo.durationSec : undefined,
              orderIndex: maxOrder + 1 + i,
              createdAt: new Date().toISOString(),
            };
            if (totalEncryptedBytes <= 5 * 1024 * 1024) {
              const encBuf = await fs.promises.readFile(encAbsolute);
              await persistMediaToFirestore(req.firebaseIdToken, item, encBuf);
            } else {
              await persistMediaToFirestore(req.firebaseIdToken, item, undefined, encAbsolute);
            }
            db.media.push(item);
            created.push(item);
          }

          addAuditLog('media_upload', `${created.length} arquivo(s) salvo(s) com criptografia AES-256-GCM.`, user.id);
          saveDb();
          logUploadTechnicalEvent({
            stage: 'legacy_upload',
            status: 'ok',
            userId: user.id,
            sizeBytes: incomingBytes,
            elapsedMs: Date.now() - startedAt,
            message: `${created.length} arquivo(s) recebido(s).`,
          });
          res.status(201).json({
            uploaded: created.map(toPublicMedia),
            dashboard: buildDashboardSnapshot(user, req),
          });
        } finally {
          cleanupTmpFiles();
        }
      })().catch((uploadErr) => {
        const mapped = mapNodeFsError(uploadErr);
        logUploadTechnicalEvent({
          stage: 'legacy_upload',
          status: 'error',
          userId: req.user?.id,
          elapsedMs: Date.now() - startedAt,
          code: mapped.code,
          message: uploadErr instanceof Error ? uploadErr.message : String(uploadErr),
        });
        res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
      });
    });
  });

  // Google Drive sample folder import (clearly marked demo until Google OAuth is verified)
  app.post('/api/media/import-drive', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const deleteFromDrive = Boolean(req.body?.deleteFromDriveOnPublish);
    const folderName = String(req.body?.folderName || 'Posts do Mês').trim().slice(0, 60);
    const sampleItems = [
      {
        name: `${folderName} — Café Especial.jpg`,
        assetFile: 'sample_post_cafe_1798568840259.jpg',
        driveId: 'drv_demo_cafe_01',
      },
      {
        name: `${folderName} — Linha Botânica.jpg`,
        assetFile: 'sample_post_produto_1798568841947.jpg',
        driveId: 'drv_demo_botanica_02',
      },
      {
        name: `${folderName} — Bastidores Estúdio.jpg`,
        assetFile: 'sample_post_estudio_1798568841896.jpg',
        driveId: 'drv_demo_estudio_03',
      },
    ];

    const userMediaDir = getUserMediaDir(user.id);
    const userThumbsDir = getUserThumbsDir(user.id);
    const maxOrder = db.media
      .filter((m) => m.userId === user.id)
      .reduce((max, m) => Math.max(max, m.orderIndex), -1);

    const created: StoredMedia[] = [];
    for (let i = 0; i < sampleItems.length; i += 1) {
      const sample = sampleItems[i];
      const assetPath = safeResolveInside(path.resolve(process.cwd(), 'src/assets/images'), sample.assetFile);
      const rawBuf = fs.existsSync(assetPath)
        ? fs.readFileSync(assetPath)
        : Buffer.from(buildFallbackThumbSvg(sample.name, 'image'), 'utf8');

      const mediaId = newId('med');
      const encryptedBuf = encryptBuffer(rawBuf);
      const encRelative = path.join(user.id, `${mediaId}.enc`);
      fs.mkdirSync(userMediaDir, { recursive: true });
      fs.writeFileSync(safeResolveInside(MEDIA_DIR, encRelative), encryptedBuf);

      const ext = fs.existsSync(assetPath) ? 'jpg' : 'svg';
      const thumbRelative = path.join(user.id, `${mediaId}.${ext}`);
      fs.mkdirSync(userThumbsDir, { recursive: true });
      fs.writeFileSync(safeResolveInside(THUMBS_DIR, thumbRelative), rawBuf);

      const thumbMime = ext === 'jpg' ? 'image/jpeg' : 'image/svg+xml';
      const thumbDataUrl =
        rawBuf.length <= 140 * 1024
          ? `data:${thumbMime};base64,${rawBuf.toString('base64')}`
          : `data:image/svg+xml;base64,${Buffer.from(buildFallbackThumbSvg(sample.name, 'image'), 'utf8').toString('base64')}`;

      const item: StoredMedia = {
        id: mediaId,
        userId: user.id,
        filename: sample.name,
        mimeType: thumbMime,
        mediaType: 'image',
        originalSizeBytes: rawBuf.length,
        thumbSizeBytes: Math.min(rawBuf.length, 48 * 1024),
        source: 'google_drive',
        driveFileId: sample.driveId,
        deleteFromDriveOnPublish: deleteFromDrive,
        encryptedFilePath: encRelative,
        hasOriginalFile: true,
        thumbPath: thumbRelative,
        thumbDataUrl,
        orderIndex: maxOrder + 1 + i,
        createdAt: new Date().toISOString(),
      };
      await persistMediaToFirestore(req.firebaseIdToken, item, encryptedBuf);
      db.media.push(item);
      created.push(item);
    }

    addAuditLog(
      'drive_import',
      `${created.length} mídia(s) importada(s) da pasta "${folderName}" (apagar do Drive: ${deleteFromDrive ? 'SIM' : 'NÃO'}).`,
      user.id,
    );
    saveDb();
    res.status(201).json({
      imported: created.map(toPublicMedia),
      dashboard: buildDashboardSnapshot(user, req),
    });
  });

  app.get('/api/media/:id/thumb', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const media = db.media.find((m) => m.id === req.params.id && m.userId === user.id);
    if (!media) {
      res.status(404).end();
      return;
    }
    try {
      const resolved = safeResolveInside(THUMBS_DIR, media.thumbPath);
      if (fs.existsSync(resolved)) {
        const ext = path.extname(resolved).toLowerCase();
        const contentType =
          ext === '.png' ? 'image/png' : ext === '.svg' ? 'image/svg+xml' : 'image/jpeg';
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        fs.createReadStream(resolved).pipe(res);
        return;
      }
    } catch {
      // fall through to Firestore-persisted thumbnail data URL
    }

    if (media.thumbDataUrl && media.thumbDataUrl.startsWith('data:')) {
      const commaIdx = media.thumbDataUrl.indexOf(',');
      if (commaIdx > 0) {
        const header = media.thumbDataUrl.slice(5, commaIdx);
        const b64 = media.thumbDataUrl.slice(commaIdx + 1);
        const mime = header.split(';')[0] || 'image/jpeg';
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.send(Buffer.from(b64, 'base64'));
        return;
      }
    }
    res.status(404).end();
  });

  const parseSingleByteRange = (
    rangeHeader: string | undefined,
    totalSize: number,
  ): { start: number; end: number } | 'invalid' | null => {
    if (!rangeHeader || totalSize <= 0) return null;
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) return 'invalid';
    const [, startStr, endStr] = match;
    if (!startStr && !endStr) return 'invalid';
    if (!startStr && endStr) {
      const suffix = Number(endStr);
      if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
      return { start: Math.max(0, totalSize - suffix), end: totalSize - 1 };
    }
    const start = Number(startStr);
    const end = endStr ? Number(endStr) : totalSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
      return 'invalid';
    }
    return { start, end: Math.min(end, totalSize - 1) };
  };

  // Temporary HMAC-signed public media endpoint required by Instagram & Threads Graph APIs.
  // Supports HEAD, GET, full HTTP Byte Range (206 Partial Content), no cookies/login, no redirects, never serves .enc.
  const handlePublicMediaDelivery = async (req: express.Request, res: express.Response) => {
    const startedAt = Date.now();
    const isHead = req.method === 'HEAD';
    const mediaId = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const exp = String(req.query.exp || '');
    const sig = String(req.query.sig || '');
    const variant: 'original' | 'cover' | 'threads_720p' =
      req.query.variant === 'cover'
        ? 'cover'
        : req.query.variant === 'threads_720p'
          ? 'threads_720p'
          : 'original';
    const ua = String(req.headers['user-agent'] || '').slice(0, 80);
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

    const db = getDb();
    const media = db.media.find((m) => m.id === mediaId);
    if (!media || media.originalDeletedAt) {
      logMetaDeliveryEvent({ stage: 'public_fetch', method: req.method, mediaId, variant, status: 404, ua, elapsedMs: Date.now() - startedAt });
      res.status(404).end();
      return;
    }
    if (!verifyMediaDownloadToken(media.id, media.userId, exp, sig, variant)) {
      logMetaDeliveryEvent({ stage: 'public_fetch', method: req.method, mediaId, variant, status: 403, ua, elapsedMs: Date.now() - startedAt });
      res.status(403).end();
      return;
    }

    const sendFileWithRange = (
      filePath: string,
      contentType: string,
      downloadName: string,
      etagSeed: string,
    ) => {
      const stat = fs.statSync(filePath);
      const totalSize = stat.size;
      const safeName = downloadName.replace(/[^a-zA-Z0-9._-]/g, '_');

      res.setHeader('Content-Type', contentType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('ETag', `"${etagSeed}"`);

      const parsedRange = parseSingleByteRange(rangeHeader, totalSize);
      if (parsedRange === 'invalid') {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        logMetaDeliveryEvent({
          stage: 'public_fetch',
          method: req.method,
          mediaId,
          variant,
          status: 416,
          totalSize,
          range: rangeHeader,
          ua,
          elapsedMs: Date.now() - startedAt,
        });
        return;
      }

      if (parsedRange) {
        const chunkLen = parsedRange.end - parsedRange.start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`);
        res.setHeader('Content-Length', String(chunkLen));
        if (isHead) {
          res.end();
          logMetaDeliveryEvent({
            stage: 'public_fetch',
            method: 'HEAD',
            mediaId,
            variant,
            status: 206,
            totalSize,
            bytesSent: 0,
            range: rangeHeader,
            ua,
            elapsedMs: Date.now() - startedAt,
          });
          return;
        }
        const rs = fs.createReadStream(filePath, {
          start: parsedRange.start,
          end: parsedRange.end,
          highWaterMark: 256 * 1024,
        });
        req.on('close', () => rs.destroy());
        rs.on('error', () => {
          if (!res.headersSent) res.status(500).end();
          else res.end();
        });
        rs.pipe(res);
        logMetaDeliveryEvent({
          stage: 'public_fetch',
          method: 'GET',
          mediaId,
          variant,
          status: 206,
          totalSize,
          bytesSent: chunkLen,
          range: `bytes=${parsedRange.start}-${parsedRange.end}`,
          ua,
          elapsedMs: Date.now() - startedAt,
        });
        return;
      }

      res.status(200);
      res.setHeader('Content-Length', String(totalSize));
      if (isHead) {
        res.end();
        logMetaDeliveryEvent({
          stage: 'public_fetch',
          method: 'HEAD',
          mediaId,
          variant,
          status: 200,
          totalSize,
          bytesSent: 0,
          ua,
          elapsedMs: Date.now() - startedAt,
        });
        return;
      }
      const rs = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
      req.on('close', () => rs.destroy());
      rs.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      rs.pipe(res);
      logMetaDeliveryEvent({
        stage: 'public_fetch',
        method: 'GET',
        mediaId,
        variant,
        status: 200,
        totalSize,
        bytesSent: totalSize,
        ua,
        elapsedMs: Date.now() - startedAt,
      });
    };

    const sendBufferWithRange = (
      buf: Buffer,
      contentType: string,
      downloadName: string,
    ) => {
      const totalSize = buf.length;
      const safeName = downloadName.replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', contentType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('ETag', `"buf_${mediaId}_${totalSize}"`);

      const parsedRange = parseSingleByteRange(rangeHeader, totalSize);
      if (parsedRange === 'invalid') {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }
      if (parsedRange) {
        const slice = buf.subarray(parsedRange.start, parsedRange.end + 1);
        res.status(206);
        res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`);
        res.setHeader('Content-Length', String(slice.length));
        if (isHead) res.end();
        else res.end(slice);
        return;
      }
      res.status(200);
      res.setHeader('Content-Length', String(totalSize));
      if (isHead) res.end();
      else res.end(buf);
    };

    // 1. Cover variant for Instagram Reels
    if (variant === 'cover') {
      let prepared = getPreparedDeliveryAsset(media.id);
      if (!prepared && media.mediaType === 'video') {
        try {
          prepared = await prepareMetaDeliveryAsset(media, { provider: 'public_cover' });
        } catch {
          // ignore cover prep failure
        }
      }
      if (prepared?.coverPath && fs.existsSync(prepared.coverPath)) {
        sendFileWithRange(
          prepared.coverPath,
          'image/jpeg',
          `cover_${media.id}.jpg`,
          `cov_${media.id}_${fs.statSync(prepared.coverPath).size}`,
        );
        return;
      }
      res.status(404).end();
      return;
    }

    // 2. Prefer verified, Meta-compliant disk delivery file (supports full Range/206 + HEAD + zero RAM)
    const deliveryProfile = variant === 'threads_720p' ? 'threads_720p' : 'default';
    const prepared = getPreparedDeliveryAsset(media.id, deliveryProfile);
    if (prepared && fs.existsSync(prepared.filePath)) {
      sendFileWithRange(
        prepared.filePath,
        prepared.mimeType || (media.mediaType === 'video' ? 'video/mp4' : media.mimeType || 'application/octet-stream'),
        prepared.filename || `media_${media.id}.mp4`,
        prepared.deliveredSha256.slice(0, 16),
      );
      return;
    }

    // 3. Prepare delivery file on disk on-demand when encrypted file exists (ensures Range/206 + faststart even after cold restart)
    if (media.encryptedFilePath) {
      try {
        const preparedOnDemand = await prepareMetaDeliveryAsset(media, {
          provider: deliveryProfile === 'threads_720p' ? 'threads_on_demand_720p' : 'public_on_demand',
          profile: deliveryProfile,
          forceTranscode: deliveryProfile === 'threads_720p',
        });
        if (fs.existsSync(preparedOnDemand.filePath)) {
          sendFileWithRange(
            preparedOnDemand.filePath,
            preparedOnDemand.mimeType,
            preparedOnDemand.filename,
            preparedOnDemand.deliveredSha256.slice(0, 16),
          );
          return;
        }
      } catch (prepErr) {
        logMetaDeliveryEvent({
          stage: 'public_prep_error',
          mediaId,
          profile: deliveryProfile,
          status: 500,
          error: prepErr instanceof Error ? prepErr.message : String(prepErr),
        });
      }
    }

    // 4. Small in-memory RAM cache fallback (<= 15 MB) with full Range/HEAD support
    const cached = getCachedSignedMedia(media.id);
    if (cached) {
      const ext = media.mediaType === 'video' ? 'mp4' : 'jpg';
      sendBufferWithRange(
        cached.buffer,
        media.mediaType === 'video' ? 'video/mp4' : cached.mimeType || media.mimeType || 'application/octet-stream',
        `media_${media.id}.${ext}`,
      );
      return;
    }

    // 5. Fallback direct decrypt buffer (with Range/HEAD)
    const buffer = await loadDecryptedMediaBuffer(media);
    if (!buffer) {
      res.status(404).end();
      return;
    }
    const ext = media.mediaType === 'video' ? 'mp4' : 'jpg';
    sendBufferWithRange(
      buffer,
      media.mediaType === 'video' ? 'video/mp4' : media.mimeType || 'application/octet-stream',
      `media_${media.id}.${ext}`,
    );
  };

  app.head('/api/media/public/:id', (req, res) => { void handlePublicMediaDelivery(req, res); });
  app.get('/api/media/public/:id', (req, res) => { void handlePublicMediaDelivery(req, res); });

  app.post('/api/media/reorder', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const orderedIds = Array.isArray(req.body?.orderedIds) ? (req.body.orderedIds as string[]) : [];
    const db = getDb();
    for (let idx = 0; idx < orderedIds.length; idx += 1) {
      const id = orderedIds[idx];
      const item = db.media.find((m) => m.id === id && m.userId === user.id);
      if (item) {
        item.orderIndex = idx;
        await updateMediaOrderInFirestore(req.firebaseIdToken, item);
      }
    }
    saveDb();
    res.json({ ok: true, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.delete('/api/media/:id', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const idx = db.media.findIndex((m) => m.id === req.params.id && m.userId === user.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Mídia não encontrada.' });
      return;
    }
    const [media] = db.media.splice(idx, 1);
    await deleteMediaFromFirestore(req.firebaseIdToken, media);
    if (media.encryptedFilePath) {
      try {
        const p = safeResolveInside(MEDIA_DIR, media.encryptedFilePath);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore
      }
    }
    try {
      const t = safeResolveInside(THUMBS_DIR, media.thumbPath);
      if (fs.existsSync(t)) fs.unlinkSync(t);
    } catch {
      // ignore
    }
    const postsToRemove = db.posts.filter(
      (p) => p.userId === user.id && p.mediaId === media.id && p.status !== 'published',
    );
    for (const p of postsToRemove) {
      await deletePostFromFirestore(req.firebaseIdToken, user.id, p.id);
    }
    db.posts = db.posts.filter((p) => !(p.userId === user.id && p.mediaId === media.id && p.status !== 'published'));
    saveDb();
    res.json({ ok: true, dashboard: buildDashboardSnapshot(user, req) });
  });

  // ---- Saved Hashtags ----
  app.post('/api/hashtags', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const name = String(req.body?.name || '').trim().slice(0, 40);
    const tags = String(req.body?.tags || '').trim().slice(0, 400);
    if (!name || !tags) {
      res.status(400).json({ error: 'Informe o nome do grupo e as hashtags.' });
      return;
    }
    const db = getDb();
    const entry: StoredHashtag = { id: newId('ht'), userId: user.id, name, tags };
    await persistHashtagToFirestore(req.firebaseIdToken, entry);
    db.hashtags.push(entry);
    saveDb();
    res.status(201).json({ dashboard: buildDashboardSnapshot(user, req) });
  });

  app.delete('/api/hashtags/:id', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    await deleteHashtagFromFirestore(req.firebaseIdToken, user.id, String(req.params.id));
    db.hashtags = db.hashtags.filter((h) => !(h.id === req.params.id && h.userId === user.id));
    saveDb();
    res.json({ dashboard: buildDashboardSnapshot(user, req) });
  });

  // ---- Posts Batch Scheduling & Queue ----
  app.post('/api/posts/batch', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const plan = getUserPlan(user);
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (items.length === 0) {
      res.status(400).json({ error: 'Nenhum post enviado para agendamento.' });
      return;
    }

    // Count posts inside each scheduled month (America/Sao_Paulo), never mixing future months into current month!
    const incomingByMonth = new Map<string, number>();
    for (const raw of items) {
      const scheduledIso = raw?.scheduledAt && !Number.isNaN(Date.parse(String(raw.scheduledAt)))
        ? new Date(String(raw.scheduledAt)).toISOString()
        : new Date(Date.now() + 3600_000).toISOString();
      const mk = toMonthKeyInSaoPaulo(scheduledIso);
      incomingByMonth.set(mk, (incomingByMonth.get(mk) ?? 0) + 1);
    }
    for (const [mk, addCount] of incomingByMonth.entries()) {
      const existing = countPostsInMonth(user.id, mk);
      if (existing + addCount > plan.maxPostsPerMonth) {
        res.status(403).json({
          error: `Seu plano ${plan.name} permite até ${plan.maxPostsPerMonth} posts em ${mk} (fuso ${APP_TIMEZONE}). Você já tem ${existing} agendado(s) nesse mês.`,
        });
        return;
      }
    }

    const created: StoredPost[] = [];
    const hashtagWarnings: string[] = [];
    const nowIso = new Date().toISOString();

    for (const raw of items) {
      const validAccountIds = Array.isArray(raw?.accountIds)
        ? Array.from(
            new Set(
              (raw.accountIds as string[]).filter((id) =>
                db.accounts.some((a) => a.id === id && a.userId === user.id && a.provider !== 'google_drive'),
              ),
            ),
          )
        : [];
      if (validAccountIds.length === 0) {
        res.status(400).json({
          error: 'Selecione ao menos uma conta social vinculada antes de agendar. Posts sem conta vinculada são bloqueados para evitar erro na fila.',
        });
        return;
      }
    }

    for (const raw of items) {
      const mediaId = String(raw?.mediaId || '');
      const mediaExists = db.media.some((m) => m.id === mediaId && m.userId === user.id);
      if (!mediaExists) continue;

      const scheduledAt = raw?.scheduledAt && !Number.isNaN(Date.parse(String(raw.scheduledAt)))
        ? new Date(String(raw.scheduledAt)).toISOString()
        : new Date(Date.now() + 3600_000).toISOString();

      const validAccountIds = Array.from(
        new Set(
          (raw.accountIds as string[]).filter((id) =>
            db.accounts.some((a) => a.id === id && a.userId === user.id && a.provider !== 'google_drive'),
          ),
        ),
      );

      const safeNetworkCaptions: Record<string, string> = {};
      if (typeof raw?.networkCaptions === 'object' && raw.networkCaptions && !Array.isArray(raw.networkCaptions)) {
        for (const [k, v] of Object.entries(raw.networkCaptions as Record<string, unknown>).slice(0, 10)) {
          if (typeof v === 'string' && v.trim()) {
            safeNetworkCaptions[String(k).slice(0, 40)] = v.trim().slice(0, 2200);
          }
        }
      }

      const hashtagCheck = validateAndNormalizeHashtags(
        Array.isArray(raw?.hashtags) ? raw.hashtags.map(String) : undefined,
      );
      if (hashtagCheck.warnings.length > 0) {
        hashtagWarnings.push(...hashtagCheck.warnings);
      }

      const targetsTikTokOAuth = validAccountIds.some((id) => {
        const acc = db.accounts.find((a) => a.id === id && a.userId === user.id);
        return Boolean(acc && acc.provider === 'tiktok' && acc.mode === 'oauth');
      });
      const incomingTtCfg =
        raw?.tiktokConfig && typeof raw.tiktokConfig === 'object'
          ? (raw.tiktokConfig as Partial<TikTokDirectPostConfig>)
          : undefined;
      let safeTikTokConfig: TikTokDirectPostConfig | undefined;
      if (incomingTtCfg) {
        const mode = incomingTtCfg.mode === 'upload_draft' ? 'upload_draft' : 'direct_post';
        if (mode === 'direct_post' && targetsTikTokOAuth) {
          if (!incomingTtCfg.confirmedByOwner) {
            res.status(400).json({
              error: 'Para agendar Direct Post no TikTok, confirme explicitamente as opções de privacidade, interações, divulgação comercial e IA.',
            });
            return;
          }
          if (!String(incomingTtCfg.privacyLevel || '').trim()) {
            res.status(400).json({
              error: 'Escolha manualmente o nível de privacidade do vídeo no TikTok antes de agendar.',
            });
            return;
          }
        }
        safeTikTokConfig = {
          mode,
          title: String(incomingTtCfg.title || raw?.baseCaption || '').slice(0, 2200),
          privacyLevel: String(incomingTtCfg.privacyLevel || '').trim().slice(0, 64),
          disableComment: Boolean(incomingTtCfg.disableComment),
          disableDuet: Boolean(incomingTtCfg.disableDuet),
          disableStitch: Boolean(incomingTtCfg.disableStitch),
          brandContentToggle: Boolean(incomingTtCfg.brandContentToggle),
          brandOrganicToggle: Boolean(incomingTtCfg.brandOrganicToggle),
          isAigc: Boolean(incomingTtCfg.isAigc || raw?.aiGenerated),
          confirmedByOwner: Boolean(incomingTtCfg.confirmedByOwner),
          confirmedAt: incomingTtCfg.confirmedAt
            ? String(incomingTtCfg.confirmedAt).slice(0, 64)
            : nowIso,
          ...(incomingTtCfg.creatorUsername
            ? { creatorUsername: String(incomingTtCfg.creatorUsername).slice(0, 100) }
            : {}),
          ...(typeof incomingTtCfg.creatorMaxDurationSec === 'number'
            ? { creatorMaxDurationSec: incomingTtCfg.creatorMaxDurationSec }
            : {}),
        };
      } else if (targetsTikTokOAuth && getEffectiveTikTokConfig().defaultPublishMode === 'direct_post') {
        res.status(400).json({
          error: 'Publicação direta no TikTok exige confirmação explícita (creator_info, privacidade sem pré-marcar, interações, divulgação comercial e IA).',
        });
        return;
      }

      const post: StoredPost = {
        id: newId('post'),
        userId: user.id,
        mediaId,
        status: 'scheduled',
        scheduledAt,
        baseCaption: String(raw?.baseCaption || '').slice(0, 2200),
        networkCaptions: safeNetworkCaptions,
        accountIds: validAccountIds,
        aiGenerated: Boolean(raw?.aiGenerated),
        hashtags: hashtagCheck.normalized,
        retryCount: 0,
        maxRetries: 3,
        simulateError: Boolean(raw?.simulateError),
        results: [],
        ...(safeTikTokConfig ? { tiktokConfig: safeTikTokConfig } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await persistPostToFirestore(req.firebaseIdToken, post, true);
      db.posts.push(post);
      created.push(post);
    }

    addAuditLog('batch_schedule', `${created.length} post(s) agendado(s) em lote.`, user.id);
    saveDb();
    res.status(201).json({
      count: created.length,
      postIds: created.map((p) => p.id),
      hashtagWarnings: Array.from(new Set(hashtagWarnings)),
      dashboard: buildDashboardSnapshot(user, req),
    });
  });

  app.patch('/api/posts/:id', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const post = db.posts.find((p) => p.id === req.params.id && p.userId === user.id);
    if (!post) {
      res.status(404).json({ error: 'Post não encontrado.' });
      return;
    }
    if (post.status === 'published') {
      res.status(400).json({ error: 'Posts já publicados não podem ser editados. O histórico é protegido.' });
      return;
    }

    let hashtagWarnings: string[] = [];

    if (typeof req.body?.baseCaption === 'string') {
      post.baseCaption = req.body.baseCaption.slice(0, 2200);
    }
    if (typeof req.body?.networkCaptions === 'object' && req.body.networkCaptions !== null && !Array.isArray(req.body.networkCaptions)) {
      const cleanedNetCaps: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.body.networkCaptions as Record<string, unknown>).slice(0, 10)) {
        if (typeof v === 'string' && v.trim()) {
          cleanedNetCaps[String(k).slice(0, 40)] = v.trim().slice(0, 2200);
        }
      }
      post.networkCaptions = cleanedNetCaps;
    }
    if (typeof req.body?.scheduledAt === 'string' && !Number.isNaN(Date.parse(req.body.scheduledAt))) {
      post.scheduledAt = new Date(req.body.scheduledAt).toISOString();
    }
    if (Array.isArray(req.body?.accountIds)) {
      const validIds = Array.from(
        new Set(
          (req.body.accountIds as string[]).filter((id) =>
            db.accounts.some((a) => a.id === id && a.userId === user.id && a.provider !== 'google_drive'),
          ),
        ),
      );
      if (validIds.length === 0) {
        res.status(400).json({ error: 'Mantenha ao menos uma conta social vinculada neste post.' });
        return;
      }
      post.accountIds = validIds;
    }
    if (typeof req.body?.aiGenerated === 'boolean') {
      post.aiGenerated = req.body.aiGenerated;
    }
    if (typeof req.body?.simulateError === 'boolean') {
      post.simulateError = process.env.NODE_ENV === 'production' ? false : req.body.simulateError;
    }
    if (Array.isArray(req.body?.hashtags)) {
      const hashtagCheck = validateAndNormalizeHashtags((req.body.hashtags as string[]).map(String));
      post.hashtags = hashtagCheck.normalized;
      hashtagWarnings = hashtagCheck.warnings;
    }
    if (req.body?.status === 'paused' || req.body?.status === 'scheduled' || req.body?.status === 'draft') {
      post.status = req.body.status;
    }
    if (req.body?.tiktokConfig && typeof req.body.tiktokConfig === 'object') {
      const incoming = req.body.tiktokConfig as Partial<TikTokDirectPostConfig>;
      const mode = incoming.mode === 'upload_draft' ? 'upload_draft' : 'direct_post';
      if (mode === 'direct_post' && (!incoming.confirmedByOwner || !String(incoming.privacyLevel || '').trim())) {
        res.status(400).json({
          error: 'Confirmação explícita do dono e escolha manual de privacidade são obrigatórias para Direct Post no TikTok.',
        });
        return;
      }
      post.tiktokConfig = {
        mode,
        title: String(incoming.title || post.baseCaption || '').slice(0, 2200),
        privacyLevel: String(incoming.privacyLevel || '').trim().slice(0, 64),
        disableComment: Boolean(incoming.disableComment),
        disableDuet: Boolean(incoming.disableDuet),
        disableStitch: Boolean(incoming.disableStitch),
        brandContentToggle: Boolean(incoming.brandContentToggle),
        brandOrganicToggle: Boolean(incoming.brandOrganicToggle),
        isAigc: Boolean(incoming.isAigc || post.aiGenerated),
        confirmedByOwner: Boolean(incoming.confirmedByOwner),
        confirmedAt: incoming.confirmedAt ? String(incoming.confirmedAt).slice(0, 64) : new Date().toISOString(),
        ...(incoming.creatorUsername
          ? { creatorUsername: String(incoming.creatorUsername).slice(0, 100) }
          : {}),
        ...(typeof incoming.creatorMaxDurationSec === 'number'
          ? { creatorMaxDurationSec: incoming.creatorMaxDurationSec }
          : {}),
      };
    }
    post.updatedAt = new Date().toISOString();
    await persistPostToFirestore(req.firebaseIdToken, post, false);
    saveDb();
    res.json({ hashtagWarnings, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/posts/:id/duplicate', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const source = db.posts.find((p) => p.id === req.params.id && p.userId === user.id);
    if (!source) {
      res.status(404).json({ error: 'Post não encontrado.' });
      return;
    }
    const validAccountIds = (source.accountIds || []).filter((id) =>
      db.accounts.some((a) => a.id === id && a.userId === user.id && a.provider !== 'google_drive'),
    );
    if (validAccountIds.length === 0) {
      res.status(400).json({
        error: 'Não é possível duplicar um post sem conta vinculada. Vincule ao menos uma conta primeiro.',
      });
      return;
    }
    const plan = getUserPlan(user);
    const nextDate = new Date(new Date(source.scheduledAt).getTime() + 24 * 60 * 60 * 1000).toISOString();
    const nextMonthKey = toMonthKeyInSaoPaulo(nextDate);
    if (countPostsInMonth(user.id, nextMonthKey) >= plan.maxPostsPerMonth) {
      res.status(403).json({
        error: `Limite de ${plan.maxPostsPerMonth} posts atingido em ${nextMonthKey} (${APP_TIMEZONE}).`,
      });
      return;
    }
    const nowIso = new Date().toISOString();
    const duplicated: StoredPost = {
      ...source,
      id: newId('post'),
      accountIds: Array.from(new Set(validAccountIds)),
      status: 'scheduled',
      scheduledAt: nextDate,
      retryCount: 0,
      deadLetter: false,
      blockedByPermission: false,
      lastError: undefined,
      nextRetryAt: undefined,
      publishedAt: undefined,
      results: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await persistPostToFirestore(req.firebaseIdToken, duplicated, true);
    db.posts.push(duplicated);
    saveDb();
    res.status(201).json({ dashboard: buildDashboardSnapshot(user, req) });
  });

  const persistPublishOutcome = async (
    updated: StoredPost,
    user: StoredUser,
    firebaseIdToken?: string,
  ) => {
    const db = getDb();
    await persistPostToFirestore(firebaseIdToken, updated, false);
    if (updated.status === 'published') {
      const media = db.media.find((m) => m.id === updated.mediaId && m.userId === user.id);
      if (media) {
        await cleanupMediaOriginalInFirestore(firebaseIdToken, media);
      }
    }
    for (const accId of updated.accountIds) {
      const acc = db.accounts.find((a) => a.id === accId && a.userId === user.id);
      if (acc) await persistAccountToFirestore(firebaseIdToken, acc, false);
    }
    saveDb();
  };

  app.post('/api/posts/:id/publish-now', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const post = db.posts.find((p) => p.id === req.params.id && p.userId === user.id);
    if (!post) {
      res.status(404).json({ error: 'Post não encontrado.' });
      return;
    }
    if (typeof req.body?.simulateError === 'boolean') {
      post.simulateError = process.env.NODE_ENV === 'production' ? false : req.body.simulateError;
      saveDb();
    } else {
      post.simulateError = false;
    }
    if (req.body?.tiktokConfig && typeof req.body.tiktokConfig === 'object') {
      const incoming = req.body.tiktokConfig as Partial<TikTokDirectPostConfig>;
      const mode = incoming.mode === 'upload_draft' ? 'upload_draft' : 'direct_post';
      if (mode === 'direct_post' && (!incoming.confirmedByOwner || !String(incoming.privacyLevel || '').trim())) {
        res.status(400).json({
          error: 'Confirmação explícita e escolha manual de privacidade são obrigatórias para Direct Post no TikTok.',
        });
        return;
      }
      post.tiktokConfig = {
        mode,
        title: String(incoming.title || post.baseCaption || '').slice(0, 2200),
        privacyLevel: String(incoming.privacyLevel || '').trim().slice(0, 64),
        disableComment: Boolean(incoming.disableComment),
        disableDuet: Boolean(incoming.disableDuet),
        disableStitch: Boolean(incoming.disableStitch),
        brandContentToggle: Boolean(incoming.brandContentToggle),
        brandOrganicToggle: Boolean(incoming.brandOrganicToggle),
        isAigc: Boolean(incoming.isAigc || post.aiGenerated),
        confirmedByOwner: Boolean(incoming.confirmedByOwner),
        confirmedAt: incoming.confirmedAt ? String(incoming.confirmedAt).slice(0, 64) : new Date().toISOString(),
        ...(incoming.creatorUsername
          ? { creatorUsername: String(incoming.creatorUsername).slice(0, 100) }
          : {}),
        ...(typeof incoming.creatorMaxDurationSec === 'number'
          ? { creatorMaxDurationSec: incoming.creatorMaxDurationSec }
          : {}),
      };
      saveDb();
    }
    const updated = await publishPostById(post.id, {
      force: true,
      baseUrl: getAppBaseUrl(req),
      firebaseIdToken: req.firebaseIdToken,
    });
    if (updated) {
      await persistPublishOutcome(updated, user, req.firebaseIdToken);
    }
    const userMediaMap = new Map(db.media.filter((m) => m.userId === user.id).map((m) => [m.id, m]));
    res.json({
      post: updated ? toPublicPost(updated, userMediaMap) : null,
      dashboard: buildDashboardSnapshot(user, req),
    });
  });

  app.post('/api/posts/:id/retry', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const post = db.posts.find((p) => p.id === req.params.id && p.userId === user.id);
    if (!post) {
      res.status(404).json({ error: 'Post não encontrado.' });
      return;
    }
    const targetAccountId =
      typeof req.body?.accountId === 'string' && req.body.accountId.trim()
        ? req.body.accountId.trim()
        : undefined;
    if (targetAccountId && !post.accountIds.includes(targetAccountId)) {
      res.status(400).json({ error: 'A conta informada não pertence a este post.' });
      return;
    }
    if (typeof req.body?.simulateError === 'boolean') {
      post.simulateError = process.env.NODE_ENV === 'production' ? false : req.body.simulateError;
    } else {
      post.simulateError = false;
    }
    saveDb();

    const updated = await publishPostById(post.id, {
      force: true,
      targetAccountId,
      baseUrl: getAppBaseUrl(req),
      firebaseIdToken: req.firebaseIdToken,
    });
    if (updated) {
      await persistPublishOutcome(updated, user, req.firebaseIdToken);
    }
    const userMediaMap = new Map(db.media.filter((m) => m.userId === user.id).map((m) => [m.id, m]));
    res.json({
      post: updated ? toPublicPost(updated, userMediaMap) : null,
      dashboard: buildDashboardSnapshot(user, req),
    });
  });

  app.post('/api/posts/:id/discard-media', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const post = db.posts.find((p) => p.id === req.params.id && p.userId === user.id);
    if (!post) {
      res.status(404).json({ error: 'Post não encontrado.' });
      return;
    }
    const media = db.media.find((m) => m.id === post.mediaId && m.userId === user.id);
    if (media) {
      if (media.encryptedFilePath) {
        try {
          const resolved = safeResolveInside(MEDIA_DIR, media.encryptedFilePath);
          if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
        } catch {
          // ignore
        }
        media.encryptedFilePath = undefined;
      }
      media.hasOriginalFile = false;
      media.originalDeletedAt = new Date().toISOString();
      await cleanupMediaOriginalInFirestore(req.firebaseIdToken, media);
    }
    post.nextRetryAt = undefined;
    post.updatedAt = new Date().toISOString();
    if (post.status !== 'published') {
      await persistPostToFirestore(req.firebaseIdToken, post, false);
    }
    addAuditLog('media_discarded', `Arquivo original do post ${post.id} descartado manualmente após confirmação.`, user.id);
    saveDb();
    res.json({ ok: true, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.delete('/api/posts/:id', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const target = db.posts.find((p) => p.id === req.params.id && p.userId === user.id);
    if (!target) {
      res.status(404).json({ error: 'Post não encontrado.' });
      return;
    }
    if (target.status === 'published') {
      res.status(400).json({ error: 'Posts já publicados não podem ser excluídos. O histórico é protegido.' });
      return;
    }
    await deletePostFromFirestore(req.firebaseIdToken, user.id, String(req.params.id));
    db.posts = db.posts.filter((p) => !(p.id === req.params.id && p.userId === user.id));
    saveDb();
    res.json({ ok: true, dashboard: buildDashboardSnapshot(user, req) });
  });

  // ---- Asaas Sandbox / Production Billing ----
  app.post('/api/payments/checkout', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const planId = String(req.body?.planId || '');
    const method: 'PIX' | 'CREDIT_CARD' = req.body?.method === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'PIX';
    const plan = db.plans.find((p) => p.id === planId && !p.isDemo);
    if (!plan) {
      res.status(400).json({ error: 'Selecione um plano pago válido.' });
      return;
    }

    const env: 'sandbox' | 'production' =
      process.env.ASAAS_ENV === 'production' ? 'production' : 'sandbox';
    const asaasKey =
      env === 'production'
        ? (process.env.ASAAS_PROD_API_KEY?.trim() || process.env.ASAAS_API_KEY?.trim() || '')
        : (process.env.ASAAS_SANDBOX_API_KEY?.trim() || process.env.ASAAS_API_KEY?.trim() || '');
    const baseUrl = env === 'production' ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/api/v3';

    const paymentId = newId('pay');
    let asaasPaymentId = `pay_sbx_${paymentId.replace('pay_', '')}`;
    let pixCopyPaste: string | undefined;
    let invoiceUrl: string | undefined;

    if (asaasKey) {
      try {
        // Real Asaas API call when key is configured in server secrets
        const custRes = await fetch(`${baseUrl}/customers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', access_token: asaasKey },
          body: JSON.stringify({ name: user.name, email: user.email }),
        });
        const custData = (await custRes.json()) as { id?: string };
        if (custData.id) {
          user.asaasCustomerId = custData.id;
          const dueDate = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
          const chargeRes = await fetch(`${baseUrl}/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', access_token: asaasKey },
            body: JSON.stringify({
              customer: custData.id,
              billingType: method,
              value: Number((plan.priceMonthlyCents / 100).toFixed(2)),
              dueDate,
              description: `Avatix Post — Plano ${plan.name}`,
              externalReference: paymentId,
            }),
          });
          const chargeData = (await chargeRes.json()) as { id?: string; invoiceUrl?: string };
          if (chargeData.id) {
            asaasPaymentId = chargeData.id;
            invoiceUrl = chargeData.invoiceUrl;
            if (method === 'PIX') {
              const pixRes = await fetch(`${baseUrl}/payments/${chargeData.id}/pixQrCode`, {
                headers: { access_token: asaasKey },
              });
              const pixData = (await pixRes.json()) as { payload?: string };
              pixCopyPaste = pixData.payload;
            }
          }
        }
      } catch {
        // Fall back safely to local sandbox checkout record if network unavailable
      }
    }

    if (method === 'PIX' && !pixCopyPaste) {
      pixCopyPaste = `00020126580014BR.GOV.BCB.PIX0136avatix-sandbox-${paymentId}5204000053039865405${(
        plan.priceMonthlyCents / 100
      ).toFixed(2)}5802BR5911AVATIX POST6009SAO PAULO62070503***6304ABCD`;
    }

    const payment = {
      id: paymentId,
      userId: user.id,
      planId: plan.id,
      method,
      status: 'PENDING' as const,
      amountCents: plan.priceMonthlyCents,
      asaasPaymentId,
      pixCopyPaste,
      invoiceUrl,
      environment: env as 'sandbox' | 'production',
      createdAt: new Date().toISOString(),
    };

    await persistPaymentToFirestore(req.firebaseIdToken, payment, true);
    db.payments.push(payment);
    addAuditLog('payment_created', `Cobrança ${env} (${method}) criada para plano ${plan.name}.`, user.id);
    saveDb();

    res.status(201).json({ payment, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/payments/:id/confirm-sandbox', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const payment = db.payments.find((p) => p.id === req.params.id && p.userId === user.id);
    if (!payment) {
      res.status(404).json({ error: 'Cobrança não encontrada.' });
      return;
    }
    if (payment.environment !== 'sandbox') {
      res.status(403).json({ error: 'Confirmação direta permitida apenas em ambiente sandbox.' });
      return;
    }
    payment.status = 'CONFIRMED';
    payment.paidAt = new Date().toISOString();
    if (payment.planId === 'addon_ads') {
      activateAdsAddonAfterPayment(user.id, payment.asaasPaymentId, 30);
      await persistPaymentToFirestore(req.firebaseIdToken, payment, false);
      addAuditLog('ads_addon_confirmed', `Pacote Anúncios sandbox ${payment.asaasPaymentId} ativado.`, user.id);
    } else {
      user.planId = payment.planId;
      user.subscriptionStatus = 'active';
      user.cancelAtPeriodEnd = false;
      user.accessUntil = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      await persistPaymentToFirestore(req.firebaseIdToken, payment, false);
      await syncUserProfileToFirestore(req.firebaseIdToken, user);
      addAuditLog('payment_confirmed', `Pagamento sandbox ${payment.asaasPaymentId} confirmado. Plano ${payment.planId} liberado preservando dados da demo.`, user.id);
    }
    saveDb();
    res.json({ payment, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/subscription/cancel', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    if (isLifetimeAdminUser(user)) {
      res.status(400).json({ error: 'A conta administrativa vitalícia não possui assinatura recorrente para cancelar.' });
      return;
    }
    if (user.planId === 'free' || user.subscriptionStatus !== 'active') {
      res.status(400).json({ error: 'Você não possui assinatura paga ativa para cancelar.' });
      return;
    }
    user.cancelAtPeriodEnd = true;
    if (!user.accessUntil) {
      user.accessUntil = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    }
    await syncUserProfileToFirestore(req.firebaseIdToken, user);
    addAuditLog(
      'subscription_cancel',
      `Renovação cancelada pelo cliente. Acesso mantido até ${user.accessUntil}.`,
      user.id,
    );
    saveDb();
    res.json({ ok: true, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/webhooks/asaas', (req, res) => {
    const expectedToken = process.env.ASAAS_WEBHOOK_TOKEN?.trim();
    const providedToken = String(req.headers['asaas-access-token'] || '');
    if (!expectedToken || !timingSafeEqualString(providedToken, expectedToken)) {
      res.status(401).json({ error: 'Webhook token inválido.' });
      return;
    }
    const db = getDb();
    const asaasId = String(req.body?.payment?.id || '');
    const event = String(req.body?.event || '');
    const eventKey = `${event}:${asaasId}`;

    // Idempotency: process each payment event exactly once
    if (asaasId && db.processedWebhookIds.includes(eventKey)) {
      res.json({ received: true, duplicate: true });
      return;
    }

    const payment = db.payments.find((p) => p.asaasPaymentId === asaasId);
    if (payment && (event === 'PAYMENT_CONFIRMED' || event === 'PAYMENT_RECEIVED')) {
      if (payment.status !== 'CONFIRMED') {
        payment.status = 'CONFIRMED';
        payment.paidAt = new Date().toISOString();
        const user = db.users.find((u) => u.id === payment.userId);
        if (user) {
          if (payment.planId === 'addon_ads') {
            activateAdsAddonAfterPayment(user.id, asaasId, 30);
            addAuditLog('webhook_asaas_ads', `Webhook Asaas ativou Pacote Anúncios (${asaasId}).`, user.id);
          } else {
            user.planId = payment.planId;
            user.subscriptionStatus = 'active';
            user.cancelAtPeriodEnd = false;
            user.accessUntil = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
            addAuditLog('webhook_asaas', `Webhook Asaas confirmou pagamento ${asaasId} (única vez).`, user.id);
          }
        }
      }
      db.processedWebhookIds.push(eventKey);
      if (db.processedWebhookIds.length > 500) {
        db.processedWebhookIds = db.processedWebhookIds.slice(-500);
      }
      saveDb();
    }
    res.json({ received: true });
  });

  // Meta Data Deletion Callback (required for Meta App Review)
  app.post('/api/webhooks/meta-data-deletion', (_req, res) => {
    const code = newId('del');
    const baseUrl = (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL')
      ? process.env.APP_URL.replace(/\/+$/, '')
      : 'https://post.avatix.com.br';
    addAuditLog('meta_deletion_request', `Callback de exclusão Meta registrado (${code}).`);
    saveDb();
    res.json({
      url: `${baseUrl}/exclusao-de-dados?code=${code}`,
      confirmation_code: code,
    });
  });

  // ---- LGPD Export & Account Deletion ----
  app.get('/api/lgpd/export', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const snap = buildDashboardSnapshot(user);
    const payload = {
      exportedAt: new Date().toISOString(),
      controller: 'Avatix Post (post.avatix.com.br)',
      note: 'Tokens OAuth criptografados e senhas nunca são incluídos na exportação.',
      user: snap.user,
      plan: snap.plan,
      linkedAccounts: snap.accounts,
      mediaMetadata: snap.media,
      posts: snap.posts,
      hashtags: snap.hashtags,
      payments: snap.payments,
    };
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="avatix-post-lgpd-${user.id}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  });

  app.delete('/api/lgpd/account', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();

    await deleteAllUserDataFromFirestore(req.firebaseIdToken, user.id);

    // Remove isolated client media and thumbnail directories
    try {
      const mDir = safeResolveInside(MEDIA_DIR, user.id);
      if (fs.existsSync(mDir)) fs.rmSync(mDir, { recursive: true, force: true });
      const tDir = safeResolveInside(THUMBS_DIR, user.id);
      if (fs.existsSync(tDir)) fs.rmSync(tDir, { recursive: true, force: true });
    } catch {
      // ignore
    }

    db.accounts = db.accounts.filter((a) => a.userId !== user.id);
    db.media = db.media.filter((m) => m.userId !== user.id);
    db.posts = db.posts.filter((p) => p.userId !== user.id);
    db.hashtags = db.hashtags.filter((h) => h.userId !== user.id);
    db.payments = db.payments.filter((p) => p.userId !== user.id);
    db.mcpKeys = db.mcpKeys.filter((k) => k.userId !== user.id);
    db.mcpLogs = db.mcpLogs.filter((l) => l.userId !== user.id);
    db.users = db.users.filter((u) => u.id !== user.id);
    addAuditLog('lgpd_delete', 'Conta, arquivos e tokens do cliente excluídos por solicitação LGPD.');
    saveDb();
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // ---- Assistentes de IA (MCP) — Config & Official MCP JSON-RPC Server ----
  app.get('/api/mcp/config', requireAuth, (req: AuthedRequest, res) => {
    res.json({
      endpointUrl: resolveMcpEndpointUrl(req),
      dashboard: buildDashboardSnapshot(req.user!, req),
      toolsCount: MCP_TOOLS.length,
    });
  });

  app.post('/api/mcp/keys', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const label = String(req.body?.label || 'Chave Muse').trim().slice(0, 60) || 'Chave Muse';
    const assistantName =
      String(req.body?.assistantName || 'Muse').trim().slice(0, 50) || 'Muse';

    const requestedScopes = Array.isArray(req.body?.scopes)
      ? (req.body.scopes as string[])
      : ['read', 'schedule'];
    const scopes: Array<'read' | 'schedule' | 'publish_now'> = ['read'];
    if (requestedScopes.includes('schedule')) scopes.push('schedule');
    if (requestedScopes.includes('publish_now')) scopes.push('publish_now');

    const activeKeysCount = db.mcpKeys.filter((k) => k.userId === user.id && !k.revokedAt).length;
    if (activeKeysCount >= 10) {
      res.status(400).json({ error: 'Limite de 10 chaves MCP ativas atingido. Revogue uma chave antiga antes de criar outra.' });
      return;
    }

    const { secret, prefix, hash } = generateMcpSecret();
    const entry: StoredMcpKey = {
      id: newId('mcp'),
      userId: user.id,
      label,
      assistantName,
      keyPrefix: prefix,
      keyHash: hash,
      scopes,
      requireConfirmPublish: req.body?.requireConfirmPublish !== false,
      requireConfirmBatchDelete: req.body?.requireConfirmBatchDelete !== false,
      allowAdsActions: req.body?.allowAdsActions === true,
      createdAt: new Date().toISOString(),
    };

    await persistMcpKeyToFirestore(req.firebaseIdToken, entry, true);
    db.mcpKeys.push(entry);
    addAuditLog('mcp_key_created', `Chave MCP "${label}" (${assistantName}) criada.`, user.id);
    saveDb();

    res.status(201).json({
      secretKey: secret,
      key: toPublicMcpKey(entry),
      dashboard: buildDashboardSnapshot(user, req),
    });
  });

  app.patch('/api/mcp/keys/:id', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const key = db.mcpKeys.find((k) => k.id === req.params.id && k.userId === user.id && !k.revokedAt);
    if (!key) {
      res.status(404).json({ error: 'Chave MCP ativa não encontrada.' });
      return;
    }
    if (Array.isArray(req.body?.scopes)) {
      const next: Array<'read' | 'schedule' | 'publish_now'> = [];
      if (req.body.scopes.includes('read')) next.push('read');
      if (req.body.scopes.includes('schedule')) next.push('schedule');
      if (req.body.scopes.includes('publish_now')) next.push('publish_now');
      key.scopes = next.length > 0 ? next : ['read'];
    }
    if (typeof req.body?.requireConfirmPublish === 'boolean') {
      key.requireConfirmPublish = req.body.requireConfirmPublish;
    }
    if (typeof req.body?.requireConfirmBatchDelete === 'boolean') {
      key.requireConfirmBatchDelete = req.body.requireConfirmBatchDelete;
    }
    if (typeof req.body?.allowAdsActions === 'boolean') {
      key.allowAdsActions = req.body.allowAdsActions;
    }
    await persistMcpKeyToFirestore(req.firebaseIdToken, key, false, 'permissions');
    addAuditLog('mcp_key_updated', `Permissões da chave MCP "${key.label}" atualizadas.`, user.id);
    saveDb();
    res.json({ key: toPublicMcpKey(key), dashboard: buildDashboardSnapshot(user, req) });
  });

  app.delete('/api/mcp/keys/:id', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const key = db.mcpKeys.find((k) => k.id === req.params.id && k.userId === user.id);
    if (!key) {
      res.status(404).json({ error: 'Chave MCP não encontrada.' });
      return;
    }
    if (!key.revokedAt) {
      key.revokedAt = new Date().toISOString();
      await persistMcpKeyToFirestore(req.firebaseIdToken, key, false, 'usage');
      addAuditLog('mcp_key_revoked', `Chave MCP "${key.label}" revogada imediatamente.`, user.id);
      saveDb();
    }
    res.json({ ok: true, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/mcp/keys/cleanup-duplicates', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const activeByLabel = new Map<string, StoredMcpKey[]>();
    for (const k of db.mcpKeys) {
      if (k.userId !== user.id || k.revokedAt) continue;
      const keyName = `${k.label.trim().toLowerCase()}::${k.assistantName.trim().toLowerCase()}`;
      const list = activeByLabel.get(keyName) || [];
      list.push(k);
      activeByLabel.set(keyName, list);
    }

    let revokedCount = 0;
    const nowIso = new Date().toISOString();
    for (const list of activeByLabel.values()) {
      if (list.length <= 1) continue;
      // Keep the most recently used (or newest) key; revoke unused duplicate older keys
      const sorted = list.slice().sort((a, b) => {
        const aScore = a.lastUsedAt ? Date.parse(a.lastUsedAt) : Date.parse(a.createdAt);
        const bScore = b.lastUsedAt ? Date.parse(b.lastUsedAt) : Date.parse(b.createdAt);
        return bScore - aScore;
      });
      for (let i = 1; i < sorted.length; i += 1) {
        const dup = sorted[i];
        if (!dup.lastUsedAt) {
          dup.revokedAt = nowIso;
          await persistMcpKeyToFirestore(req.firebaseIdToken, dup, false, 'usage');
          revokedCount += 1;
        }
      }
    }

    if (revokedCount > 0) {
      addAuditLog(
        'mcp_keys_deduplicated',
        `${revokedCount} chave(s) MCP duplicada(s) sem uso foram revogada(s).`,
        user.id,
      );
      saveDb();
    }
    res.json({ revokedCount, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/mcp/demo-account', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const existing = db.accounts.find(
      (a) => a.userId === user.id && a.handle === '@teste.avatix' && a.status !== 'revoked',
    );
    if (existing) {
      res.json({ created: false, account: toPublicAccount(existing), dashboard: buildDashboardSnapshot(user, req) });
      return;
    }

    const plan = getUserPlan(user);
    const activeSocialCount = db.accounts.filter(
      (a) => a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
    ).length;
    if (activeSocialCount >= plan.maxAccounts) {
      res.status(403).json({
        error: `Seu plano ${plan.name} permite ${plan.maxAccounts} conta(s). Desvincule uma ou faça upgrade para adicionar @teste.avatix.`,
      });
      return;
    }

    const now = new Date();
    const demoAcc: StoredAccount = {
      id: newId('acc'),
      userId: user.id,
      provider: 'instagram',
      handle: '@teste.avatix',
      displayName: 'Instagram Demo (@teste.avatix)',
      status: 'active',
      mode: 'demo',
      encryptedAccessToken: encryptString(`avatix_demo_mcp_${newId()}`),
      encryptedRefreshToken: encryptString(`avatix_demo_refresh_${newId()}`),
      tokenExpiresAt: new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000).toISOString(),
      rateLimitRemaining: PROVIDER_META.instagram.rateLimitPerDay,
      lastCheckedAt: now.toISOString(),
      createdAt: now.toISOString(),
    };
    await persistAccountToFirestore(req.firebaseIdToken, demoAcc, true);
    db.accounts.push(demoAcc);
    addAuditLog('account_demo_mcp', 'Conta fictícia @teste.avatix criada para testes com assistente MCP.', user.id);
    saveDb();
    res.status(201).json({ created: true, account: toPublicAccount(demoAcc), dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/mcp/test-connection', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const activeKey = db.mcpKeys.find((k) => k.userId === user.id && !k.revokedAt);
    const usage = computeUsageBreakdown(user.id);
    const linkedSocial = db.accounts.filter(
      (a) => a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
    ).length;

    res.json({
      ok: true,
      endpointUrl: resolveMcpEndpointUrl(req),
      protocolVersion: '2025-03-26',
      toolsCount: MCP_TOOLS.length,
      tools: MCP_TOOLS.map((t) => ({ name: t.name, requiredScope: t.requiredScope })),
      hasActiveKey: Boolean(activeKey),
      activeKeyLabel: activeKey?.label ?? null,
      linkedSocialAccounts: linkedSocial,
      monthlyUsage: `${usage.currentMonthCount}/${getUserPlan(user).maxPostsPerMonth >= 99999 ? '∞' : getUserPlan(user).maxPostsPerMonth}`,
      checkedAt: new Date().toISOString(),
    });
  });

  app.post('/api/mcp', (req, res) => {
    void handleMcpJsonRpc(req, res);
  });
  app.get('/api/mcp', (req, res) => {
    handleMcpGet(req, res);
  });

  // ---- Admin AVATIX Routes (Never exposes passwords or OAuth tokens!) ----
  app.post('/api/admin/claim', requireAuth, (req: AuthedRequest, res) => {
    const db = getDb();
    if (req.user!.email !== ADMIN_EMAIL) {
      res.status(403).json({ error: 'Somente o e-mail administrativo AVATIX pode concluir a configuração inicial.' });
      return;
    }
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode) {
      res.status(403).json({ error: 'Senha de admin já configurada via variável de ambiente.' });
      return;
    }
    if (db.adminSetupClaimed) {
      res.status(403).json({ error: 'A configuração inicial de admin já foi concluída.' });
      return;
    }
    const passcode = String(req.body?.passcode || '');
    if (passcode.length < 8) {
      res.status(400).json({ error: 'Escolha uma senha administrativa com pelo menos 8 caracteres.' });
      return;
    }
    db.adminPasscodeHash = hashPassword(passcode);
    db.adminSetupClaimed = true;
    req.user!.role = 'admin';
    addAuditLog('admin_claimed', `Administração Avatix ativada por ${req.user!.email}.`, req.user!.id);
    saveDb();
    const token = signSessionToken({ uid: req.user!.id, role: 'admin' });
    setSessionCookie(res, token);
    res.json({ ok: true, token, admin: buildAdminSnapshot() });
  });

  app.post('/api/admin/unlock', requireAuth, (req: AuthedRequest, res) => {
    const db = getDb();
    const passcode = String(req.body?.passcode || '');
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    const ok = envPasscode
      ? timingSafeEqualString(passcode, envPasscode)
      : Boolean(db.adminPasscodeHash && verifyPassword(passcode, db.adminPasscodeHash));

    if (!ok) {
      res.status(401).json({ error: 'Credencial administrativa inválida.' });
      return;
    }
    req.user!.role = 'admin';
    saveDb();
    const token = signSessionToken({ uid: req.user!.id, role: 'admin' });
    setSessionCookie(res, token);
    res.json({ ok: true, token, admin: buildAdminSnapshot() });
  });

  app.get('/api/admin/overview', requireAdmin, (_req, res) => {
    res.json(buildAdminSnapshot());
  });

  app.post('/api/admin/errors/archive', requireAdmin, (req: AuthedRequest, res) => {
    const db = getDb();
    const userMap = new Map(db.users.map((u) => [u.id, u]));
    if (!db.archivedErrors) db.archivedErrors = [];
    const postIdFilter = typeof req.body?.postId === 'string' ? req.body.postId.trim() : '';
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 140)
        : 'Movido para histórico pelo Admin (registro preservado)';
    const nowIso = new Date().toISOString();

    let archivedCount = 0;
    for (const p of db.posts) {
      if (postIdFilter && p.id !== postIdFilter) continue;
      if ((p.status === 'failed' || p.status === 'partial') && p.lastError) {
        db.archivedErrors.unshift({
          id: newId('archerr'),
          postId: p.id,
          userId: p.userId,
          userEmail: userMap.get(p.userId)?.email ?? '—',
          lastError: p.lastError,
          retryCount: p.retryCount,
          scheduledAt: p.scheduledAt,
          archivedAt: nowIso,
          reason,
        });
        // Preserve the post record itself, stop automatic retries, and clear active error banner
        p.lastError = undefined;
        p.nextRetryAt = undefined;
        p.deadLetter = true;
        archivedCount += 1;
      }
    }
    if (db.archivedErrors.length > 200) {
      db.archivedErrors = db.archivedErrors.slice(0, 200);
    }
    if (archivedCount > 0) {
      addAuditLog(
        'admin_errors_archived',
        `${archivedCount} erro(s) da fila movido(s) para o histórico sem apagar registros.`,
        req.user!.id,
      );
      saveDb();
    }
    res.json({ archivedCount, admin: buildAdminSnapshot() });
  });

  app.patch('/api/admin/plans/:id', requireAdmin, (req: AuthedRequest, res) => {
    const db = getDb();
    const plan = db.plans.find((p) => p.id === req.params.id);
    if (!plan) {
      res.status(404).json({ error: 'Plano não encontrado.' });
      return;
    }
    if (typeof req.body?.priceMonthlyCents === 'number' && req.body.priceMonthlyCents >= 0) {
      plan.priceMonthlyCents = Math.round(req.body.priceMonthlyCents);
    }
    if (typeof req.body?.maxAccounts === 'number' && req.body.maxAccounts >= 1) {
      plan.maxAccounts = Math.round(req.body.maxAccounts);
    }
    if (typeof req.body?.maxPostsPerMonth === 'number' && req.body.maxPostsPerMonth >= 1) {
      plan.maxPostsPerMonth = Math.round(req.body.maxPostsPerMonth);
    }
    if (typeof req.body?.maxStorageMb === 'number' && req.body.maxStorageMb >= 50) {
      plan.maxStorageMb = Math.round(req.body.maxStorageMb);
    }
    if (typeof req.body?.maxFileSizeMb === 'number' && req.body.maxFileSizeMb >= 10 && req.body.maxFileSizeMb <= 500) {
      plan.maxFileSizeMb = Math.round(req.body.maxFileSizeMb);
    }
    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      plan.name = req.body.name.trim().slice(0, 40);
    }
    addAuditLog(
      'admin_plan_updated',
      `Plano ${plan.name} atualizado para R$ ${(plan.priceMonthlyCents / 100).toFixed(2)}/mês (${plan.maxAccounts} contas, ${plan.maxPostsPerMonth} posts).`,
      req.user!.id,
    );
    saveDb();
    res.json({ admin: buildAdminSnapshot() });
  });

  // ---- Anúncios (Google Ads, Meta Ads, YouTube via Google Ads) ----
  app.get('/api/ads/config', (_req, res) => {
    res.json({ addonConfig: getAdsAddonConfig() });
  });

  app.get('/api/ads/overview', requireAuth, (req: AuthedRequest, res) => {
    const client = typeof req.query.client === 'string' ? req.query.client : undefined;
    const forceSync = req.query.fresh === '1';
    res.json(buildAdsOverview(req.user!, { client, forceSync }));
  });

  app.post('/api/ads/sync', requireAuth, (req: AuthedRequest, res) => {
    const client = typeof req.body?.client === 'string' ? req.body.client : undefined;
    res.json(buildAdsOverview(req.user!, { client, forceSync: true }));
  });

  app.post('/api/ads/accounts/select', requireAuth, (req: AuthedRequest, res) => {
    const selectedAccountIds = Array.isArray(req.body?.selectedAccountIds)
      ? req.body.selectedAccountIds.map((id: unknown) => String(id))
      : [];
    const emailAlertsEnabled =
      typeof req.body?.emailAlertsEnabled === 'boolean' ? req.body.emailAlertsEnabled : undefined;
    setSelectedAdsAccounts(req.user!, selectedAccountIds, emailAlertsEnabled);
    res.json(buildAdsOverview(req.user!, { client: typeof req.body?.client === 'string' ? req.body.client : undefined }));
  });

  app.post('/api/ads/campaigns/:id/status', requireAuth, (req: AuthedRequest, res) => {
    const targetStatus = req.body?.status === 'PAUSED' ? 'PAUSED' : 'ACTIVE';
    const outcome = changeCampaignStatusWithConfirmation({
      user: req.user!,
      campaignId: String(req.params.id),
      targetStatus,
      confirmed: req.body?.confirmed === true,
      source: 'web',
    });
    if (!outcome.ok) {
      res.status(outcome.status || 400).json({ error: outcome.error });
      return;
    }
    res.json({
      campaign: outcome.campaign,
      overview: buildAdsOverview(req.user!, { client: typeof req.body?.client === 'string' ? req.body.client : undefined }),
    });
  });

  app.post('/api/ads/campaigns/:id/budget', requireAuth, (req: AuthedRequest, res) => {
    const outcome = adjustCampaignBudgetWithConfirmation({
      user: req.user!,
      campaignId: String(req.params.id),
      dailyBudgetCents: Number(req.body?.dailyBudgetCents || 0),
      confirmed: req.body?.confirmed === true,
      source: 'web',
    });
    if (!outcome.ok) {
      res.status(outcome.status || 400).json({ error: outcome.error });
      return;
    }
    res.json({
      campaign: outcome.campaign,
      overview: buildAdsOverview(req.user!, { client: typeof req.body?.client === 'string' ? req.body.client : undefined }),
    });
  });

  app.post('/api/ads/campaigns/from-post', requireAuth, (req: AuthedRequest, res) => {
    const outcome = createDraftCampaignFromPost({
      user: req.user!,
      postId: String(req.body?.postId || ''),
      accountId: String(req.body?.accountId || ''),
      name: String(req.body?.name || ''),
      dailyBudgetCents: Number(req.body?.dailyBudgetCents || 2000),
      days: Number(req.body?.days || 7),
      destinationUrl: typeof req.body?.destinationUrl === 'string' ? req.body.destinationUrl : undefined,
      audienceSummary: String(req.body?.audienceSummary || 'Brasil · Público semelhante'),
      callToAction: typeof req.body?.callToAction === 'string' ? req.body.callToAction : undefined,
      confirmed: req.body?.confirmed === true,
    });
    if (!outcome.ok) {
      res.status(outcome.status || 400).json({ error: outcome.error });
      return;
    }
    res.status(201).json({
      campaign: outcome.campaign,
      overview: buildAdsOverview(req.user!, { client: typeof req.body?.client === 'string' ? req.body.client : undefined }),
    });
  });

  app.post('/api/ads/subscribe', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const config = getAdsAddonConfig();
    if (!config.billingActive) {
      res.status(400).json({
        error:
          'Assinatura do Pacote Anúncios aguardando ativação do preço final no painel Admin. Enquanto isso, você pode explorar o painel em modo demonstração.',
      });
      return;
    }
    const method: 'PIX' | 'CREDIT_CARD' = req.body?.method === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'PIX';
    const env: 'sandbox' | 'production' =
      process.env.ASAAS_ENV === 'production' ? 'production' : 'sandbox';
    const paymentId = newId('pay');
    const asaasPaymentId = `pay_sbx_ads_${paymentId.replace('pay_', '')}`;
    const pixCopyPaste =
      method === 'PIX'
        ? `00020126580014BR.GOV.BCB.PIX0136avatix-ads-${paymentId}5204000053039865405${(
            config.priceMonthlyCents / 100
          ).toFixed(2)}5802BR5911AVATIX POST6009SAO PAULO62070503***6304ABCD`
        : undefined;

    const payment = {
      id: paymentId,
      userId: user.id,
      planId: 'addon_ads',
      method,
      status: 'PENDING' as const,
      amountCents: config.priceMonthlyCents,
      asaasPaymentId,
      pixCopyPaste,
      environment: env,
      createdAt: new Date().toISOString(),
    };
    await persistPaymentToFirestore(req.firebaseIdToken, payment, true);
    db.payments.push(payment);
    addAuditLog(
      'ads_addon_checkout',
      `Cobrança ${env} (${method}) criada para ${config.name} (R$ ${(config.priceMonthlyCents / 100).toFixed(2)}).`,
      user.id,
    );
    saveDb();
    res.status(201).json({ payment, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.patch('/api/admin/firestore-alerts', requireAdmin, (req: AuthedRequest, res) => {
    const db = getDb();
    const dailyReads = Math.max(
      100,
      Math.round(Number(req.body?.dailyReadsThreshold ?? req.body?.dailyReads ?? db.firestoreAlertThresholds?.dailyReads ?? 2000)),
    );
    const dailyWrites = Math.max(
      50,
      Math.round(Number(req.body?.dailyWritesThreshold ?? req.body?.dailyWrites ?? db.firestoreAlertThresholds?.dailyWrites ?? 1000)),
    );
    db.firestoreAlertThresholds = { dailyReads, dailyWrites };
    addAuditLog(
      'admin_firestore_alerts',
      `Alertas Firestore atualizados: ${dailyReads} leituras/dia, ${dailyWrites} gravações/dia.`,
      req.user!.id,
    );
    saveDb();
    res.json({ admin: buildAdminSnapshot() });
  });

  app.post('/api/alerts/:id/dismiss', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const alert = (db.systemAlerts || []).find((a) => a.id === req.params.id && a.userId === user.id);
    if (alert) {
      alert.dismissedAt = new Date().toISOString();
      saveDb();
    }
    res.json({ ok: true, dashboard: buildDashboardSnapshot(user, req) });
  });

  app.post('/api/admin/alerts/check-today', requireAdmin, async (_req, res) => {
    const result = await runDailyPermissionAlertCheck(true);
    res.json({ result, admin: buildAdminSnapshot() });
  });

  app.get('/api/admin/ads/overview', requireAdmin, (_req, res) => {
    res.json(buildAdsAdminOverview());
  });

  app.patch('/api/admin/ads/config', requireAdmin, (req: AuthedRequest, res) => {
    const updated = updateAdsAddonConfig(req.body || {});
    addAuditLog(
      'admin_ads_config',
      `Pacote Anúncios atualizado: R$ ${(updated.priceMonthlyCents / 100).toFixed(2)}/mês, billingActive=${updated.billingActive}, ${updated.includedAdAccounts} conta(s).`,
      req.user!.id,
    );
    saveDb();
    res.json({ admin: buildAdminSnapshot(), config: updated });
  });

  app.post('/api/admin/ads/grant', requireAdmin, (req: AuthedRequest, res) => {
    const targetUserId = String(req.body?.userId || '');
    const grant = req.body?.grant !== false;
    const days = typeof req.body?.days === 'number' ? req.body.days : undefined;
    const sub = grantAdsAccessByAdmin({
      targetUserId,
      actorEmail: req.user!.email,
      grant,
      days,
    });
    if (!sub) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }
    res.json({ admin: buildAdminSnapshot(), subscription: sub });
  });

  // ---- TikTok Creator Info (owner-only, no secret exposed) & Admin Config ----
  app.get('/api/accounts/:id/tiktok-creator-info', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const db = getDb();
    const account = db.accounts.find(
      (a) => a.id === req.params.id && a.userId === user.id && a.provider === 'tiktok',
    );
    if (!account) {
      res.status(404).json({ error: 'Conta TikTok não encontrada.' });
      return;
    }
    const ttConfig = getEffectiveTikTokConfig(getCallbackUrl('tiktok', req));
    const grantedScopes = Array.isArray(account.metaPermissions) ? account.metaPermissions : [];
    const hasVideoPublishScope =
      grantedScopes.length === 0 || grantedScopes.includes('video.publish');

    if (account.mode !== 'oauth') {
      res.json({
        ok: true,
        mode: 'demo',
        tiktokConfig: ttConfig,
        grantedScopes,
        directPostAvailable: true,
        creatorInfo: {
          creatorAvatarUrl: account.avatarUrl,
          creatorUsername: account.handle.replace(/^@/, ''),
          creatorNickname: account.displayName,
          privacyLevelOptions: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
          commentDisabled: false,
          duetDisabled: false,
          stitchDisabled: false,
          maxVideoPostDurationSec: 600,
        },
      });
      return;
    }

    try {
      const accessToken = decryptString(account.encryptedAccessToken);
      const result = await fetchTikTokCreatorInfo(accessToken);
      if (!result.ok) {
        res.status(400).json({
          ok: false,
          errorCode: result.errorCode,
          error: result.error,
          tiktokConfig: ttConfig,
          grantedScopes,
          directPostAvailable: hasVideoPublishScope && result.errorCode !== 'scope_not_authorized',
        });
        return;
      }
      res.json({
        ok: true,
        mode: 'oauth',
        tiktokConfig: ttConfig,
        grantedScopes,
        directPostAvailable: true,
        creatorInfo: result.creatorInfo,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Erro ao consultar informações da conta TikTok.',
        tiktokConfig: ttConfig,
        grantedScopes,
        directPostAvailable: false,
      });
    }
  });

  app.patch('/api/admin/tiktok-config', requireAdmin, (req: AuthedRequest, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const updated = updateTikTokSettings({
      environment:
        body.environment === 'production' || body.environment === 'sandbox'
          ? body.environment
          : undefined,
      directPostEnabled:
        typeof body.directPostEnabled === 'boolean' ? body.directPostEnabled : undefined,
      auditApproved: typeof body.auditApproved === 'boolean' ? body.auditApproved : undefined,
      defaultPublishMode:
        body.defaultPublishMode === 'direct_post' || body.defaultPublishMode === 'upload_draft'
          ? body.defaultPublishMode
          : undefined,
    });
    addAuditLog(
      'admin_tiktok_config',
      `Configuração TikTok atualizada: env=${updated.environment}, directPost=${updated.directPostEnabled}, auditApproved=${updated.auditApproved}, scopes=${updated.requestedScopes.join(',')}.`,
      req.user!.id,
    );
    saveDb();
    res.json({ tiktokConfig: updated, admin: buildAdminSnapshot() });
  });

  // ---- Vite Middleware (dev) or Static Dist (prod) ----
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Always return structured JSON on /api/* errors (never raw HTML pages)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api/')) {
      next(err);
      return;
    }
    const anyErr = err as { type?: string; status?: number; message?: string };
    if (anyErr?.type === 'entity.too.large' || anyErr?.status === 413) {
      res.status(413).json({
        code: 'FILE_TOO_LARGE',
        error: 'A requisição excedeu o limite de tamanho do servidor. Para vídeos grandes, o envio é feito automaticamente em partes de 4 MB.',
      });
      return;
    }
    logUploadTechnicalEvent({
      stage: 'legacy_upload',
      status: 'error',
      code: anyErr?.type || 'UNHANDLED_API_ERROR',
      message: anyErr?.message || String(err),
    });
    if (!res.headersSent) {
      res.status(anyErr?.status && anyErr.status >= 400 && anyErr.status < 600 ? anyErr.status : 500).json({
        code: 'SERVER_ERROR',
        error: 'O servidor encontrou um erro inesperado ao processar a solicitação. Tente novamente em instantes.',
      });
    }
  });

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Avatix Post servidor ativo na porta ${PORT}`);
  });
  httpServer.timeout = 600_000; // 10 min for slow mobile video uploads
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 70_000;
}

bootstrapServer().catch((err) => {
  console.error('Falha ao iniciar Avatix Post:', err);
  process.exit(1);
});
