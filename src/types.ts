export type SocialProvider =
  | 'instagram'
  | 'facebook'
  | 'threads'
  | 'tiktok'
  | 'youtube'
  | 'linkedin'
  | 'google_drive';

export type AccountStatus = 'active' | 'expiring_soon' | 'expired' | 'revoked';

export type AccountType = 'personal' | 'page' | 'channel' | 'business';

export type PostStatus =
  | 'draft'
  | 'scheduled'
  | 'paused'
  | 'publishing'
  | 'partial'
  | 'published'
  | 'failed';

export interface Plan {
  id: string;
  name: string;
  subtitle: string;
  priceMonthlyCents: number;
  maxAccounts: number;
  maxPostsPerMonth: number;
  maxStorageMb: number;
  maxFileSizeMb?: number;
  features: string[];
  isDemo: boolean;
}

export interface UploadLimits {
  maxFileSizeMb: number;
  maxFileSizeBytes: number;
  maxVideoDurationSec: number;
  chunkSizeBytes: number;
  maxFilesPerBatch: number;
  allowedImageMimes: string[];
  allowedVideoMimes: string[];
  allowedExtensions: string[];
  storageLimitBytes: number;
  storageUsedBytes: number;
  storageRemainingBytes: number;
  storageLocationLabel: string;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  planId: string;
  subscriptionStatus: 'demo' | 'active' | 'past_due' | 'canceled';
  cancelAtPeriodEnd?: boolean;
  accessUntil?: string;
  createdAt: string;
  lgpdConsentAt: string;
}

export type MetaDiscoveryErrorCode =
  | 'NONE_AUTHORIZED'
  | 'MISSING_PAGES_MANAGE_POSTS'
  | 'PAGE_WITHOUT_INSTAGRAM'
  | 'MISSING_IG_PUBLISH_PERMISSION'
  | 'TOKEN_EXPIRED'
  | 'DEV_MODE_OR_APP_REVIEW'
  | 'OK';

export interface MetaGranularScopeDiagnostic {
  scope: string;
  targetIdsMasked: string[];
  targetCount: number;
}

export interface MetaRouteDiagnostic {
  route: string;
  count: number;
  status: 'ok' | 'empty' | 'error' | 'skipped';
  error?: string;
}

export interface MetaTargetDiagnostic {
  targetIdMasked: string;
  scopeOrRoute: string;
  pageName?: string;
  status: 'card_created' | 'already_linked' | 'pending_token' | 'error';
  becameCard: boolean;
  hasPageToken: boolean;
  error?: string;
}

export interface MetaDiscoveryDiagnostic {
  checkedAt: string;
  authFlow: 'facebook_oauth_classic' | 'facebook_login_business_config' | 'instagram_login' | 'unknown';
  usedConfigId?: string;
  tokenType?: string;
  isValid?: boolean;
  longLivedExchanged?: boolean;
  expiresAt?: string;
  permissionsGranted: string[];
  permissionsDeclined: string[];
  granularScopes: MetaGranularScopeDiagnostic[];
  routes: MetaRouteDiagnostic[];
  targetDiagnostics?: MetaTargetDiagnostic[];
  totalUniquePages: number;
  pagesWithInstagram: number;
  diagnosisCode: MetaDiscoveryErrorCode;
  diagnosisSummary: string;
  recommendedAction:
    | 'reconnect_choose_page'
    | 'reconnect_grant_permission'
    | 'refresh_account'
    | 'choose_pages'
    | 'reconnect_oauth'
    | 'none';
}

export interface PublicLinkedAccount {
  id: string;
  provider: SocialProvider;
  handle: string;
  displayName: string;
  externalId?: string;
  avatarUrl?: string;
  accountType?: AccountType;
  profileFetchError?: string;
  pageId?: string;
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
  tokenExpiresAt: string;
  rateLimitRemaining: number;
  lastCheckedAt: string;
  createdAt: string;
}

export interface SavedHashtagGroup {
  id: string;
  name: string;
  tags: string;
}

export interface PublicMediaItem {
  id: string;
  filename: string;
  mimeType: string;
  mediaType: 'image' | 'video';
  originalSizeBytes: number;
  thumbSizeBytes: number;
  source: 'upload' | 'google_drive';
  driveFileId?: string;
  deleteFromDriveOnPublish: boolean;
  hasOriginalFile: boolean;
  originalDeletedAt?: string;
  thumbUrl: string;
  width?: number;
  height?: number;
  aspectRatioLabel?: string;
  isVertical916?: boolean;
  durationSec?: number;
  orderIndex: number;
  createdAt: string;
}

export type PostJobStatus = 'pending' | 'publishing' | 'published' | 'failed';

export interface PostResult {
  accountId: string;
  provider: SocialProvider;
  handle: string;
  displayName?: string;
  avatarUrl?: string;
  accountType?: AccountType;
  status: PostJobStatus;
  mode?: 'demo' | 'oauth';
  publicUrl?: string;
  externalPostId?: string;
  idempotencyKey?: string;
  errorCode?: string;
  error?: string;
  attemptedAt?: string;
  metrics?: {
    views: number;
    likes: number;
    comments: number;
    shares: number;
  };
}

export interface PublicPost {
  id: string;
  mediaId: string;
  media?: PublicMediaItem;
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
  lastError?: string;
  simulateError?: boolean;
  publishedAt?: string;
  results: PostResult[];
  createdAt: string;
  updatedAt: string;
}

export interface StorageSummary {
  usedBytes: number;
  pendingOriginalsBytes: number;
  thumbnailsBytes: number;
  limitBytes: number;
  pendingFilesCount: number;
  cleanedFilesCount: number;
  savedBytesByCleanup: number;
}

export interface UsageBreakdown {
  timezone: string;
  currentMonthKey: string;
  currentMonthLabel: string;
  currentMonthCount: number;
  nextMonthsCount: number;
  totalScheduledCount: number;
  publishedCount: number;
  ruleText: string;
}

export interface PublicPayment {
  id: string;
  userId: string;
  planId: string;
  method: 'PIX' | 'CREDIT_CARD';
  status: 'PENDING' | 'CONFIRMED' | 'OVERDUE' | 'REFUNDED';
  amountCents: number;
  asaasPaymentId: string;
  pixCopyPaste?: string;
  invoiceUrl?: string;
  environment: 'sandbox' | 'production';
  createdAt: string;
  paidAt?: string;
}

export type McpScope = 'read' | 'schedule' | 'publish_now';

export interface PublicMcpKey {
  id: string;
  label: string;
  assistantName: string;
  keyPrefix: string;
  scopes: McpScope[];
  requireConfirmPublish: boolean;
  requireConfirmBatchDelete: boolean;
  lastUsedAt?: string;
  createdAt: string;
  revokedAt?: string;
}

export interface McpAuditLogEntry {
  id: string;
  userId: string;
  keyId: string;
  keyLabel: string;
  assistantName: string;
  toolName: string;
  accountSummary?: string;
  mediaSummary?: string;
  status: 'success' | 'blocked' | 'error';
  detail: string;
  createdAt: string;
}

export interface SchedulerRunLog {
  ranAt: string;
  trigger: 'startup_recovery' | 'interval' | 'cron_endpoint' | 'manual_admin';
  dueCount: number;
  processedCount: number;
  succeededCount: number;
  partialCount: number;
  failedCount: number;
  error?: string;
}

export interface SchedulerStatusSnapshot {
  isRunning: boolean;
  intervalSec: number;
  lastRunAt?: string;
  nextRunAt: string;
  lastTrigger?: string;
  lastProcessedCount: number;
  lastError?: string;
  lastErrorAt?: string;
  dueOverdueCount: number;
  pendingScheduledCount: number;
  recentRuns?: SchedulerRunLog[];
}

export interface MetaAuthorizedPageInfo {
  pageId: string;
  pageName: string;
  username?: string;
  avatarUrl?: string;
  source?: 'me_accounts' | 'owned_page' | 'client_page' | 'granular_target' | 'page_token' | 'manual_lookup';
  tasks?: string[];
  canCreateContent?: boolean;
  hasDedicatedPageToken?: boolean;
  pendingToken?: boolean;
  instagramBusiness?: {
    id: string;
    username?: string;
    name?: string;
    avatarUrl?: string;
  };
}

export interface DashboardSnapshot {
  user: PublicUser;
  plan: Plan;
  plans: Plan[];
  accounts: PublicLinkedAccount[];
  media: PublicMediaItem[];
  posts: PublicPost[];
  hashtags: SavedHashtagGroup[];
  storage: StorageSummary;
  uploadLimits?: UploadLimits;
  usage: UsageBreakdown;
  payments: PublicPayment[];
  oauthStatus: Record<SocialProvider, { configured: boolean; approvalRequired: boolean }>;
  oauthCallbackUrl: string;
  tiktokCallbackUrl: string;
  asaasConfigured: boolean;
  asaasEnv: 'sandbox' | 'production';
  monthlyPostCount: number;
  mcpEndpointUrl: string;
  mcpKeys: PublicMcpKey[];
  mcpLogs: McpAuditLogEntry[];
  scheduler: SchedulerStatusSnapshot;
  missingMetaHandlesFromHistory?: Array<{
    provider: 'facebook' | 'instagram';
    handle: string;
    displayName?: string;
    externalId?: string;
  }>;
  duplicateAccountsCount?: number;
}

export interface AdminSnapshot {
  users: Array<
    PublicUser & {
      accountsCount: number;
      postsCount: number;
      failedPostsCount: number;
      storageUsedBytes: number;
    }
  >;
  plans: Plan[];
  payments: Array<PublicPayment & { userName: string; userEmail: string; planName: string }>;
  queue: Array<{
    id: string;
    userEmail: string;
    status: PostStatus;
    scheduledAt: string;
    retryCount: number;
    lastError?: string;
    accountsCount: number;
    publishedAt?: string;
  }>;
  errors: Array<{
    id: string;
    userEmail: string;
    lastError: string;
    retryCount: number;
    scheduledAt: string;
    updatedAt: string;
  }>;
  auditLogs: Array<{
    id: string;
    userId?: string;
    action: string;
    detail: string;
    createdAt: string;
  }>;
  scheduler: SchedulerStatusSnapshot;
  metaAccountsDiagnostics?: Array<{
    accountId: string;
    userEmail: string;
    provider: 'facebook' | 'instagram';
    displayName: string;
    handle: string;
    pageId?: string;
    linkedPageName?: string;
    igUsername?: string;
    diagnostic: MetaDiscoveryDiagnostic;
  }>;
}

export const PROVIDER_META: Record<
  SocialProvider,
  {
    name: string;
    shortName: string;
    color: string;
    bg: string;
    approvalNote: string;
    rateLimitPerDay: number;
    maxImageMb: number;
    maxVideoMb: number;
    prefersVertical916: boolean;
  }
> = {
  instagram: {
    name: 'Instagram profissional',
    shortName: 'Instagram',
    color: '#C13584',
    bg: '#FDF2F8',
    approvalNote: 'Exige App Review da Meta (instagram_content_publish)',
    rateLimitPerDay: 25,
    maxImageMb: 8,
    maxVideoMb: 100,
    prefersVertical916: true,
  },
  facebook: {
    name: 'Página do Facebook',
    shortName: 'Facebook',
    color: '#1877F2',
    bg: '#EFF6FF',
    approvalNote: 'Exige App Review da Meta (pages_manage_posts)',
    rateLimitPerDay: 50,
    maxImageMb: 10,
    maxVideoMb: 100,
    prefersVertical916: false,
  },
  threads: {
    name: 'Threads',
    shortName: 'Threads',
    color: '#111827',
    bg: '#F3F4F6',
    approvalNote: 'Exige aprovação da API do Threads (Meta)',
    rateLimitPerDay: 250,
    maxImageMb: 8,
    maxVideoMb: 100,
    prefersVertical916: true,
  },
  tiktok: {
    name: 'TikTok',
    shortName: 'TikTok',
    color: '#0F172A',
    bg: '#F1F5F9',
    approvalNote: 'Exige auditoria do TikTok Content Posting API',
    rateLimitPerDay: 15,
    maxImageMb: 20,
    maxVideoMb: 287,
    prefersVertical916: true,
  },
  youtube: {
    name: 'YouTube',
    shortName: 'YouTube',
    color: '#DC2626',
    bg: '#FEF2F2',
    approvalNote: 'Exige verificação OAuth do Google (youtube.upload)',
    rateLimitPerDay: 6,
    maxImageMb: 0,
    maxVideoMb: 500,
    prefersVertical916: true,
  },
  linkedin: {
    name: 'LinkedIn',
    shortName: 'LinkedIn',
    color: '#0A66C2',
    bg: '#EFF6FF',
    approvalNote: 'Exige produto Share on LinkedIn / Community API',
    rateLimitPerDay: 30,
    maxImageMb: 10,
    maxVideoMb: 200,
    prefersVertical916: false,
  },
  google_drive: {
    name: 'Google Drive',
    shortName: 'Drive',
    color: '#15803D',
    bg: '#F0FDF4',
    approvalNote: 'Exige verificação OAuth do Google (drive.readonly)',
    rateLimitPerDay: 1000,
    maxImageMb: 100,
    maxVideoMb: 500,
    prefersVertical916: false,
  },
};
