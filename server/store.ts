import fs from 'node:fs';
import path from 'node:path';
import type {
  AccountStatus,
  AdsAccount,
  AdsAddonConfig,
  AdsAuditEntry,
  AdsCampaign,
  AdsDailyPoint,
  AdsSubscriptionStatus,
  McpAuditLogEntry,
  McpScope,
  MetaDiscoveryDiagnostic,
  Plan,
  PostResult,
  PostStatus,
  PublicLinkedAccount,
  PublicMcpKey,
  PublicMediaItem,
  PublicPayment,
  PublicPost,
  PublicUser,
  SavedHashtagGroup,
  SchedulerRunLog,
  SocialProvider,
  StorageSummary,
  SystemAlertItem,
  TikTokConfig,
  TikTokDirectPostConfig,
  TikTokEnvironment,
  TikTokPublishMode,
  UploadLimits,
  UsageBreakdown,
} from '../src/types.ts';
import { newId } from './crypto.ts';

export const APP_TIMEZONE = 'America/Sao_Paulo';
export const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'comercial@avatix.com.br').trim().toLowerCase();
export const LIFETIME_ADMIN_ACCESS_UNTIL = '2099-12-31T23:59:59.000Z';
export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const THUMBS_DIR = path.join(DATA_DIR, 'thumbs');
export const UPLOADS_TMP_DIR = path.join(DATA_DIR, 'uploads_tmp');
export const UPLOAD_CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB (8x below Cloud Run's 32 MB HTTP/1 limit)
export const MAX_VIDEO_DURATION_SEC = 900; // 15 minutes
export const DEFAULT_MAX_FILES_PER_BATCH = 100;
const DB_PATH = path.join(DATA_DIR, 'db.json');
const MCP_KEYS_REGISTRY_PATH = path.join(DATA_DIR, 'mcp_keys_registry.json');
const TIKTOK_POST_CONFIGS_PATH = path.join(DATA_DIR, 'tiktok_post_configs.json');

export interface StoredUser extends PublicUser {
  passwordHash: string;
  asaasCustomerId?: string;
  asaasSubscriptionId?: string;
}

export interface StoredAccount {
  id: string;
  userId: string;
  provider: SocialProvider;
  handle: string;
  displayName: string;
  externalId?: string;
  avatarUrl?: string;
  accountType?: 'personal' | 'page' | 'channel' | 'business';
  profileFetchError?: string;
  pageId?: string;
  encryptedPageAccessToken?: string;
  linkedPageName?: string;
  igUserId?: string;
  igUsername?: string;
  igDisplayName?: string;
  igAvatarUrl?: string;
  metaTasks?: string[];
  metaPermissions?: string[];
  metaDiagnostic?: MetaDiscoveryDiagnostic;
  status: AccountStatus;
  mode: 'demo' | 'oauth';
  encryptedAccessToken: string;
  encryptedRefreshToken: string;
  tokenExpiresAt: string;
  rateLimitRemaining: number;
  lastCheckedAt: string;
  createdAt: string;
}

export interface StoredMedia {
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
  encryptedFilePath?: string;
  storageObjectPath?: string;
  storageMode?: 'gcs' | 'firestore_chunks' | 'none';
  chunkCount?: number;
  hasOriginalFile?: boolean;
  originalDeletedAt?: string;
  thumbPath: string;
  thumbDataUrl?: string;
  width?: number;
  height?: number;
  aspectRatioLabel?: string;
  isVertical916?: boolean;
  durationSec?: number;
  orderIndex: number;
  createdAt: string;
}

export interface StoredPost {
  id: string;
  userId: string;
  mediaId: string;
  status: PostStatus;
  scheduledAt: string;
  baseCaption: string;
  networkCaptions: Record<string, string>;
  accountIds: string[];
  aiGenerated: boolean;
  hashtags: string[];
  retryCount: number;
  maxRetries: number;
  nextRetryAt?: string;
  deadLetter?: boolean;
  blockedByPermission?: boolean;
  lastError?: string;
  simulateError?: boolean;
  publishedAt?: string;
  results: PostResult[];
  tiktokConfig?: TikTokDirectPostConfig;
  createdAt: string;
  updatedAt: string;
}

export interface StoredHashtag extends SavedHashtagGroup {
  userId: string;
}

export interface StoredPayment extends PublicPayment {}

export interface AuditLogEntry {
  id: string;
  userId?: string;
  action: string;
  detail: string;
  createdAt: string;
}

export interface StoredMcpKey {
  id: string;
  userId: string;
  label: string;
  assistantName: string;
  keyPrefix: string;
  keyHash: string;
  scopes: McpScope[];
  requireConfirmPublish: boolean;
  requireConfirmBatchDelete: boolean;
  allowAdsActions?: boolean;
  lastUsedAt?: string;
  createdAt: string;
  revokedAt?: string;
  expiresAt?: string;
}

export interface StoredAdsSubscription {
  userId: string;
  status: AdsSubscriptionStatus;
  expiresAt?: string;
  asaasPaymentId?: string;
  emailAlertsEnabled: boolean;
  selectedAccountIds: string[];
  updatedAt: string;
}

export interface StoredAdsAccount extends AdsAccount {
  encryptedAccessToken?: string;
  encryptedRefreshToken?: string;
}

export interface FirestoreAlertThresholds {
  dailyReads: number;
  dailyWrites: number;
}

export interface StoredSchedulerState {
  lastRunAt?: string;
  nextRunAt?: string;
  lastTrigger?: string;
  lastProcessedCount: number;
  lastError?: string;
  lastErrorAt?: string;
  recentRuns: SchedulerRunLog[];
}

export interface Database {
  users: StoredUser[];
  plans: Plan[];
  accounts: StoredAccount[];
  media: StoredMedia[];
  posts: StoredPost[];
  hashtags: StoredHashtag[];
  payments: StoredPayment[];
  mcpKeys: StoredMcpKey[];
  mcpLogs: McpAuditLogEntry[];
  processedWebhookIds: string[];
  auditLogs: AuditLogEntry[];
  adminSetupClaimed: boolean;
  adminPasscodeHash?: string;
  lastKnownAppUrl?: string;
  schedulerState?: StoredSchedulerState;
  firestoreAlertThresholds?: FirestoreAlertThresholds;
  adsAddonConfig?: AdsAddonConfig;
  adsSubscriptions?: StoredAdsSubscription[];
  adsAccounts?: StoredAdsAccount[];
  adsCampaigns?: AdsCampaign[];
  adsDailySeries?: Record<string, AdsDailyPoint[]>;
  adsAuditLogs?: AdsAuditEntry[];
  archivedErrors?: Array<{
    id: string;
    postId: string;
    userId: string;
    userEmail: string;
    lastError: string;
    retryCount: number;
    scheduledAt: string;
    archivedAt: string;
    reason: string;
  }>;
  systemAlerts?: SystemAlertItem[];
  lastDailyAlertDateKey?: string;
  lastDailyAlertRunAt?: string;
  tiktokSettings?: {
    environment: TikTokEnvironment;
    directPostEnabled: boolean;
    auditApproved: boolean;
    defaultPublishMode: TikTokPublishMode;
  };
}

const DEFAULT_PLANS: Plan[] = [
  {
    id: 'free',
    name: 'Demo gratuita',
    subtitle: 'Para testar o fluxo sem cartão',
    priceMonthlyCents: 0,
    maxAccounts: 1,
    maxPostsPerMonth: 10,
    maxStorageMb: 250,
    maxFileSizeMb: 100,
    features: [
      '1 conta de rede social vinculada',
      'Até 10 posts agendados por mês',
      '250 MB de espaço temporário criptografado (até 100 MB por arquivo)',
      'Exclusão automática do original após publicar',
    ],
    isDemo: true,
  },
  {
    id: 'pro',
    name: 'Profissional',
    subtitle: 'Para autônomos e criadores',
    priceMonthlyCents: 4990,
    maxAccounts: 6,
    maxPostsPerMonth: 120,
    maxStorageMb: 5000,
    maxFileSizeMb: 150,
    features: [
      'Até 6 contas vinculadas (todas as redes)',
      'Até 120 posts agendados por mês',
      '5 GB de espaço temporário criptografado (até 150 MB por arquivo)',
      'Importação do Google Drive opcional',
      'Legenda personalizada por rede e hashtags salvas',
    ],
    isDemo: false,
  },
  {
    id: 'agency',
    name: 'Pequena empresa',
    subtitle: 'Para lojas, clínicas e times',
    priceMonthlyCents: 11990,
    maxAccounts: 18,
    maxPostsPerMonth: 400,
    maxStorageMb: 20000,
    maxFileSizeMb: 200,
    features: [
      'Até 18 contas vinculadas',
      'Até 400 posts agendados por mês',
      '20 GB de espaço temporário criptografado (até 200 MB por arquivo)',
      'Reenvio automático com espera inteligente',
      'Histórico com miniatura, link e métricas básicas',
    ],
    isDemo: false,
  },
];

function ensureDirs(): void {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  fs.mkdirSync(THUMBS_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_TMP_DIR, { recursive: true });
}

export const DEFAULT_ADS_ADDON_CONFIG: AdsAddonConfig = {
  enabled: true,
  billingActive: false, // Must be confirmed by Elizandro in Admin before charging live!
  name: 'Pacote Anúncios',
  subtitle: 'Google Ads, Meta Ads e YouTube Ads em um só lugar',
  priceMonthlyCents: 2990,
  includedAdAccounts: 3,
  extraAdAccountCents: 990,
  includedNetworks: ['google_ads', 'meta_ads', 'youtube_ads'],
  trialDays: 0,
};

export const DEFAULT_FIRESTORE_ALERT_THRESHOLDS: FirestoreAlertThresholds = {
  dailyReads: 2000,
  dailyWrites: 1000,
};

function createEmptyDb(): Database {
  return {
    users: [],
    plans: DEFAULT_PLANS,
    accounts: [],
    media: [],
    posts: [],
    hashtags: [],
    payments: [],
    mcpKeys: [],
    mcpLogs: [],
    processedWebhookIds: [],
    auditLogs: [],
    adminSetupClaimed: false,
    schedulerState: {
      lastProcessedCount: 0,
      recentRuns: [],
    },
    firestoreAlertThresholds: { ...DEFAULT_FIRESTORE_ALERT_THRESHOLDS },
    adsAddonConfig: { ...DEFAULT_ADS_ADDON_CONFIG },
    adsSubscriptions: [],
    adsAccounts: [],
    adsCampaigns: [],
    adsDailySeries: {},
    adsAuditLogs: [],
    systemAlerts: [],
  };
}

let cachedDb: Database | null = null;

export function getDb(): Database {
  if (cachedDb) return cachedDb;
  ensureDirs();
  if (fs.existsSync(DB_PATH)) {
    try {
      const raw = fs.readFileSync(DB_PATH, 'utf8');
      cachedDb = JSON.parse(raw) as Database;
      if (!Array.isArray(cachedDb.plans) || cachedDb.plans.length === 0) {
        cachedDb.plans = DEFAULT_PLANS;
      }
      if (!Array.isArray(cachedDb.mcpKeys)) cachedDb.mcpKeys = [];
      if (!Array.isArray(cachedDb.mcpLogs)) cachedDb.mcpLogs = [];
      if (!Array.isArray(cachedDb.auditLogs)) cachedDb.auditLogs = [];
      if (!Array.isArray(cachedDb.processedWebhookIds)) cachedDb.processedWebhookIds = [];
      if (!cachedDb.schedulerState) {
        cachedDb.schedulerState = { lastProcessedCount: 0, recentRuns: [] };
      } else if (!Array.isArray(cachedDb.schedulerState.recentRuns)) {
        cachedDb.schedulerState.recentRuns = [];
      }
      if (!cachedDb.firestoreAlertThresholds) {
        cachedDb.firestoreAlertThresholds = { ...DEFAULT_FIRESTORE_ALERT_THRESHOLDS };
      }
      if (!cachedDb.adsAddonConfig) {
        cachedDb.adsAddonConfig = { ...DEFAULT_ADS_ADDON_CONFIG };
      }
      if (!Array.isArray(cachedDb.adsSubscriptions)) cachedDb.adsSubscriptions = [];
      if (!Array.isArray(cachedDb.adsAccounts)) cachedDb.adsAccounts = [];
      if (!Array.isArray(cachedDb.adsCampaigns)) cachedDb.adsCampaigns = [];
      if (!cachedDb.adsDailySeries || typeof cachedDb.adsDailySeries !== 'object') {
        cachedDb.adsDailySeries = {};
      }
      if (!Array.isArray(cachedDb.adsAuditLogs)) cachedDb.adsAuditLogs = [];
      if (!Array.isArray(cachedDb.systemAlerts)) cachedDb.systemAlerts = [];
      restoreMcpKeysFromRegistry(cachedDb);
      restoreTikTokPostConfigs(cachedDb);
      let upgradedAdmin = false;
      for (const u of cachedDb.users) {
        if (applyLifetimeAdminPrivileges(u)) upgradedAdmin = true;
      }
      if (upgradedAdmin) saveDb();
      return cachedDb;
    } catch {
      cachedDb = createEmptyDb();
      restoreMcpKeysFromRegistry(cachedDb);
      restoreTikTokPostConfigs(cachedDb);
      saveDb();
      return cachedDb;
    }
  }
  cachedDb = createEmptyDb();
  restoreMcpKeysFromRegistry(cachedDb);
  restoreTikTokPostConfigs(cachedDb);
  saveDb();
  return cachedDb;
}

function restoreTikTokPostConfigs(db: Database): void {
  try {
    if (!fs.existsSync(TIKTOK_POST_CONFIGS_PATH)) return;
    const raw = fs.readFileSync(TIKTOK_POST_CONFIGS_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, TikTokDirectPostConfig>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const post of db.posts) {
      if (!post.tiktokConfig && parsed[post.id]) {
        post.tiktokConfig = parsed[post.id];
      }
    }
  } catch {
    // non-fatal
  }
}

function syncTikTokPostConfigs(posts: StoredPost[]): void {
  try {
    const map: Record<string, TikTokDirectPostConfig> = {};
    for (const post of posts) {
      if (post.tiktokConfig) map[post.id] = post.tiktokConfig;
    }
    const tmp = `${TIKTOK_POST_CONFIGS_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
    fs.renameSync(tmp, TIKTOK_POST_CONFIGS_PATH);
  } catch {
    // non-fatal
  }
}

export function getTikTokPostConfigFromMirror(postId: string): TikTokDirectPostConfig | undefined {
  try {
    if (!fs.existsSync(TIKTOK_POST_CONFIGS_PATH)) return undefined;
    const raw = fs.readFileSync(TIKTOK_POST_CONFIGS_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, TikTokDirectPostConfig>;
    return parsed?.[postId];
  } catch {
    return undefined;
  }
}

export function getEffectiveTikTokConfig(overrideRedirectUri?: string): TikTokConfig {
  const db = getDb();
  const saved = db.tiktokSettings;
  const envDefault: TikTokEnvironment =
    process.env.TIKTOK_ENV?.trim().toLowerCase() === 'production' ? 'production' : 'sandbox';
  const directPostEnvDefault = process.env.TIKTOK_DIRECT_POST_ENABLED?.trim().toLowerCase() !== 'false';
  const auditApprovedEnvDefault = process.env.TIKTOK_AUDIT_APPROVED?.trim().toLowerCase() === 'true';

  const environment: TikTokEnvironment = saved?.environment || envDefault;
  const directPostEnabled: boolean =
    typeof saved?.directPostEnabled === 'boolean' ? saved.directPostEnabled : directPostEnvDefault;
  const auditApproved: boolean =
    typeof saved?.auditApproved === 'boolean' ? saved.auditApproved : auditApprovedEnvDefault;
  const rawDefaultMode = saved?.defaultPublishMode || (directPostEnabled ? 'direct_post' : 'upload_draft');
  const defaultPublishMode: TikTokPublishMode =
    !directPostEnabled && rawDefaultMode === 'direct_post' ? 'upload_draft' : rawDefaultMode;

  const requestedScopes = directPostEnabled
    ? ['user.info.basic', 'video.upload', 'video.publish']
    : ['user.info.basic', 'video.upload'];

  const configured = Boolean(
    process.env.TIKTOK_CLIENT_KEY?.trim() && process.env.TIKTOK_CLIENT_SECRET?.trim(),
  );
  const redirectUri =
    overrideRedirectUri ||
    process.env.TIKTOK_REDIRECT_URI?.trim() ||
    `${resolveRuntimeBaseUrl()}/api/auth/tiktok/callback`;

  return {
    environment,
    directPostEnabled,
    auditApproved,
    defaultPublishMode,
    requestedScopes,
    configured,
    redirectUri,
  };
}

export function updateTikTokSettings(patch: {
  environment?: TikTokEnvironment;
  directPostEnabled?: boolean;
  auditApproved?: boolean;
  defaultPublishMode?: TikTokPublishMode;
}): TikTokConfig {
  const db = getDb();
  const current = getEffectiveTikTokConfig();
  const environment: TikTokEnvironment =
    patch.environment === 'production' || patch.environment === 'sandbox'
      ? patch.environment
      : current.environment;
  const directPostEnabled =
    typeof patch.directPostEnabled === 'boolean'
      ? patch.directPostEnabled
      : current.directPostEnabled;
  const auditApproved =
    typeof patch.auditApproved === 'boolean' ? patch.auditApproved : current.auditApproved;
  const rawMode =
    patch.defaultPublishMode === 'direct_post' || patch.defaultPublishMode === 'upload_draft'
      ? patch.defaultPublishMode
      : current.defaultPublishMode;
  const defaultPublishMode: TikTokPublishMode =
    !directPostEnabled && rawMode === 'direct_post' ? 'upload_draft' : rawMode;

  db.tiktokSettings = {
    environment,
    directPostEnabled,
    auditApproved,
    defaultPublishMode,
  };
  saveDb();
  return getEffectiveTikTokConfig();
}

function restoreMcpKeysFromRegistry(db: Database): void {
  try {
    if (!fs.existsSync(MCP_KEYS_REGISTRY_PATH)) return;
    const raw = fs.readFileSync(MCP_KEYS_REGISTRY_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const byId = new Map<string, StoredMcpKey>(db.mcpKeys.map((k) => [k.id, k]));
    let restored = 0;
    for (const item of parsed as StoredMcpKey[]) {
      if (!item || !item.id || !item.userId || !item.keyHash) continue;
      if (!byId.has(item.id)) {
        db.mcpKeys.push(item);
        byId.set(item.id, item);
        restored += 1;
      }
    }
    if (restored > 0) {
      saveDb();
    }
  } catch {
    // Non-fatal: keep in-memory keys as-is
  }
}

function syncMcpKeysToRegistry(mcpKeys: StoredMcpKey[]): void {
  try {
    const tmp = `${MCP_KEYS_REGISTRY_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(mcpKeys, null, 2), 'utf8');
    fs.renameSync(tmp, MCP_KEYS_REGISTRY_PATH);
  } catch {
    // Non-fatal mirror write
  }
}

export function rememberAppBaseUrl(candidateUrl?: string): void {
  if (!candidateUrl) return;
  const clean = candidateUrl.trim().replace(/\/+$/, '');
  if (!clean || clean === 'MY_APP_URL') return;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:') return;
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return;
    const db = getDb();
    if (db.lastKnownAppUrl !== clean) {
      db.lastKnownAppUrl = clean;
      saveDb();
    }
  } catch {
    // ignore invalid URL
  }
}

export function resolveRuntimeBaseUrl(explicitBaseUrl?: string): string {
  if (explicitBaseUrl && explicitBaseUrl.trim() && explicitBaseUrl.trim() !== 'MY_APP_URL') {
    return explicitBaseUrl.trim().replace(/\/+$/, '');
  }
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && envUrl !== 'MY_APP_URL') {
    return envUrl.replace(/\/+$/, '');
  }
  const db = getDb();
  if (db.lastKnownAppUrl && db.lastKnownAppUrl !== 'MY_APP_URL') {
    return db.lastKnownAppUrl.replace(/\/+$/, '');
  }
  return 'https://post.avatix.com.br';
}

export function saveDb(): void {
  if (!cachedDb) return;
  ensureDirs();
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(cachedDb, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_PATH);
  syncMcpKeysToRegistry(cachedDb.mcpKeys || []);
  syncTikTokPostConfigs(cachedDb.posts || []);
}

export function resetDbCacheForTest(): void {
  cachedDb = null;
}

export function addSystemAlert(entry: Omit<SystemAlertItem, 'id' | 'createdAt'>): SystemAlertItem {
  const db = getDb();
  if (!Array.isArray(db.systemAlerts)) db.systemAlerts = [];
  const full: SystemAlertItem = {
    ...entry,
    id: newId('alert'),
    createdAt: new Date().toISOString(),
  };
  db.systemAlerts.unshift(full);
  if (db.systemAlerts.length > 120) {
    db.systemAlerts = db.systemAlerts.slice(0, 120);
  }
  return full;
}

export function safeResolveInside(baseDir: string, ...segments: string[]): string {
  const normalizedBase = path.resolve(baseDir);
  const target = path.resolve(normalizedBase, ...segments);
  if (target !== normalizedBase && !target.startsWith(normalizedBase + path.sep)) {
    throw new Error('Caminho de arquivo fora do diretório permitido');
  }
  return target;
}

export function getUserMediaDir(userId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(userId)) {
    throw new Error('Identificador de cliente inválido');
  }
  const dir = safeResolveInside(MEDIA_DIR, userId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getUserThumbsDir(userId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(userId)) {
    throw new Error('Identificador de cliente inválido');
  }
  const dir = safeResolveInside(THUMBS_DIR, userId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getUserUploadTmpDir(userId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(userId)) {
    throw new Error('Identificador de cliente inválido');
  }
  const dir = safeResolveInside(UPLOADS_TMP_DIR, userId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolvePlanMaxFileSizeMb(plan: Plan, isAdmin = false): number {
  const explicit = typeof plan.maxFileSizeMb === 'number' && plan.maxFileSizeMb > 0 ? plan.maxFileSizeMb : 0;
  let baseMb = explicit;
  if (!baseMb) {
    if (isAdmin) baseMb = 250;
    else if (plan.id === 'agency') baseMb = 200;
    else if (plan.id === 'pro') baseMb = 150;
    else baseMb = 100;
  }
  const storageCapMb = Math.max(10, Math.floor(plan.maxStorageMb || 100));
  return Math.min(baseMb, storageCapMb);
}

export function computeUploadLimits(
  user: StoredUser,
  plan: Plan,
  storage: StorageSummary,
  allowedImageMimes: string[],
  allowedVideoMimes: string[],
): UploadLimits {
  const maxFileSizeMb = resolvePlanMaxFileSizeMb(plan, isLifetimeAdminUser(user));
  const maxFileSizeBytes = maxFileSizeMb * 1024 * 1024;
  return {
    maxFileSizeMb,
    maxFileSizeBytes,
    maxVideoDurationSec: MAX_VIDEO_DURATION_SEC,
    chunkSizeBytes: UPLOAD_CHUNK_SIZE_BYTES,
    maxFilesPerBatch: DEFAULT_MAX_FILES_PER_BATCH,
    allowedImageMimes,
    allowedVideoMimes,
    allowedExtensions: ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.mov', '.webm'],
    storageLimitBytes: storage.limitBytes,
    storageUsedBytes: storage.usedBytes,
    storageRemainingBytes: Math.max(0, storage.limitBytes - storage.usedBytes),
    storageLocationLabel:
      'Armazenamento temporário criptografado (AES-256-GCM) no servidor em partes de 4 MB, removido automaticamente após publicar em todas as redes selecionadas.',
  };
}

export function toMonthKeyInSaoPaulo(isoOrDate: string | Date): string {
  const dt = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(dt.getTime())) return '0000-00';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(dt);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  return `${y}-${m}`;
}

export function formatMonthLabelSaoPaulo(date = new Date()): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: APP_TIMEZONE,
    month: 'long',
    year: 'numeric',
  }).format(date);
}

export function toPublicUser(user: StoredUser): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    planId: user.planId,
    subscriptionStatus: user.subscriptionStatus,
    cancelAtPeriodEnd: user.cancelAtPeriodEnd,
    accessUntil: user.accessUntil,
    createdAt: user.createdAt,
    lgpdConsentAt: user.lgpdConsentAt,
  };
}

export function toPublicAccount(account: StoredAccount): PublicLinkedAccount {
  return {
    id: account.id,
    provider: account.provider,
    handle: account.handle,
    displayName: account.displayName,
    externalId: account.externalId,
    avatarUrl: account.avatarUrl,
    accountType: account.accountType,
    profileFetchError: account.profileFetchError,
    pageId: account.pageId,
    linkedPageName: account.linkedPageName,
    igUserId: account.igUserId,
    igUsername: account.igUsername,
    igDisplayName: account.igDisplayName,
    igAvatarUrl: account.igAvatarUrl,
    metaTasks: account.metaTasks,
    metaPermissions: account.metaPermissions,
    metaDiagnostic: account.metaDiagnostic,
    status: account.status,
    mode: account.mode,
    tokenExpiresAt: account.tokenExpiresAt,
    rateLimitRemaining: account.rateLimitRemaining,
    lastCheckedAt: account.lastCheckedAt,
    createdAt: account.createdAt,
  };
}

export function toPublicMcpKey(key: StoredMcpKey): PublicMcpKey {
  return {
    id: key.id,
    label: key.label,
    assistantName: key.assistantName,
    keyPrefix: key.keyPrefix,
    scopes: key.scopes,
    requireConfirmPublish: key.requireConfirmPublish,
    requireConfirmBatchDelete: key.requireConfirmBatchDelete,
    allowAdsActions: Boolean(key.allowAdsActions),
    lastUsedAt: key.lastUsedAt,
    createdAt: key.createdAt,
    revokedAt: key.revokedAt,
    expiresAt: key.expiresAt,
    validityLabel: key.expiresAt ? `Expira em ${key.expiresAt}` : 'Sem expiração (só revoga manualmente)',
  };
}

export function toPublicMedia(media: StoredMedia): PublicMediaItem {
  const hasLocalOriginal = Boolean(
    media.encryptedFilePath && fs.existsSync(safeResolveInside(MEDIA_DIR, media.encryptedFilePath)),
  );
  const hasCloudOriginal = Boolean(
    !media.originalDeletedAt &&
      (media.hasOriginalFile || media.storageMode === 'gcs' || media.storageMode === 'firestore_chunks'),
  );
  const hasOriginalFile = hasLocalOriginal || hasCloudOriginal;
  return {
    id: media.id,
    filename: media.filename,
    mimeType: media.mimeType,
    mediaType: media.mediaType,
    originalSizeBytes: media.originalSizeBytes,
    thumbSizeBytes: media.thumbSizeBytes,
    source: media.source,
    driveFileId: media.driveFileId,
    deleteFromDriveOnPublish: media.deleteFromDriveOnPublish,
    hasOriginalFile,
    originalDeletedAt: media.originalDeletedAt,
    thumbUrl: `/api/media/${media.id}/thumb`,
    width: media.width,
    height: media.height,
    aspectRatioLabel: media.aspectRatioLabel,
    isVertical916: media.isVertical916,
    durationSec: media.durationSec,
    orderIndex: media.orderIndex,
    createdAt: media.createdAt,
  };
}

export function toPublicPost(post: StoredPost, mediaMap: Map<string, StoredMedia>): PublicPost {
  const media = mediaMap.get(post.mediaId);
  return {
    id: post.id,
    mediaId: post.mediaId,
    media: media ? toPublicMedia(media) : undefined,
    status: post.status,
    scheduledAt: post.scheduledAt,
    baseCaption: post.baseCaption,
    networkCaptions: post.networkCaptions,
    accountIds: post.accountIds,
    aiGenerated: post.aiGenerated,
    hashtags: post.hashtags,
    retryCount: post.retryCount,
    maxRetries: post.maxRetries,
    nextRetryAt: post.nextRetryAt,
    deadLetter: post.deadLetter,
    blockedByPermission: post.blockedByPermission,
    lastError: post.lastError,
    simulateError: post.simulateError,
    publishedAt: post.publishedAt,
    results: post.results,
    ...(post.tiktokConfig ? { tiktokConfig: post.tiktokConfig } : {}),
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
  };
}

export function computeStorageSummary(userId: string, plan: Plan): StorageSummary {
  const db = getDb();
  const userMedia = db.media.filter((m) => m.userId === userId);
  let pendingOriginalsBytes = 0;
  let thumbnailsBytes = 0;
  let pendingFilesCount = 0;
  let cleanedFilesCount = 0;
  let savedBytesByCleanup = 0;

  for (const item of userMedia) {
    thumbnailsBytes += item.thumbSizeBytes;
    const hasLocalOriginal = Boolean(
      item.encryptedFilePath && fs.existsSync(safeResolveInside(MEDIA_DIR, item.encryptedFilePath)),
    );
    const hasCloudOriginal = Boolean(
      !item.originalDeletedAt &&
        (item.hasOriginalFile || item.storageMode === 'gcs' || item.storageMode === 'firestore_chunks'),
    );
    if (hasLocalOriginal || hasCloudOriginal) {
      pendingOriginalsBytes += item.originalSizeBytes;
      pendingFilesCount += 1;
    } else if (item.originalDeletedAt) {
      cleanedFilesCount += 1;
      savedBytesByCleanup += item.originalSizeBytes;
    }
  }

  return {
    usedBytes: pendingOriginalsBytes + thumbnailsBytes,
    pendingOriginalsBytes,
    thumbnailsBytes,
    limitBytes: plan.maxStorageMb * 1024 * 1024,
    pendingFilesCount,
    cleanedFilesCount,
    savedBytesByCleanup,
  };
}

export function isLifetimeAdminUser(user: Pick<StoredUser, 'email' | 'role'>): boolean {
  return (user.email || '').trim().toLowerCase() === ADMIN_EMAIL || user.role === 'admin';
}

export function applyLifetimeAdminPrivileges(user: StoredUser): boolean {
  if ((user.email || '').trim().toLowerCase() !== ADMIN_EMAIL) return false;
  let changed = false;
  if (user.role !== 'admin') {
    user.role = 'admin';
    changed = true;
  }
  if (user.planId !== 'agency') {
    user.planId = 'agency';
    changed = true;
  }
  if (user.subscriptionStatus !== 'active') {
    user.subscriptionStatus = 'active';
    changed = true;
  }
  if (user.cancelAtPeriodEnd) {
    user.cancelAtPeriodEnd = false;
    changed = true;
  }
  if (user.accessUntil !== LIFETIME_ADMIN_ACCESS_UNTIL) {
    user.accessUntil = LIFETIME_ADMIN_ACCESS_UNTIL;
    changed = true;
  }
  return changed;
}

export function getUserPlan(user: StoredUser): Plan {
  const db = getDb();
  if (isLifetimeAdminUser(user)) {
    return {
      id: 'agency',
      name: 'Admin Vitalício',
      subtitle: 'Acesso completo e vitalício Avatix Post',
      priceMonthlyCents: 0,
      maxAccounts: 999,
      maxPostsPerMonth: 99999,
      maxStorageMb: 100000,
      maxFileSizeMb: 250,
      features: [
        'Contas sociais liberadas sem limite prático',
        'Agendamento ilimitado de posts por mês',
        '100 GB de espaço temporário criptografado (até 250 MB por arquivo)',
        'Painel Admin Avatix, MCP e todas as integrações liberadas vitaliciamente',
      ],
      isDemo: false,
    };
  }
  if (
    user.cancelAtPeriodEnd &&
    user.accessUntil &&
    new Date(user.accessUntil).getTime() <= Date.now()
  ) {
    user.planId = 'free';
    user.subscriptionStatus = 'canceled';
    user.cancelAtPeriodEnd = false;
  }
  return db.plans.find((p) => p.id === user.planId) ?? db.plans[0];
}

export function addAuditLog(action: string, detail: string, userId?: string): void {
  const db = getDb();
  db.auditLogs.unshift({
    id: newId('log'),
    userId,
    action,
    detail,
    createdAt: new Date().toISOString(),
  });
  if (db.auditLogs.length > 200) {
    db.auditLogs = db.auditLogs.slice(0, 200);
  }
}

export function addMcpAuditLog(entry: Omit<McpAuditLogEntry, 'id' | 'createdAt'>): McpAuditLogEntry {
  const db = getDb();
  const full: McpAuditLogEntry = {
    ...entry,
    id: newId('mcplog'),
    createdAt: new Date().toISOString(),
  };
  db.mcpLogs.unshift(full);
  if (db.mcpLogs.length > 400) {
    db.mcpLogs = db.mcpLogs.slice(0, 400);
  }
  return full;
}

export function computeUsageBreakdown(userId: string): UsageBreakdown {
  const db = getDb();
  const currentMonthKey = toMonthKeyInSaoPaulo(new Date());
  let currentMonthCount = 0;
  let nextMonthsCount = 0;
  let totalScheduledCount = 0;
  let publishedCount = 0;

  for (const p of db.posts) {
    if (p.userId !== userId) continue;
    if (p.status === 'published') publishedCount += 1;
    if (
      p.status === 'scheduled' ||
      p.status === 'paused' ||
      p.status === 'draft' ||
      p.status === 'failed' ||
      p.status === 'partial'
    ) {
      totalScheduledCount += 1;
    }
    const postKey = toMonthKeyInSaoPaulo(p.scheduledAt || p.createdAt);
    if (postKey === currentMonthKey) {
      currentMonthCount += 1;
    } else if (postKey > currentMonthKey) {
      nextMonthsCount += 1;
    }
  }

  return {
    timezone: APP_TIMEZONE,
    currentMonthKey,
    currentMonthLabel: formatMonthLabelSaoPaulo(new Date()),
    currentMonthCount,
    nextMonthsCount,
    totalScheduledCount,
    publishedCount,
    ruleText: 'Posts contam no mês da data agendada (fuso America/Sao_Paulo). Agendamentos de meses futuros não descontam do limite deste mês.',
  };
}

export function countPostsInMonth(userId: string, monthKey: string): number {
  const db = getDb();
  return db.posts.filter((p) => {
    if (p.userId !== userId) return false;
    return toMonthKeyInSaoPaulo(p.scheduledAt || p.createdAt) === monthKey;
  }).length;
}

export function countPostsThisMonth(userId: string): number {
  return countPostsInMonth(userId, toMonthKeyInSaoPaulo(new Date()));
}
