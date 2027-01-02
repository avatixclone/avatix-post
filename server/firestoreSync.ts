import fs from 'node:fs';
import path from 'node:path';
import type { McpAuditLogEntry, MetaDiscoveryDiagnostic } from '../src/types.ts';
import { hashPassword, newId } from './crypto.ts';
import type { VerifiedFirebaseUser } from './firebaseAuth.ts';
import {
  FirestoreQuotaError,
  fsCreateDoc,
  fsDeleteDoc,
  fsGetDoc,
  fsListCollection,
  fsUpdateDoc,
  recordFirestoreMetric,
  storageDeleteObject,
  storageDownloadEncrypted,
  storageUploadEncrypted,
  storageUploadEncryptedStream,
} from './firestoreRest.ts';
import {
  ADMIN_EMAIL,
  MEDIA_DIR,
  applyLifetimeAdminPrivileges,
  getDb,
  getTikTokPostConfigFromMirror,
  getUserMediaDir,
  safeResolveInside,
  saveDb,
  type StoredAccount,
  type StoredHashtag,
  type StoredMcpKey,
  type StoredMedia,
  type StoredPayment,
  type StoredPost,
  type StoredUser,
} from './store.ts';

const CHUNK_RAW_BYTES = 480 * 1024; // ~640 KB base64 < 800 KB Firestore rule cap
const MAX_CHUNKS_FALLBACK = 12; // ~5.7 MB fallback when Cloud Storage bucket is unavailable

interface FirestoreUserDoc {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  planId: string;
  subscriptionStatus: 'demo' | 'active' | 'past_due' | 'canceled';
  cancelAtPeriodEnd?: boolean;
  accessUntil?: string;
  lgpdConsentAt: string;
  createdAt: string;
  updatedAt: string;
}

interface FirestoreMediaDoc {
  id: string;
  userId: string;
  filename: string;
  mimeType: string;
  mediaType: 'image' | 'video';
  originalSizeBytes: number;
  thumbSizeBytes: number;
  source: 'upload' | 'google_drive';
  driveFileId?: string;
  deleteFromDriveOnPublish: boolean;
  storageObjectPath?: string;
  storageMode?: 'gcs' | 'firestore_chunks' | 'none';
  chunkCount?: number;
  hasOriginalFile: boolean;
  originalDeletedAt?: string;
  thumbDataUrl: string;
  width?: number;
  height?: number;
  aspectRatioLabel?: string;
  isVertical916?: boolean;
  durationSec?: number;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
}

function buildUserDocPayload(user: StoredUser): Record<string, unknown> {
  return {
    id: user.id,
    name: user.name.slice(0, 120),
    email: user.email.slice(0, 160),
    role: user.role,
    planId: user.planId,
    subscriptionStatus: user.subscriptionStatus,
    ...(user.cancelAtPeriodEnd !== undefined ? { cancelAtPeriodEnd: user.cancelAtPeriodEnd } : {}),
    ...(user.accessUntil ? { accessUntil: user.accessUntil } : {}),
    lgpdConsentAt: user.lgpdConsentAt,
  };
}

function sanitizeMetaDiagnostic(diag?: MetaDiscoveryDiagnostic): Record<string, unknown> | undefined {
  if (!diag) return undefined;
  return {
    checkedAt: String(diag.checkedAt || '').slice(0, 64),
    authFlow: String(diag.authFlow || 'unknown').slice(0, 48),
    ...(diag.usedConfigId ? { usedConfigId: String(diag.usedConfigId).slice(0, 80) } : {}),
    ...(diag.tokenType ? { tokenType: String(diag.tokenType).slice(0, 32) } : {}),
    ...(diag.isValid !== undefined ? { isValid: Boolean(diag.isValid) } : {}),
    ...(diag.longLivedExchanged !== undefined ? { longLivedExchanged: Boolean(diag.longLivedExchanged) } : {}),
    ...(diag.expiresAt ? { expiresAt: String(diag.expiresAt).slice(0, 64) } : {}),
    permissionsGranted: (diag.permissionsGranted || []).slice(0, 40).map((s) => String(s).slice(0, 80)),
    permissionsDeclined: (diag.permissionsDeclined || []).slice(0, 40).map((s) => String(s).slice(0, 80)),
    granularScopes: (diag.granularScopes || []).slice(0, 25).map((gs) => ({
      scope: String(gs.scope || '').slice(0, 80),
      targetIdsMasked: (gs.targetIdsMasked || []).slice(0, 25).map((id) => String(id).slice(0, 40)),
      targetCount: Number(gs.targetCount || 0),
    })),
    routes: (diag.routes || []).slice(0, 20).map((r) => ({
      route: String(r.route || '').slice(0, 100),
      count: Number(r.count || 0),
      status: String(r.status || 'empty').slice(0, 16),
      ...(r.error ? { error: String(r.error).slice(0, 260) } : {}),
    })),
    ...(Array.isArray(diag.targetDiagnostics) && diag.targetDiagnostics.length > 0
      ? {
          targetDiagnostics: diag.targetDiagnostics.slice(0, 35).map((td) => ({
            targetIdMasked: String(td.targetIdMasked || '****').slice(0, 40),
            scopeOrRoute: String(td.scopeOrRoute || '').slice(0, 80),
            ...(td.pageName ? { pageName: String(td.pageName).slice(0, 120) } : {}),
            status: String(td.status || 'error').slice(0, 24),
            becameCard: Boolean(td.becameCard),
            hasPageToken: Boolean(td.hasPageToken),
            ...(td.error ? { error: String(td.error).slice(0, 260) } : {}),
          })),
        }
      : {}),
    totalUniquePages: Number(diag.totalUniquePages || 0),
    pagesWithInstagram: Number(diag.pagesWithInstagram || 0),
    diagnosisCode: String(diag.diagnosisCode || 'OK').slice(0, 48),
    diagnosisSummary: String(diag.diagnosisSummary || '').slice(0, 400),
    recommendedAction: String(diag.recommendedAction || 'none').slice(0, 48),
  };
}

function buildAccountDocPayload(account: StoredAccount): Record<string, unknown> {
  const safeDiag = sanitizeMetaDiagnostic(account.metaDiagnostic);
  return {
    id: account.id,
    userId: account.userId,
    provider: account.provider,
    handle: account.handle.slice(0, 100),
    displayName: account.displayName.slice(0, 120),
    ...(account.externalId ? { externalId: account.externalId.slice(0, 160) } : {}),
    ...(account.avatarUrl ? { avatarUrl: account.avatarUrl.slice(0, 1024) } : {}),
    ...(account.accountType ? { accountType: account.accountType } : {}),
    ...(account.profileFetchError ? { profileFetchError: account.profileFetchError.slice(0, 500) } : {}),
    ...(account.pageId ? { pageId: account.pageId.slice(0, 160) } : {}),
    ...(account.encryptedPageAccessToken
      ? { encryptedPageAccessToken: account.encryptedPageAccessToken.slice(0, 8192) }
      : {}),
    ...(account.linkedPageName ? { linkedPageName: account.linkedPageName.slice(0, 120) } : {}),
    ...(account.igUserId ? { igUserId: account.igUserId.slice(0, 160) } : {}),
    ...(account.igUsername ? { igUsername: account.igUsername.slice(0, 100) } : {}),
    ...(account.igDisplayName ? { igDisplayName: account.igDisplayName.slice(0, 120) } : {}),
    ...(account.igAvatarUrl ? { igAvatarUrl: account.igAvatarUrl.slice(0, 1024) } : {}),
    ...(account.metaTasks ? { metaTasks: account.metaTasks.slice(0, 20).map((t) => String(t).slice(0, 48)) } : {}),
    ...(account.metaPermissions
      ? { metaPermissions: account.metaPermissions.slice(0, 40).map((p) => String(p).slice(0, 80)) }
      : {}),
    ...(safeDiag ? { metaDiagnostic: safeDiag } : {}),
    status: account.status,
    mode: account.mode,
    encryptedAccessToken: account.encryptedAccessToken,
    encryptedRefreshToken: account.encryptedRefreshToken,
    tokenExpiresAt: account.tokenExpiresAt,
    rateLimitRemaining: account.rateLimitRemaining,
    lastCheckedAt: account.lastCheckedAt,
  };
}

function buildMediaDocPayload(media: StoredMedia): Record<string, unknown> {
  const thumbDataUrl = (media.thumbDataUrl || '').slice(0, 195000);
  return {
    id: media.id,
    userId: media.userId,
    filename: media.filename.slice(0, 180),
    mimeType: media.mimeType.slice(0, 80),
    mediaType: media.mediaType,
    originalSizeBytes: media.originalSizeBytes,
    thumbSizeBytes: media.thumbSizeBytes,
    source: media.source,
    ...(media.driveFileId ? { driveFileId: media.driveFileId.slice(0, 128) } : {}),
    deleteFromDriveOnPublish: media.deleteFromDriveOnPublish,
    ...(media.storageObjectPath ? { storageObjectPath: media.storageObjectPath.slice(0, 256) } : {}),
    ...(media.storageMode ? { storageMode: media.storageMode } : {}),
    ...(media.chunkCount !== undefined ? { chunkCount: media.chunkCount } : {}),
    hasOriginalFile: Boolean(media.hasOriginalFile),
    ...(media.originalDeletedAt ? { originalDeletedAt: media.originalDeletedAt } : {}),
    thumbDataUrl,
    ...(media.width !== undefined ? { width: media.width } : {}),
    ...(media.height !== undefined ? { height: media.height } : {}),
    ...(media.aspectRatioLabel ? { aspectRatioLabel: media.aspectRatioLabel.slice(0, 64) } : {}),
    ...(media.isVertical916 !== undefined ? { isVertical916: media.isVertical916 } : {}),
    ...(media.durationSec !== undefined ? { durationSec: media.durationSec } : {}),
    orderIndex: media.orderIndex,
  };
}

function buildPostDocPayload(post: StoredPost): Record<string, unknown> {
  return {
    id: post.id,
    userId: post.userId,
    mediaId: post.mediaId,
    status: post.status,
    scheduledAt: post.scheduledAt,
    baseCaption: (post.baseCaption || '').slice(0, 4000),
    networkCaptions: post.networkCaptions || {},
    accountIds: (post.accountIds || []).slice(0, 25),
    aiGenerated: Boolean(post.aiGenerated),
    hashtags: (post.hashtags || []).slice(0, 50),
    retryCount: post.retryCount ?? 0,
    maxRetries: post.maxRetries ?? 3,
    ...(post.nextRetryAt ? { nextRetryAt: post.nextRetryAt } : {}),
    ...(post.lastError ? { lastError: post.lastError.slice(0, 500) } : {}),
    ...(post.simulateError !== undefined ? { simulateError: post.simulateError } : {}),
    ...(post.publishedAt ? { publishedAt: post.publishedAt } : {}),
    results: (post.results || []).slice(0, 25),
  };
}

function buildPaymentDocPayload(payment: StoredPayment): Record<string, unknown> {
  return {
    id: payment.id,
    userId: payment.userId,
    planId: payment.planId,
    method: payment.method,
    status: payment.status,
    amountCents: payment.amountCents,
    asaasPaymentId: payment.asaasPaymentId.slice(0, 128),
    ...(payment.pixCopyPaste ? { pixCopyPaste: payment.pixCopyPaste.slice(0, 2048) } : {}),
    ...(payment.invoiceUrl ? { invoiceUrl: payment.invoiceUrl.slice(0, 512) } : {}),
    environment: payment.environment,
    ...(payment.paidAt ? { paidAt: payment.paidAt } : {}),
  };
}

function buildMcpKeyDocPayload(key: StoredMcpKey): Record<string, unknown> {
  return {
    id: key.id,
    userId: key.userId,
    label: key.label.slice(0, 80),
    assistantName: key.assistantName.slice(0, 80),
    keyPrefix: key.keyPrefix.slice(0, 32),
    keyHash: key.keyHash,
    scopes: key.scopes.slice(0, 5),
    requireConfirmPublish: Boolean(key.requireConfirmPublish),
    requireConfirmBatchDelete: Boolean(key.requireConfirmBatchDelete),
    ...(key.lastUsedAt ? { lastUsedAt: key.lastUsedAt } : {}),
    ...(key.revokedAt ? { revokedAt: key.revokedAt } : {}),
  };
}

const HYDRATION_TTL_MS = 5 * 60 * 1000; // 5 minutes per-user server cache
const MANUAL_REFRESH_DEBOUNCE_MS = 15 * 1000; // At least 15s between explicit fresh=1 hydrations

interface HydrationCacheEntry {
  hydratedAt: number;
  lastQuotaWarning?: string;
}

const hydrationCache = new Map<string, HydrationCacheEntry>();
const inFlightHydration = new Map<string, Promise<{ user: StoredUser; quotaWarning?: string }>>();

export function invalidateUserHydrationCache(userId: string): void {
  hydrationCache.delete(userId);
}

export function getUserHydrationCacheAgeMs(userId: string): number | null {
  const entry = hydrationCache.get(userId);
  if (!entry) return null;
  return Date.now() - entry.hydratedAt;
}

function accountSemanticallyDiffers(localAcc: StoredAccount, fsAcc: StoredAccount): boolean {
  return (
    localAcc.status !== fsAcc.status ||
    localAcc.handle !== fsAcc.handle ||
    localAcc.displayName !== fsAcc.displayName ||
    (localAcc.pageId || '') !== (fsAcc.pageId || '') ||
    (localAcc.externalId || '') !== (fsAcc.externalId || '') ||
    (localAcc.igUserId || '') !== (fsAcc.igUserId || '') ||
    (localAcc.profileFetchError || '') !== (fsAcc.profileFetchError || '') ||
    Math.abs((localAcc.rateLimitRemaining ?? 0) - (fsAcc.rateLimitRemaining ?? 0)) >= 1
  );
}

function postSemanticallyDiffers(localPost: StoredPost, fsPost: StoredPost): boolean {
  const localPubCount = (localPost.results || []).filter((r) => r.status === 'published').length;
  const fsPubCount = (fsPost.results || []).filter((r) => r.status === 'published').length;
  const localFailCount = (localPost.results || []).filter((r) => r.status === 'failed').length;
  const fsFailCount = (fsPost.results || []).filter((r) => r.status === 'failed').length;
  return (
    localPost.status !== fsPost.status ||
    localPubCount !== fsPubCount ||
    localFailCount !== fsFailCount ||
    (localPost.lastError || '') !== (fsPost.lastError || '') ||
    (localPost.publishedAt || '') !== (fsPost.publishedAt || '') ||
    localPost.scheduledAt !== fsPost.scheduledAt ||
    (localPost.baseCaption || '') !== (fsPost.baseCaption || '')
  );
}

export async function ensureAndHydrateUserFromFirestore(
  idToken: string,
  fbUser: VerifiedFirebaseUser,
  options?: { force?: boolean; allowManualRefresh?: boolean },
): Promise<StoredUser> {
  const result = await ensureAndHydrateUserFromFirestoreWithMeta(idToken, fbUser, options);
  return result.user;
}

export async function ensureAndHydrateUserFromFirestoreWithMeta(
  idToken: string,
  fbUser: VerifiedFirebaseUser,
  options?: { force?: boolean; allowManualRefresh?: boolean },
): Promise<{ user: StoredUser; fromCache: boolean; quotaWarning?: string }> {
  const uid = fbUser.uid;
  const db = getDb();
  const existingLocalUser = db.users.find((u) => u.id === uid);
  const cached = hydrationCache.get(uid);
  const nowMs = Date.now();

  if (existingLocalUser && cached) {
    const ageMs = nowMs - cached.hydratedAt;
    const withinTtl = ageMs < HYDRATION_TTL_MS;
    const withinDebounce = options?.allowManualRefresh && ageMs < MANUAL_REFRESH_DEBOUNCE_MS;
    if ((!options?.force && withinTtl) || withinDebounce) {
      recordFirestoreMetric('cache_hit', 'auth_hydrate', 1);
      return { user: existingLocalUser, fromCache: true, quotaWarning: cached.lastQuotaWarning };
    }
  }

  const inflight = inFlightHydration.get(uid);
  if (inflight) {
    const res = await inflight;
    return { user: res.user, fromCache: true, quotaWarning: res.quotaWarning };
  }

  recordFirestoreMetric('cache_miss', 'auth_hydrate', 1);

  const task = (async (): Promise<{ user: StoredUser; quotaWarning?: string }> => {
    try {
      let userDoc = await fsGetDoc<FirestoreUserDoc>(idToken, `users/${uid}`, 'auth_hydrate');
      const now = new Date().toISOString();

      if (!userDoc) {
        const newUser: StoredUser = {
          id: uid,
          name: fbUser.name,
          email: fbUser.email,
          passwordHash: hashPassword(newId('fbpass')),
          role: fbUser.email === ADMIN_EMAIL ? 'admin' : 'user',
          planId: 'free',
          subscriptionStatus: 'demo',
          createdAt: now,
          lgpdConsentAt: now,
        };
        applyLifetimeAdminPrivileges(newUser);
        await fsCreateDoc(idToken, `users/${uid}`, buildUserDocPayload(newUser), ['createdAt', 'updatedAt'], 'auth_hydrate');

        const starterHashtag: StoredHashtag = {
          id: newId('ht'),
          userId: uid,
          name: 'Pequeno negócio BR',
          tags: '#pequenonegocio #empreendedorismo #novidades #dicas #brasil',
        };
        await fsCreateDoc(
          idToken,
          `users/${uid}/hashtags/${starterHashtag.id}`,
          {
            id: starterHashtag.id,
            userId: uid,
            name: starterHashtag.name,
            tags: starterHashtag.tags,
          },
          ['createdAt'],
          'auth_hydrate',
        );
        userDoc = {
          ...buildUserDocPayload(newUser),
          createdAt: now,
          updatedAt: now,
        } as FirestoreUserDoc;
      }

      // Bounded parallel reads with per-flow telemetry (prevents unbounded scans!)
      const [accounts, mediaDocs, posts, hashtags, payments, mcpKeys, mcpLogs] = await Promise.all([
        fsListCollection<StoredAccount>(idToken, `users/${uid}/accounts`, 50, 'accounts'),
        fsListCollection<FirestoreMediaDoc>(idToken, `users/${uid}/media`, 200, 'media'),
        fsListCollection<StoredPost>(idToken, `users/${uid}/posts`, 250, 'posts'),
        fsListCollection<StoredHashtag & { createdAt?: string }>(idToken, `users/${uid}/hashtags`, 50, 'auth_hydrate'),
        fsListCollection<StoredPayment>(idToken, `users/${uid}/payments`, 50, 'auth_hydrate'),
        fsListCollection<StoredMcpKey>(idToken, `users/${uid}/mcpKeys`, 20, 'mcp'),
        fsListCollection<McpAuditLogEntry>(idToken, `users/${uid}/mcpLogs`, 50, 'mcp'),
      ]);

      const currentLocal = db.users.find((u) => u.id === uid);
      const storedUser: StoredUser = {
        id: uid,
        name: userDoc.name,
        email: userDoc.email,
        passwordHash: currentLocal?.passwordHash || hashPassword(newId('fbpass')),
        role: userDoc.role,
        planId: userDoc.planId,
        subscriptionStatus: userDoc.subscriptionStatus,
        cancelAtPeriodEnd: userDoc.cancelAtPeriodEnd,
        accessUntil: userDoc.accessUntil,
        createdAt: userDoc.createdAt || now,
        lgpdConsentAt: userDoc.lgpdConsentAt || now,
      };

      if (applyLifetimeAdminPrivileges(storedUser)) {
        await fsUpdateDoc(
          idToken,
          `users/${uid}`,
          {
            role: storedUser.role,
            planId: storedUser.planId,
            subscriptionStatus: storedUser.subscriptionStatus,
            cancelAtPeriodEnd: false,
            accessUntil: storedUser.accessUntil,
          },
          true,
          'auth_hydrate',
        );
      }

      // Reconcile local state vs Firestore so background scheduler progress & media cleanup are NEVER overwritten by stale Firestore docs!
      const localAccountsMap = new Map(db.accounts.filter((a) => a.userId === uid).map((a) => [a.id, a]));
      const localMediaMap = new Map(db.media.filter((m) => m.userId === uid).map((m) => [m.id, m]));
      const localPostsMap = new Map(db.posts.filter((p) => p.userId === uid).map((p) => [p.id, p]));

      db.users = db.users.filter((u) => u.id !== uid);
      db.users.push(storedUser);

      const accountsToSyncBack: StoredAccount[] = [];
      const reconciledAccounts: StoredAccount[] = [];
      const seenAccountIds = new Set<string>();
      for (const fsAcc of accounts) {
        seenAccountIds.add(fsAcc.id);
        const localAcc = localAccountsMap.get(fsAcc.id);
        const localCheckedMs = localAcc ? Date.parse(localAcc.lastCheckedAt || '') || 0 : 0;
        const fsCheckedMs = Date.parse(fsAcc.lastCheckedAt || '') || 0;
        if (localAcc && localCheckedMs > fsCheckedMs && accountSemanticallyDiffers(localAcc, fsAcc)) {
          reconciledAccounts.push(localAcc);
          accountsToSyncBack.push(localAcc);
        } else if (localAcc && !accountSemanticallyDiffers(localAcc, fsAcc)) {
          // Semantic equality: keep existing local copy without triggering redundant Firestore write!
          reconciledAccounts.push(fsCheckedMs >= localCheckedMs ? fsAcc : localAcc);
        } else {
          reconciledAccounts.push(fsAcc);
        }
      }
      for (const localAcc of localAccountsMap.values()) {
        if (!seenAccountIds.has(localAcc.id)) {
          reconciledAccounts.push(localAcc);
        }
      }
      const scoreAccountHealth = (a: StoredAccount): number => {
        let score = 0;
        if (a.status === 'active') score += 100;
        if (a.pageId) score += 20;
        if (a.linkedPageName) score += 15;
        if (a.encryptedPageAccessToken) score += 30;
        if (!a.profileFetchError) score += 10;
        if (a.handle && a.handle.startsWith('@')) score += 5;
        return score;
      };
      const dedupedByKey = new Map<string, StoredAccount>();
      const finalAccounts: StoredAccount[] = [];
      for (const acc of reconciledAccounts) {
        const extId = String(acc.externalId || '').trim();
        if (acc.status === 'revoked' || !extId) {
          finalAccounts.push(acc);
          continue;
        }
        const key = `${acc.provider}::${extId}`;
        const existing = dedupedByKey.get(key);
        if (!existing) {
          dedupedByKey.set(key, acc);
          finalAccounts.push(acc);
          continue;
        }
        const existingScore = scoreAccountHealth(existing);
        const accScore = scoreAccountHealth(acc);
        const existingMs = Date.parse(existing.lastCheckedAt || '') || 0;
        const accMs = Date.parse(acc.lastCheckedAt || '') || 0;
        if (accScore > existingScore || (accScore === existingScore && accMs > existingMs)) {
          const idx = finalAccounts.indexOf(existing);
          if (idx >= 0) finalAccounts[idx] = acc;
          dedupedByKey.set(key, acc);
        }
      }
      db.accounts = db.accounts.filter((a) => a.userId !== uid).concat(finalAccounts);

      const mediaToCleanupInFs: StoredMedia[] = [];
      const mediaToCacheLocally: StoredMedia[] = [];
      const hydratedMedia: StoredMedia[] = mediaDocs.map((m) => {
        const prev = localMediaMap.get(m.id);
        const localCleaned = Boolean(prev && prev.originalDeletedAt && !prev.hasOriginalFile);
        const item: StoredMedia = {
          id: m.id,
          userId: m.userId,
          filename: m.filename,
          mimeType: m.mimeType,
          mediaType: m.mediaType,
          originalSizeBytes: m.originalSizeBytes,
          thumbSizeBytes: m.thumbSizeBytes,
          source: m.source,
          driveFileId: m.driveFileId,
          deleteFromDriveOnPublish: m.deleteFromDriveOnPublish,
          encryptedFilePath: localCleaned ? undefined : prev?.encryptedFilePath,
          storageObjectPath: localCleaned ? undefined : m.storageObjectPath,
          storageMode: localCleaned ? 'none' : m.storageMode,
          chunkCount: localCleaned ? 0 : m.chunkCount,
          hasOriginalFile: localCleaned ? false : m.hasOriginalFile,
          originalDeletedAt: localCleaned ? prev?.originalDeletedAt : m.originalDeletedAt,
          thumbPath: prev?.thumbPath || `${uid}/${m.id}.jpg`,
          thumbDataUrl: m.thumbDataUrl,
          width: m.width,
          height: m.height,
          aspectRatioLabel: m.aspectRatioLabel,
          isVertical916: m.isVertical916,
          durationSec: m.durationSec,
          orderIndex: m.orderIndex,
          createdAt: m.createdAt,
        };
        if (localCleaned && m.hasOriginalFile) {
          mediaToCleanupInFs.push(item);
        } else if (item.hasOriginalFile && !item.originalDeletedAt) {
          let hasDiskFile = false;
          if (item.encryptedFilePath) {
            try {
              hasDiskFile = fs.existsSync(safeResolveInside(MEDIA_DIR, item.encryptedFilePath));
            } catch {
              hasDiskFile = false;
            }
          }
          if (!hasDiskFile && (item.storageMode === 'gcs' || item.storageMode === 'firestore_chunks')) {
            mediaToCacheLocally.push(item);
          }
        }
        return item;
      });
      db.media = db.media.filter((m) => m.userId !== uid).concat(hydratedMedia);

      const postsToSyncBack: Array<{ post: StoredPost; isNew: boolean }> = [];
      const reconciledPosts: StoredPost[] = [];
      const seenPostIds = new Set<string>();
      for (const fsPost of posts) {
        seenPostIds.add(fsPost.id);
        const localPost = localPostsMap.get(fsPost.id);
        if (localPost) {
          const differs = postSemanticallyDiffers(localPost, fsPost);
          if (!differs) {
            reconciledPosts.push(localPost);
            continue;
          }
          const localPublishedCount = (localPost.results || []).filter((r) => r.status === 'published').length;
          const fsPublishedCount = (fsPost.results || []).filter((r) => r.status === 'published').length;
          const localUpdatedMs = Date.parse(localPost.updatedAt || '') || 0;
          const fsUpdatedMs = Date.parse(fsPost.updatedAt || '') || 0;
          const localIsFresher =
            localPublishedCount > fsPublishedCount ||
            (localPost.status === 'published' && fsPost.status !== 'published') ||
            (localUpdatedMs > fsUpdatedMs && (localPost.results?.length || 0) >= (fsPost.results?.length || 0));

          if (localIsFresher) {
            if (!localPost.tiktokConfig) {
              localPost.tiktokConfig = getTikTokPostConfigFromMirror(localPost.id);
            }
            reconciledPosts.push(localPost);
            postsToSyncBack.push({ post: localPost, isNew: false });
            continue;
          }
        }
        const preservedTikTok =
          fsPost.tiktokConfig ||
          localPost?.tiktokConfig ||
          getTikTokPostConfigFromMirror(fsPost.id);
        reconciledPosts.push(
          preservedTikTok ? { ...fsPost, tiktokConfig: preservedTikTok } : fsPost,
        );
      }
      for (const localPost of localPostsMap.values()) {
        if (!seenPostIds.has(localPost.id)) {
          reconciledPosts.push(localPost);
          postsToSyncBack.push({ post: localPost, isNew: true });
        }
      }
      db.posts = db.posts.filter((p) => p.userId !== uid).concat(reconciledPosts);

      db.hashtags = db.hashtags
        .filter((h) => h.userId !== uid)
        .concat(hashtags.map(({ id, userId, name, tags }) => ({ id, userId, name, tags })));
      db.payments = db.payments.filter((p) => p.userId !== uid).concat(payments);

      // Reconcile MCP keys instead of blindly overwriting so a deploy/stale read NEVER drops or un-revokes keys
      const localMcpKeysMap = new Map(
        db.mcpKeys.filter((k) => k.userId === uid).map((k) => [k.id, k]),
      );
      const seenMcpKeyIds = new Set<string>();
      const reconciledMcpKeys: StoredMcpKey[] = [];
      const mcpKeysToSyncBack: Array<{ key: StoredMcpKey; isNew: boolean }> = [];
      for (const fsKey of mcpKeys) {
        seenMcpKeyIds.add(fsKey.id);
        const localKey = localMcpKeysMap.get(fsKey.id);
        if (localKey) {
          const mergedRevokedAt = localKey.revokedAt || fsKey.revokedAt;
          const localUsedMs = localKey.lastUsedAt ? Date.parse(localKey.lastUsedAt) || 0 : 0;
          const fsUsedMs = fsKey.lastUsedAt ? Date.parse(fsKey.lastUsedAt) || 0 : 0;
          const mergedLastUsedAt = localUsedMs >= fsUsedMs ? localKey.lastUsedAt : fsKey.lastUsedAt;
          const merged: StoredMcpKey = {
            ...fsKey,
            revokedAt: mergedRevokedAt,
            lastUsedAt: mergedLastUsedAt,
            allowAdsActions: localKey.allowAdsActions ?? fsKey.allowAdsActions,
          };
          reconciledMcpKeys.push(merged);
          if ((localKey.revokedAt && !fsKey.revokedAt) || localUsedMs > fsUsedMs) {
            mcpKeysToSyncBack.push({ key: merged, isNew: false });
          }
        } else {
          reconciledMcpKeys.push(fsKey);
        }
      }
      for (const localKey of localMcpKeysMap.values()) {
        if (!seenMcpKeyIds.has(localKey.id)) {
          reconciledMcpKeys.push(localKey);
          mcpKeysToSyncBack.push({ key: localKey, isNew: true });
        }
      }
      db.mcpKeys = db.mcpKeys.filter((k) => k.userId !== uid).concat(reconciledMcpKeys);

      db.mcpLogs = db.mcpLogs
        .filter((l) => l.userId !== uid)
        .concat(mcpLogs)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 400);

      saveDb();
      hydrationCache.set(uid, { hydratedAt: Date.now() });

      // Write back ONLY semantically newer records (stops timestamp jitter write loops!)
      for (const item of postsToSyncBack) {
        void persistPostToFirestore(idToken, item.post, item.isNew).catch(() => undefined);
      }
      for (const acc of accountsToSyncBack) {
        void persistAccountToFirestore(idToken, acc, false).catch(() => undefined);
      }
      for (const item of mcpKeysToSyncBack) {
        void persistMcpKeyToFirestore(idToken, item.key, item.isNew).catch(() => undefined);
      }
      for (const m of mediaToCleanupInFs) {
        void cleanupMediaOriginalInFirestore(idToken, m).catch(() => undefined);
      }
      if (mediaToCacheLocally.length > 0) {
        void (async () => {
          const userMediaDir = getUserMediaDir(uid);
          let updatedAny = false;
          for (const m of mediaToCacheLocally) {
            try {
              const encBuf = await loadEncryptedMediaFromCloud(idToken, m);
              if (encBuf && encBuf.length > 0) {
                const rel = path.join(uid, `${m.id}.enc`);
                fs.mkdirSync(userMediaDir, { recursive: true });
                fs.writeFileSync(safeResolveInside(MEDIA_DIR, rel), encBuf);
                m.encryptedFilePath = rel;
                updatedAny = true;
              }
            } catch {
              // ignore transient cache warm error
            }
          }
          if (updatedAny) saveDb();
        })();
      }

      return { user: storedUser };
    } catch (err) {
      if (err instanceof FirestoreQuotaError && existingLocalUser) {
        hydrationCache.set(uid, {
          hydratedAt: Date.now(),
          lastQuotaWarning: err.message,
        });
        return { user: existingLocalUser, quotaWarning: err.message };
      }
      throw err;
    }
  })();

  inFlightHydration.set(uid, task);
  try {
    const out = await task;
    return {
      user: out.user,
      fromCache: Boolean(out.quotaWarning),
      quotaWarning: out.quotaWarning,
    };
  } finally {
    inFlightHydration.delete(uid);
  }
}

export async function syncUserProfileToFirestore(idToken: string | undefined, user: StoredUser): Promise<void> {
  if (!idToken) return;
  await fsUpdateDoc(idToken, `users/${user.id}`, {
    name: user.name.slice(0, 120),
    planId: user.planId,
    subscriptionStatus: user.subscriptionStatus,
    ...(user.cancelAtPeriodEnd !== undefined ? { cancelAtPeriodEnd: user.cancelAtPeriodEnd } : {}),
    ...(user.accessUntil ? { accessUntil: user.accessUntil } : {}),
  });
}

export async function persistAccountToFirestore(
  idToken: string | undefined,
  account: StoredAccount,
  isNew: boolean,
): Promise<void> {
  if (!idToken) return;
  const path = `users/${account.userId}/accounts/${account.id}`;
  if (isNew) {
    await fsCreateDoc(idToken, path, buildAccountDocPayload(account), ['createdAt', 'updatedAt']);
  } else {
    const safeDiag = sanitizeMetaDiagnostic(account.metaDiagnostic);
    await fsUpdateDoc(idToken, path, {
      handle: account.handle.slice(0, 100),
      displayName: account.displayName.slice(0, 120),
      externalId: account.externalId ? account.externalId.slice(0, 160) : '',
      ...(account.avatarUrl ? { avatarUrl: account.avatarUrl.slice(0, 1024) } : {}),
      ...(account.accountType ? { accountType: account.accountType } : {}),
      profileFetchError: account.profileFetchError ? account.profileFetchError.slice(0, 500) : '',
      pageId: account.pageId ? account.pageId.slice(0, 160) : '',
      ...(account.encryptedPageAccessToken
        ? { encryptedPageAccessToken: account.encryptedPageAccessToken.slice(0, 8192) }
        : {}),
      linkedPageName: account.linkedPageName ? account.linkedPageName.slice(0, 120) : '',
      igUserId: account.igUserId ? account.igUserId.slice(0, 160) : '',
      igUsername: account.igUsername ? account.igUsername.slice(0, 100) : '',
      igDisplayName: account.igDisplayName ? account.igDisplayName.slice(0, 120) : '',
      ...(account.igAvatarUrl ? { igAvatarUrl: account.igAvatarUrl.slice(0, 1024) } : {}),
      ...(account.metaTasks ? { metaTasks: account.metaTasks.slice(0, 20).map((t) => String(t).slice(0, 48)) } : {}),
      ...(account.metaPermissions
        ? { metaPermissions: account.metaPermissions.slice(0, 40).map((p) => String(p).slice(0, 80)) }
        : {}),
      ...(safeDiag ? { metaDiagnostic: safeDiag } : {}),
      status: account.status,
      mode: account.mode,
      encryptedAccessToken: account.encryptedAccessToken,
      encryptedRefreshToken: account.encryptedRefreshToken,
      tokenExpiresAt: account.tokenExpiresAt,
      rateLimitRemaining: account.rateLimitRemaining,
      lastCheckedAt: account.lastCheckedAt,
    });
  }
}

export async function deleteAccountFromFirestore(
  idToken: string | undefined,
  userId: string,
  accountId: string,
): Promise<void> {
  if (!idToken) return;
  await fsDeleteDoc(idToken, `users/${userId}/accounts/${accountId}`);
}

export async function persistMediaToFirestore(
  idToken: string | undefined,
  media: StoredMedia,
  encryptedOriginalBuffer?: Buffer,
  encryptedFileAbsPath?: string,
): Promise<void> {
  if (!idToken) return;
  let storageMode: 'gcs' | 'firestore_chunks' | 'none' = media.storageMode || 'none';
  let storageObjectPath = media.storageObjectPath;
  let chunkCount = media.chunkCount;

  if (encryptedOriginalBuffer && encryptedOriginalBuffer.length > 0) {
    const objectPath = `users/${media.userId}/media/${media.id}.enc`;
    const uploadedToGcs = await storageUploadEncrypted(idToken, objectPath, encryptedOriginalBuffer);
    if (uploadedToGcs) {
      storageMode = 'gcs';
      storageObjectPath = objectPath;
    } else {
      const totalChunks = Math.ceil(encryptedOriginalBuffer.length / CHUNK_RAW_BYTES);
      if (totalChunks <= MAX_CHUNKS_FALLBACK) {
        storageMode = 'firestore_chunks';
        chunkCount = totalChunks;
      } else {
        storageMode = 'none';
      }
    }
    media.storageMode = storageMode;
    media.storageObjectPath = storageObjectPath;
    media.chunkCount = chunkCount;
    media.hasOriginalFile = true;
  } else if (encryptedFileAbsPath) {
    const objectPath = `users/${media.userId}/media/${media.id}.enc`;
    const uploadedToGcs = await storageUploadEncryptedStream(idToken, objectPath, encryptedFileAbsPath);
    if (uploadedToGcs) {
      storageMode = 'gcs';
      storageObjectPath = objectPath;
    } else {
      // Large file stays encrypted on persistent disk (AES-256-GCM) until published
      storageMode = 'none';
    }
    media.storageMode = storageMode;
    media.storageObjectPath = storageObjectPath;
    media.chunkCount = 0;
    media.hasOriginalFile = true;
  }

  await fsCreateDoc(
    idToken,
    `users/${media.userId}/media/${media.id}`,
    buildMediaDocPayload(media),
    ['createdAt', 'updatedAt'],
  );

  if (encryptedOriginalBuffer && storageMode === 'firestore_chunks' && chunkCount) {
    for (let i = 0; i < chunkCount; i += 1) {
      const slice = encryptedOriginalBuffer.subarray(i * CHUNK_RAW_BYTES, (i + 1) * CHUNK_RAW_BYTES);
      const chunkId = `chunk_${i}`;
      await fsCreateDoc(
        idToken,
        `users/${media.userId}/media/${media.id}/chunks/${chunkId}`,
        {
          id: chunkId,
          userId: media.userId,
          mediaId: media.id,
          index: i,
          dataB64: slice.toString('base64'),
        },
        ['createdAt'],
      );
    }
  }
}

export async function updateMediaOrderInFirestore(
  idToken: string | undefined,
  media: StoredMedia,
): Promise<void> {
  if (!idToken) return;
  await fsUpdateDoc(idToken, `users/${media.userId}/media/${media.id}`, {
    orderIndex: media.orderIndex,
  });
}

export async function loadEncryptedMediaFromCloud(
  idToken: string | undefined,
  media: StoredMedia,
): Promise<Buffer | null> {
  if (!idToken) return null;
  if (media.storageMode === 'gcs' && media.storageObjectPath) {
    const buf = await storageDownloadEncrypted(idToken, media.storageObjectPath);
    if (buf) return buf;
  }
  if (media.storageMode === 'firestore_chunks' && media.chunkCount && media.chunkCount > 0) {
    const chunks = await fsListCollection<{ index: number; dataB64: string }>(
      idToken,
      `users/${media.userId}/media/${media.id}/chunks`,
      50,
    );
    chunks.sort((a, b) => a.index - b.index);
    if (chunks.length > 0) {
      return Buffer.concat(chunks.map((c) => Buffer.from(c.dataB64, 'base64')));
    }
  }
  return null;
}

export async function cleanupMediaOriginalInFirestore(
  idToken: string | undefined,
  media: StoredMedia,
): Promise<void> {
  if (!idToken) return;
  if (media.storageObjectPath) {
    await storageDeleteObject(idToken, media.storageObjectPath);
  }
  if (media.chunkCount && media.chunkCount > 0) {
    for (let i = 0; i < media.chunkCount; i += 1) {
      await fsDeleteDoc(idToken, `users/${media.userId}/media/${media.id}/chunks/chunk_${i}`);
    }
  }
  media.hasOriginalFile = false;
  media.storageMode = 'none';
  media.storageObjectPath = undefined;
  media.chunkCount = 0;
  await fsUpdateDoc(idToken, `users/${media.userId}/media/${media.id}`, {
    hasOriginalFile: false,
    originalDeletedAt: media.originalDeletedAt || new Date().toISOString(),
    storageMode: 'none',
    chunkCount: 0,
  });
}

export async function deleteMediaFromFirestore(
  idToken: string | undefined,
  media: StoredMedia,
): Promise<void> {
  if (!idToken) return;
  if (media.storageObjectPath) {
    await storageDeleteObject(idToken, media.storageObjectPath);
  }
  if (media.chunkCount && media.chunkCount > 0) {
    for (let i = 0; i < media.chunkCount; i += 1) {
      await fsDeleteDoc(idToken, `users/${media.userId}/media/${media.id}/chunks/chunk_${i}`);
    }
  }
  await fsDeleteDoc(idToken, `users/${media.userId}/media/${media.id}`);
}

export async function persistPostToFirestore(
  idToken: string | undefined,
  post: StoredPost,
  isNew: boolean,
): Promise<void> {
  if (!idToken) return;
  const path = `users/${post.userId}/posts/${post.id}`;
  if (isNew) {
    await fsCreateDoc(idToken, path, buildPostDocPayload(post), ['createdAt', 'updatedAt']);
  } else {
    await fsUpdateDoc(idToken, path, {
      status: post.status,
      scheduledAt: post.scheduledAt,
      baseCaption: (post.baseCaption || '').slice(0, 4000),
      networkCaptions: post.networkCaptions || {},
      accountIds: (post.accountIds || []).slice(0, 25),
      hashtags: (post.hashtags || []).slice(0, 50),
      retryCount: post.retryCount ?? 0,
      nextRetryAt: post.nextRetryAt || '',
      lastError: post.lastError ? post.lastError.slice(0, 500) : '',
      ...(post.publishedAt ? { publishedAt: post.publishedAt } : {}),
      results: (post.results || []).slice(0, 25),
    });
  }
}

export async function deletePostFromFirestore(
  idToken: string | undefined,
  userId: string,
  postId: string,
): Promise<void> {
  if (!idToken) return;
  await fsDeleteDoc(idToken, `users/${userId}/posts/${postId}`);
}

export async function persistHashtagToFirestore(
  idToken: string | undefined,
  hashtag: StoredHashtag,
): Promise<void> {
  if (!idToken) return;
  await fsCreateDoc(
    idToken,
    `users/${hashtag.userId}/hashtags/${hashtag.id}`,
    {
      id: hashtag.id,
      userId: hashtag.userId,
      name: hashtag.name.slice(0, 80),
      tags: hashtag.tags.slice(0, 1000),
    },
    ['createdAt'],
  );
}

export async function deleteHashtagFromFirestore(
  idToken: string | undefined,
  userId: string,
  hashtagId: string,
): Promise<void> {
  if (!idToken) return;
  await fsDeleteDoc(idToken, `users/${userId}/hashtags/${hashtagId}`);
}

export async function persistPaymentToFirestore(
  idToken: string | undefined,
  payment: StoredPayment,
  isNew: boolean,
): Promise<void> {
  if (!idToken) return;
  const path = `users/${payment.userId}/payments/${payment.id}`;
  if (isNew) {
    await fsCreateDoc(idToken, path, buildPaymentDocPayload(payment), ['createdAt', 'updatedAt']);
  } else {
    await fsUpdateDoc(idToken, path, {
      status: payment.status,
      ...(payment.paidAt ? { paidAt: payment.paidAt } : {}),
    });
  }
}

export async function persistMcpKeyToFirestore(
  idToken: string | undefined,
  key: StoredMcpKey,
  isNew: boolean,
  updateMode: 'all' | 'usage' | 'permissions' = 'all',
): Promise<void> {
  if (!idToken) return;
  const path = `users/${key.userId}/mcpKeys/${key.id}`;
  if (isNew) {
    await fsCreateDoc(idToken, path, buildMcpKeyDocPayload(key), ['createdAt', 'updatedAt']);
    return;
  }
  // firestore.rules validates updates in two distinct field groups:
  // Group A: ['lastUsedAt', 'revokedAt', 'updatedAt']
  // Group B: ['scopes', 'requireConfirmPublish', 'requireConfirmBatchDelete', 'updatedAt']
  if (updateMode === 'all' || updateMode === 'usage') {
    const usagePatch: Record<string, unknown> = {
      ...(key.lastUsedAt ? { lastUsedAt: key.lastUsedAt } : {}),
      ...(key.revokedAt ? { revokedAt: key.revokedAt } : {}),
    };
    if (Object.keys(usagePatch).length > 0) {
      await fsUpdateDoc(idToken, path, usagePatch);
    }
  }
  if (updateMode === 'all' || updateMode === 'permissions') {
    await fsUpdateDoc(idToken, path, {
      scopes: key.scopes.slice(0, 5),
      requireConfirmPublish: Boolean(key.requireConfirmPublish),
      requireConfirmBatchDelete: Boolean(key.requireConfirmBatchDelete),
    });
  }
}

export async function persistMcpLogToFirestore(
  idToken: string | undefined,
  log: McpAuditLogEntry,
): Promise<void> {
  if (!idToken) return;
  await fsCreateDoc(
    idToken,
    `users/${log.userId}/mcpLogs/${log.id}`,
    {
      id: log.id,
      userId: log.userId,
      keyId: log.keyId.slice(0, 128),
      keyLabel: log.keyLabel.slice(0, 80),
      assistantName: log.assistantName.slice(0, 80),
      toolName: log.toolName.slice(0, 64),
      ...(log.accountSummary ? { accountSummary: log.accountSummary.slice(0, 240) } : {}),
      ...(log.mediaSummary ? { mediaSummary: log.mediaSummary.slice(0, 240) } : {}),
      status: log.status,
      detail: log.detail.slice(0, 500),
    },
    ['createdAt'],
  );
}

export async function deleteAllUserDataFromFirestore(
  idToken: string | undefined,
  userId: string,
): Promise<void> {
  if (!idToken) return;
  const [accounts, media, posts, hashtags, payments, mcpKeys, mcpLogs] = await Promise.all([
    fsListCollection<{ id: string }>(idToken, `users/${userId}/accounts`),
    fsListCollection<StoredMedia>(idToken, `users/${userId}/media`),
    fsListCollection<{ id: string }>(idToken, `users/${userId}/posts`),
    fsListCollection<{ id: string }>(idToken, `users/${userId}/hashtags`),
    fsListCollection<{ id: string }>(idToken, `users/${userId}/payments`),
    fsListCollection<{ id: string }>(idToken, `users/${userId}/mcpKeys`),
    fsListCollection<{ id: string }>(idToken, `users/${userId}/mcpLogs`),
  ]);

  await Promise.all([
    ...accounts.map((a) => fsDeleteDoc(idToken, `users/${userId}/accounts/${a.id}`)),
    ...media.map((m) => deleteMediaFromFirestore(idToken, m)),
    ...posts.map((p) => fsDeleteDoc(idToken, `users/${userId}/posts/${p.id}`)),
    ...hashtags.map((h) => fsDeleteDoc(idToken, `users/${userId}/hashtags/${h.id}`)),
    ...payments.map((p) => fsDeleteDoc(idToken, `users/${userId}/payments/${p.id}`)),
    ...mcpKeys.map((k) => fsDeleteDoc(idToken, `users/${userId}/mcpKeys/${k.id}`)),
    ...mcpLogs.map((l) => fsDeleteDoc(idToken, `users/${userId}/mcpLogs/${l.id}`)),
  ]);

  await fsDeleteDoc(idToken, `users/${userId}`);
}
