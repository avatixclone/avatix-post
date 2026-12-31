import type {
  AdsAccount,
  AdsAddonConfig,
  AdsAdminOverview,
  AdsAlert,
  AdsAuditEntry,
  AdsCampaign,
  AdsCampaignMetricWindow,
  AdsDailyPoint,
  AdsNetwork,
  AdsOverviewPayload,
  UserAdsAccessSummary,
} from '../src/types.ts';
import { newId } from './crypto.ts';
import {
  DEFAULT_ADS_ADDON_CONFIG,
  getDb,
  isLifetimeAdminUser,
  saveDb,
  type StoredAdsAccount,
  type StoredAdsSubscription,
  type StoredUser,
} from './store.ts';

const ADS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes short cache
const lastSyncByUser = new Map<string, number>();

export const OFFICIAL_BILLING_URLS: Record<AdsNetwork, (externalAccountId: string) => string> = {
  google_ads: (extId) =>
    `https://ads.google.com/aw/billing/summary?ocid=${encodeURIComponent(extId.replace(/[^0-9]/g, ''))}`,
  meta_ads: (extId) =>
    `https://business.facebook.com/billing_hub/payment_settings?asset_id=${encodeURIComponent(extId.replace(/^act_/, ''))}`,
  youtube_ads: (extId) =>
    `https://ads.google.com/aw/billing/summary?ocid=${encodeURIComponent(extId.replace(/[^0-9]/g, ''))}`,
};

export function getAdsApprovalsStatus() {
  const googleAdsDevToken = Boolean(process.env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim());
  const metaAdsApproved = process.env.META_ADS_APPROVED === '1' || Boolean(process.env.META_ADS_SYSTEM_APPROVED?.trim());
  const youtubeViaGoogleAds = googleAdsDevToken;

  const notes: string[] = [];
  if (!googleAdsDevToken) {
    notes.push('Google Ads API aguarda Developer Token oficial (GOOGLE_ADS_DEVELOPER_TOKEN) para leitura e ações ao vivo.');
  }
  if (!metaAdsApproved) {
    notes.push('Meta Ads aguarda aprovação App Review de ads_read e ads_management para contas reais.');
  }
  if (!youtubeViaGoogleAds) {
    notes.push('YouTube Ads utiliza a mesma aprovação da Google Ads API.');
  }

  return {
    googleAdsDevToken,
    metaAdsApproved,
    youtubeViaGoogleAds,
    notes,
  };
}

export function getAdsAddonConfig(): AdsAddonConfig {
  const db = getDb();
  if (!db.adsAddonConfig) {
    db.adsAddonConfig = { ...DEFAULT_ADS_ADDON_CONFIG };
  }
  return db.adsAddonConfig;
}

export function updateAdsAddonConfig(patch: Partial<AdsAddonConfig>): AdsAddonConfig {
  const db = getDb();
  const current = getAdsAddonConfig();
  if (typeof patch.enabled === 'boolean') current.enabled = patch.enabled;
  if (typeof patch.billingActive === 'boolean') current.billingActive = patch.billingActive;
  if (typeof patch.name === 'string' && patch.name.trim()) current.name = patch.name.trim().slice(0, 60);
  if (typeof patch.subtitle === 'string' && patch.subtitle.trim()) current.subtitle = patch.subtitle.trim().slice(0, 120);
  if (typeof patch.priceMonthlyCents === 'number' && Number.isFinite(patch.priceMonthlyCents) && patch.priceMonthlyCents >= 0) {
    current.priceMonthlyCents = Math.round(patch.priceMonthlyCents);
  }
  if (typeof patch.includedAdAccounts === 'number' && patch.includedAdAccounts >= 1 && patch.includedAdAccounts <= 100) {
    current.includedAdAccounts = Math.round(patch.includedAdAccounts);
  }
  if (typeof patch.extraAdAccountCents === 'number' && patch.extraAdAccountCents >= 0) {
    current.extraAdAccountCents = Math.round(patch.extraAdAccountCents);
  }
  if (typeof patch.trialDays === 'number' && patch.trialDays >= 0 && patch.trialDays <= 90) {
    current.trialDays = Math.round(patch.trialDays);
  }
  if (Array.isArray(patch.includedNetworks) && patch.includedNetworks.length > 0) {
    const allowed: AdsNetwork[] = ['google_ads', 'meta_ads', 'youtube_ads'];
    const filtered = patch.includedNetworks.filter((n): n is AdsNetwork => allowed.includes(n));
    if (filtered.length > 0) current.includedNetworks = filtered;
  }
  current.updatedAt = new Date().toISOString();
  db.adsAddonConfig = current;
  saveDb();
  return current;
}

function getOrCreateUserAdsSub(userId: string): StoredAdsSubscription {
  const db = getDb();
  if (!db.adsSubscriptions) db.adsSubscriptions = [];
  let sub = db.adsSubscriptions.find((s) => s.userId === userId);
  if (!sub) {
    sub = {
      userId,
      status: 'demo',
      emailAlertsEnabled: false,
      selectedAccountIds: [],
      updatedAt: new Date().toISOString(),
    };
    db.adsSubscriptions.push(sub);
    saveDb();
  }
  return sub;
}

export function resolveUserAdsAccess(user: StoredUser): UserAdsAccessSummary {
  const config = getAdsAddonConfig();
  const sub = getOrCreateUserAdsSub(user.id);
  const nowMs = Date.now();

  if (isLifetimeAdminUser(user)) {
    return {
      status: 'admin_granted',
      hasFullAccess: true,
      isDemoPreview: false,
      isAdminGranted: true,
      billingActive: config.billingActive,
      emailAlertsEnabled: sub.emailAlertsEnabled,
      selectedAccountIds: sub.selectedAccountIds,
    };
  }

  let effectiveStatus = sub.status;
  if (
    (effectiveStatus === 'active' || effectiveStatus === 'trial') &&
    sub.expiresAt &&
    Date.parse(sub.expiresAt) <= nowMs
  ) {
    effectiveStatus = 'locked';
    sub.status = 'locked';
    sub.updatedAt = new Date().toISOString();
    saveDb();
  }

  const hasFullAccess =
    effectiveStatus === 'active' ||
    effectiveStatus === 'trial' ||
    effectiveStatus === 'admin_granted';

  return {
    status: effectiveStatus,
    hasFullAccess,
    isDemoPreview: !hasFullAccess,
    isAdminGranted: effectiveStatus === 'admin_granted',
    billingActive: config.billingActive,
    expiresAt: sub.expiresAt,
    emailAlertsEnabled: sub.emailAlertsEnabled,
    selectedAccountIds: sub.selectedAccountIds,
  };
}

export function grantAdsAccessByAdmin(params: {
  targetUserId: string;
  actorEmail: string;
  grant: boolean;
  days?: number;
}): StoredAdsSubscription | null {
  const db = getDb();
  const user = db.users.find((u) => u.id === params.targetUserId);
  if (!user) return null;
  const sub = getOrCreateUserAdsSub(user.id);
  const prev = sub.status;
  if (params.grant) {
    sub.status = 'admin_granted';
    sub.expiresAt = params.days && params.days > 0
      ? new Date(Date.now() + params.days * 86_400_000).toISOString()
      : undefined;
  } else {
    sub.status = 'locked';
  }
  sub.updatedAt = new Date().toISOString();
  addAdsAudit({
    userId: user.id,
    actorEmail: params.actorEmail,
    accountId: 'addon',
    accountName: 'Pacote Anúncios',
    action: 'admin_grant',
    beforeValue: prev,
    afterValue: sub.status,
    detail: params.grant
      ? `Acesso gratuito liberado pelo Admin para ${user.email}.`
      : `Acesso removido pelo Admin (contas e histórico preservados).`,
    source: 'admin',
  });
  saveDb();
  return sub;
}

export function activateAdsAddonAfterPayment(userId: string, asaasPaymentId: string, days = 30): StoredAdsSubscription {
  const sub = getOrCreateUserAdsSub(userId);
  const prev = sub.status;
  const baseMs = sub.expiresAt && Date.parse(sub.expiresAt) > Date.now() ? Date.parse(sub.expiresAt) : Date.now();
  sub.status = 'active';
  sub.asaasPaymentId = asaasPaymentId;
  sub.expiresAt = new Date(baseMs + days * 86_400_000).toISOString();
  sub.updatedAt = new Date().toISOString();
  addAdsAudit({
    userId,
    actorEmail: 'asaas-webhook',
    accountId: 'addon',
    accountName: 'Pacote Anúncios',
    action: 'subscribe_addon',
    beforeValue: prev,
    afterValue: `active (${sub.expiresAt.slice(0, 10)})`,
    detail: `Pacote Anúncios ativado após confirmação Asaas (${asaasPaymentId}).`,
    source: 'admin',
  });
  saveDb();
  return sub;
}

export function addAdsAudit(entry: Omit<AdsAuditEntry, 'id' | 'createdAt'>): AdsAuditEntry {
  const db = getDb();
  if (!db.adsAuditLogs) db.adsAuditLogs = [];
  const full: AdsAuditEntry = {
    ...entry,
    id: newId('adslog'),
    createdAt: new Date().toISOString(),
  };
  db.adsAuditLogs.unshift(full);
  if (db.adsAuditLogs.length > 300) {
    db.adsAuditLogs = db.adsAuditLogs.slice(0, 300);
  }
  return full;
}

function makeWindow(
  spendCents: number,
  impressions: number,
  clicks: number,
  visits: number,
  conversions: number,
): AdsCampaignMetricWindow {
  const ctrPct = impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0;
  const cpcCents = clicks > 0 ? Math.round(spendCents / clicks) : 0;
  const cpaCents = conversions > 0 ? Math.round(spendCents / conversions) : 0;
  return { spendCents, impressions, clicks, ctrPct, cpcCents, visits, conversions, cpaCents };
}

function sumWindows(list: AdsCampaignMetricWindow[]): AdsCampaignMetricWindow {
  const spend = list.reduce((s, w) => s + w.spendCents, 0);
  const imp = list.reduce((s, w) => s + w.impressions, 0);
  const clicks = list.reduce((s, w) => s + w.clicks, 0);
  const visits = list.reduce((s, w) => s + w.visits, 0);
  const conv = list.reduce((s, w) => s + w.conversions, 0);
  return makeWindow(spend, imp, clicks, visits, conv);
}

/**
 * Ensures clearly-labeled DEMO mirror accounts exist so users can preview the exact
 * multi-client experience (AVATIX vs Leandro) before Google Ads/Meta approvals are granted.
 * Zero real tokens or fake live-mode flags are ever created here.
 */
export function ensureDemoAdsMirrorForUser(userId: string): void {
  const db = getDb();
  if (!db.adsAccounts) db.adsAccounts = [];
  if (!db.adsCampaigns) db.adsCampaigns = [];
  if (!db.adsDailySeries) db.adsDailySeries = {};

  const existing = db.adsAccounts.filter((a) => a.userId === userId);
  if (existing.length > 0) return;

  const nowIso = new Date().toISOString();
  const promoExpires = new Date(Date.now() + 9 * 86_400_000).toISOString();

  const avatixMetaId = `adsacc_${userId.slice(0, 6)}_meta_avatix`;
  const avatixGoogleId = `adsacc_${userId.slice(0, 6)}_goog_avatix`;
  const avatixYtId = `adsacc_${userId.slice(0, 6)}_yt_avatix`;
  const leandroMetaId = `adsacc_${userId.slice(0, 6)}_meta_leandro`;

  const demoAccounts: StoredAdsAccount[] = [
    {
      id: avatixMetaId,
      userId,
      clientLabel: 'AVATIX',
      network: 'meta_ads',
      externalAccountId: 'act_demo_1049201823',
      name: 'AVATIX IA — Meta Ads (Demo)',
      currency: 'BRL',
      timezone: 'America/Sao_Paulo',
      status: 'pending_approval',
      mode: 'demo',
      selected: true,
      balanceCents: 4200, // Triggers LOW_BALANCE alert (< R$ 50)
      promoCreditCents: 0,
      lastTopUpAt: new Date(Date.now() - 12 * 86_400_000).toISOString(),
      lastTopUpCents: 30000,
      billingUrl: OFFICIAL_BILLING_URLS.meta_ads('1049201823'),
      lastSyncedAt: nowIso,
    },
    {
      id: avatixGoogleId,
      userId,
      clientLabel: 'AVATIX',
      network: 'google_ads',
      externalAccountId: '812-490-2214',
      name: 'AVATIX IA — Google Ads (Demo)',
      currency: 'BRL',
      timezone: 'America/Sao_Paulo',
      status: 'pending_approval',
      mode: 'demo',
      selected: true,
      balanceCents: 28500,
      promoCreditCents: 15000,
      promoCreditExpiresAt: promoExpires, // Triggers PROMO_EXPIRING alert
      lastTopUpAt: new Date(Date.now() - 18 * 86_400_000).toISOString(),
      lastTopUpCents: 50000,
      billingUrl: OFFICIAL_BILLING_URLS.google_ads('8124902214'),
      lastSyncedAt: nowIso,
    },
    {
      id: avatixYtId,
      userId,
      clientLabel: 'AVATIX',
      network: 'youtube_ads',
      externalAccountId: '812-490-2214-yt',
      name: 'Avatix Labs — YouTube Ads (Demo)',
      currency: 'BRL',
      timezone: 'America/Sao_Paulo',
      status: 'pending_approval',
      mode: 'demo',
      selected: true,
      balanceCents: 28500,
      billingUrl: OFFICIAL_BILLING_URLS.youtube_ads('8124902214'),
      lastSyncedAt: nowIso,
    },
    {
      id: leandroMetaId,
      userId,
      clientLabel: 'Leandro Blaia Advocacia',
      network: 'meta_ads',
      externalAccountId: 'act_demo_7731904412',
      name: 'Leandro Blaia TEA e PCD — Meta (Demo)',
      currency: 'BRL',
      timezone: 'America/Sao_Paulo',
      status: 'pending_approval',
      mode: 'demo',
      selected: true,
      balanceCents: 19400,
      billingUrl: OFFICIAL_BILLING_URLS.meta_ads('7731904412'),
      lastSyncedAt: nowIso,
    },
  ];

  const demoCampaigns: AdsCampaign[] = [
    {
      id: `camp_${userId.slice(0, 6)}_01`,
      userId,
      accountId: avatixMetaId,
      clientLabel: 'AVATIX',
      network: 'meta_ads',
      externalCampaignId: 'meta_demo_c1',
      name: 'Reels — Teste Avatix Clone (Demo)',
      objective: 'OUTCOME_LEADS',
      status: 'ACTIVE',
      dailyBudgetCents: 4500,
      estimatedTaxPct: 0,
      destinationUrl: 'https://clone.avatix.com.br',
      audienceSummary: 'Brasil · 25–54 anos · Empreendedores e Criadores',
      mode: 'demo',
      today: makeWindow(3200, 2850, 84, 71, 6),
      last7d: makeWindow(29800, 24100, 722, 608, 49),
      last30d: makeWindow(118400, 96400, 2910, 2450, 198),
      adSets: [
        {
          id: 'adset_m1',
          name: 'Empreendedores BR — Lookalike 2%',
          status: 'ACTIVE',
          audienceSummary: '25–54 · Interesses Marketing & IA',
          dailyBudgetCents: 4500,
          ads: [
            {
              id: 'ad_m1',
              name: 'Vídeo vertical 9:16 — Demo 30s',
              status: 'ACTIVE',
              destinationUrl: 'https://clone.avatix.com.br',
              callToAction: 'Saiba mais',
              previewText: 'Crie vídeos profissionais com sua própria voz em minutos.',
              spendCents: 118400,
              clicks: 2910,
              conversions: 198,
            },
          ],
        },
      ],
      updatedAt: nowIso,
    },
    {
      id: `camp_${userId.slice(0, 6)}_02`,
      userId,
      accountId: avatixGoogleId,
      clientLabel: 'AVATIX',
      network: 'google_ads',
      externalCampaignId: 'goog_demo_c2',
      name: 'Pesquisa — Agendamento Redes Sociais (Demo)',
      objective: 'LEADS',
      status: 'ACTIVE',
      dailyBudgetCents: 6000,
      estimatedTaxPct: 0,
      destinationUrl: 'https://post.avatix.com.br',
      audienceSummary: 'Brasil · Termos de alta intenção',
      mode: 'demo',
      today: makeWindow(4100, 920, 63, 58, 7),
      last7d: makeWindow(38200, 8450, 540, 495, 58),
      last30d: makeWindow(142500, 31900, 2040, 1890, 232),
      adSets: [
        {
          id: 'adset_g1',
          name: 'Palavras-chave exatas BR',
          status: 'ACTIVE',
          audienceSummary: 'agendar posts instagram, agendamento redes',
          dailyBudgetCents: 6000,
          ads: [
            {
              id: 'ad_g1',
              name: 'RSA — Avatix Post Automático',
              status: 'ACTIVE',
              destinationUrl: 'https://post.avatix.com.br',
              callToAction: 'Começar grátis',
              previewText: 'Agende em Instagram, Facebook, Threads, YouTube e LinkedIn.',
              spendCents: 142500,
              clicks: 2040,
              conversions: 232,
            },
          ],
        },
      ],
      updatedAt: nowIso,
    },
    {
      id: `camp_${userId.slice(0, 6)}_03`,
      userId,
      accountId: avatixYtId,
      clientLabel: 'AVATIX',
      network: 'youtube_ads',
      externalCampaignId: 'yt_demo_c3',
      name: 'Shorts — Demonstração Avatix Post (Demo)',
      objective: 'VIDEO_REACH_AND_ACTION',
      status: 'ACTIVE',
      dailyBudgetCents: 3000,
      estimatedTaxPct: 0,
      destinationUrl: 'https://post.avatix.com.br',
      audienceSummary: 'Brasil · Canais de Marketing e Negócios',
      mode: 'demo',
      today: makeWindow(1850, 4200, 31, 24, 0),
      last7d: makeWindow(18200, 41200, 286, 210, 0), // Triggers SPEND_NO_CONVERSION alert
      last30d: makeWindow(64000, 148000, 1020, 740, 0),
      adSets: [
        {
          id: 'adset_yt1',
          name: 'Shorts — Negócios Locais',
          status: 'ACTIVE',
          audienceSummary: 'Brasil · In-feed + Shorts',
          dailyBudgetCents: 3000,
          ads: [
            {
              id: 'ad_yt1',
              name: 'Short 34s — Como agendar em 6 redes',
              status: 'ACTIVE',
              destinationUrl: 'https://post.avatix.com.br',
              callToAction: 'Saiba mais',
              previewText: 'Um único envio para todas as suas redes.',
              spendCents: 64000,
              clicks: 1020,
              conversions: 0,
            },
          ],
        },
      ],
      updatedAt: nowIso,
    },
    {
      id: `camp_${userId.slice(0, 6)}_04`,
      userId,
      accountId: leandroMetaId,
      clientLabel: 'Leandro Blaia Advocacia',
      network: 'meta_ads',
      externalCampaignId: 'meta_demo_leandro_1',
      name: 'Direitos TEA e PCD — WhatsApp (Demo)',
      objective: 'OUTCOME_ENGAGEMENT',
      status: 'ACTIVE',
      dailyBudgetCents: 3500,
      estimatedTaxPct: 0,
      destinationUrl: 'https://instagram.com/leandroblaia_advocacia',
      audienceSummary: 'Pais e responsáveis · Região de atuação',
      mode: 'demo',
      today: makeWindow(2400, 1980, 49, 44, 4),
      last7d: makeWindow(21900, 16800, 412, 368, 34),
      last30d: makeWindow(89500, 68200, 1640, 1490, 138),
      adSets: [
        {
          id: 'adset_l1',
          name: 'TEA e BPC/LOAS — Conversa',
          status: 'ACTIVE',
          audienceSummary: 'Famílias e cuidadores',
          dailyBudgetCents: 3500,
          ads: [
            {
              id: 'ad_l1',
              name: 'Carrossel Informativo — Direitos',
              status: 'ACTIVE',
              destinationUrl: 'https://instagram.com/leandroblaia_advocacia',
              callToAction: 'Saiba mais',
              previewText: 'Entenda seus direitos com orientação jurídica especializada.',
              spendCents: 89500,
              clicks: 1640,
              conversions: 138,
            },
          ],
        },
      ],
      updatedAt: nowIso,
    },
  ];

  const series: AdsDailyPoint[] = [];
  for (let i = 13; i >= 0; i -= 1) {
    const dt = new Date(Date.now() - i * 86_400_000);
    const label = `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const wave = (i % 4) * 320;
    series.push({
      date: label,
      googleSpendCents: 4400 + wave,
      metaSpendCents: 3600 + (i % 3) * 410,
      youtubeSpendCents: 1900 + (i % 5) * 180,
      totalClicks: 195 + (i % 4) * 28,
      totalConversions: 16 + (i % 3) * 4,
    });
  }

  db.adsAccounts.push(...demoAccounts);
  db.adsCampaigns.push(...demoCampaigns);
  db.adsDailySeries[userId] = series;

  const sub = getOrCreateUserAdsSub(userId);
  if (sub.selectedAccountIds.length === 0) {
    sub.selectedAccountIds = demoAccounts.map((a) => a.id);
  }
  saveDb();
}

function buildAlerts(accounts: AdsAccount[], campaigns: AdsCampaign[]): AdsAlert[] {
  const alerts: AdsAlert[] = [];
  const nowIso = new Date().toISOString();

  for (const acc of accounts) {
    if (typeof acc.balanceCents === 'number' && acc.balanceCents < 5000) {
      alerts.push({
        id: `alt_bal_${acc.id}`,
        severity: acc.balanceCents <= 2000 ? 'critical' : 'warning',
        code: 'LOW_BALANCE',
        accountId: acc.id,
        accountName: acc.name,
        message: `Saldo baixo em ${acc.name}: R$ ${(acc.balanceCents / 100).toFixed(2).replace('.', ',')}. Recarregue diretamente na plataforma oficial.`,
        actionLabel: 'Recarregar na plataforma oficial',
        actionUrl: acc.billingUrl,
        createdAt: nowIso,
      });
    }
    if (acc.promoCreditCents && acc.promoCreditCents > 0 && acc.promoCreditExpiresAt) {
      const daysLeft = Math.ceil((Date.parse(acc.promoCreditExpiresAt) - Date.now()) / 86_400_000);
      if (daysLeft <= 14) {
        alerts.push({
          id: `alt_promo_${acc.id}`,
          severity: daysLeft <= 3 ? 'critical' : 'warning',
          code: 'PROMO_EXPIRING',
          accountId: acc.id,
          accountName: acc.name,
          message: `Crédito promocional de R$ ${(acc.promoCreditCents / 100).toFixed(2).replace('.', ',')} vence em ${Math.max(0, daysLeft)} dia(s).`,
          actionLabel: 'Ver faturamento',
          actionUrl: acc.billingUrl,
          createdAt: nowIso,
        });
      }
    }
  }

  for (const c of campaigns) {
    if (c.status === 'ACTIVE' && c.last7d.impressions === 0) {
      alerts.push({
        id: `alt_nodel_${c.id}`,
        severity: 'warning',
        code: 'ACTIVE_NOT_DELIVERING',
        accountId: c.accountId,
        accountName: c.clientLabel,
        campaignId: c.id,
        campaignName: c.name,
        message: `Campanha "${c.name}" está ativa, mas não teve entrega nos últimos 7 dias.`,
        createdAt: nowIso,
      });
    }
    if (c.status === 'ACTIVE' && c.last7d.spendCents >= 5000 && c.last7d.conversions === 0) {
      alerts.push({
        id: `alt_noconv_${c.id}`,
        severity: 'critical',
        code: 'SPEND_NO_CONVERSION',
        accountId: c.accountId,
        accountName: c.clientLabel,
        campaignId: c.id,
        campaignName: c.name,
        message: `Campanha "${c.name}" gastou R$ ${(c.last7d.spendCents / 100).toFixed(2).replace('.', ',')} em 7d sem nenhuma conversão registrada (verifique pixel/evento).`,
        createdAt: nowIso,
      });
    }
  }

  return alerts;
}

export function stripAdsSecrets(acc: StoredAdsAccount): AdsAccount {
  const { encryptedAccessToken: _a, encryptedRefreshToken: _r, ...safe } = acc;
  return safe;
}

export function buildAdsOverview(
  user: StoredUser,
  options?: { client?: string; forceSync?: boolean },
): AdsOverviewPayload {
  ensureDemoAdsMirrorForUser(user.id);
  const db = getDb();
  const access = resolveUserAdsAccess(user);
  const addonConfig = getAdsAddonConfig();
  const approvals = getAdsApprovalsStatus();

  const allUserAccounts = (db.adsAccounts || []).filter((a) => a.userId === user.id);
  const clients = Array.from(new Set(allUserAccounts.map((a) => a.clientLabel))).sort();
  const activeClient =
    options?.client && (options.client === 'ALL' || clients.includes(options.client))
      ? options.client
      : clients[0] || 'AVATIX';

  const nowMs = Date.now();
  const prevSyncMs = lastSyncByUser.get(user.id) || 0;
  if (options?.forceSync || nowMs - prevSyncMs > ADS_CACHE_TTL_MS) {
    lastSyncByUser.set(user.id, nowMs);
    const iso = new Date(nowMs).toISOString();
    for (const acc of allUserAccounts) {
      acc.lastSyncedAt = iso;
    }
    if (options?.forceSync) saveDb();
  }

  const clientAccounts = allUserAccounts
    .filter((a) => activeClient === 'ALL' || a.clientLabel === activeClient)
    .map(stripAdsSecrets);

  const selectedIds = new Set(clientAccounts.filter((a) => a.selected).map((a) => a.id));
  const clientCampaigns = (db.adsCampaigns || []).filter(
    (c) =>
      c.userId === user.id &&
      (activeClient === 'ALL' || c.clientLabel === activeClient) &&
      selectedIds.has(c.accountId),
  );

  const today = sumWindows(clientCampaigns.map((c) => c.today));
  const last7d = sumWindows(clientCampaigns.map((c) => c.last7d));
  const last30d = sumWindows(clientCampaigns.map((c) => c.last30d));

  const balanceAccounts = clientAccounts.filter((a) => a.selected && typeof a.balanceCents === 'number');
  const balanceCents = balanceAccounts.length > 0
    ? balanceAccounts.reduce((s, a) => s + (a.balanceCents || 0), 0)
    : null;
  const promoAccounts = clientAccounts.filter((a) => a.selected && (a.promoCreditCents || 0) > 0);
  const promoCreditCents = promoAccounts.length > 0
    ? promoAccounts.reduce((s, a) => s + (a.promoCreditCents || 0), 0)
    : null;
  const promoCreditExpiresAt = promoAccounts
    .map((a) => a.promoCreditExpiresAt)
    .filter((v): v is string => Boolean(v))
    .sort()[0];

  const networkLabels: Record<AdsNetwork, string> = {
    google_ads: 'Google Ads',
    meta_ads: 'Meta Ads',
    youtube_ads: 'YouTube Ads',
  };
  const byNetwork = (['google_ads', 'meta_ads', 'youtube_ads'] as AdsNetwork[]).map((net) => {
    const camps = clientCampaigns.filter((c) => c.network === net);
    const spend = camps.reduce((s, c) => s + c.last30d.spendCents, 0);
    const clicks = camps.reduce((s, c) => s + c.last30d.clicks, 0);
    const conv = camps.reduce((s, c) => s + c.last30d.conversions, 0);
    return {
      network: net,
      label: networkLabels[net],
      spend30dCents: spend,
      clicks30d: clicks,
      conversions30d: conv,
      cpa30dCents: conv > 0 ? Math.round(spend / conv) : 0,
    };
  });

  const eligibleForBest = clientCampaigns.filter((c) => c.last30d.conversions > 0 && c.last30d.spendCents > 0);
  eligibleForBest.sort((a, b) => a.last30d.cpaCents - b.last30d.cpaCents);
  const best = eligibleForBest[0];
  const bestAcc = best ? clientAccounts.find((a) => a.id === best.accountId) : undefined;

  const modes = new Set(clientAccounts.map((a) => a.mode));
  const mode: 'demo' | 'live' | 'mixed' =
    modes.size === 0 || (modes.size === 1 && modes.has('demo'))
      ? 'demo'
      : modes.size === 1 && modes.has('oauth')
        ? 'live'
        : 'mixed';

  const mediaMap = new Map(db.media.filter((m) => m.userId === user.id).map((m) => [m.id, m]));
  const publishedPostsForBoost = db.posts
    .filter((p) => p.userId === user.id && (p.status === 'published' || p.status === 'partial'))
    .sort((a, b) => Date.parse(b.publishedAt || b.updatedAt) - Date.parse(a.publishedAt || a.updatedAt))
    .slice(0, 12)
    .map((p) => {
      const m = mediaMap.get(p.mediaId);
      return {
        postId: p.id,
        caption: p.baseCaption.slice(0, 140),
        mediaType: (m?.mediaType || 'image') as 'image' | 'video',
        thumbUrl: m ? `/api/media/${m.id}/thumb` : undefined,
        publishedAt: p.publishedAt,
        networks: p.results.filter((r) => r.status === 'published').map((r) => r.provider),
      };
    });

  return {
    mode,
    access,
    addonConfig,
    approvals,
    clients,
    activeClient,
    lastSyncedAt: new Date(lastSyncByUser.get(user.id) || nowMs).toISOString(),
    cacheTtlSec: Math.round(ADS_CACHE_TTL_MS / 1000),
    accounts: clientAccounts,
    kpis: { today, last7d, last30d, balanceCents, promoCreditCents, promoCreditExpiresAt },
    byNetwork,
    dailySeries: db.adsDailySeries?.[user.id] || [],
    bestCampaign: best
      ? {
          campaignId: best.id,
          name: best.name,
          network: best.network,
          accountName: bestAcc?.name || best.clientLabel,
          cpaCents: best.last30d.cpaCents,
          conversions: best.last30d.conversions,
          spendCents: best.last30d.spendCents,
          reason: `Menor custo por conversão (CPA R$ ${(best.last30d.cpaCents / 100).toFixed(2).replace('.', ',')}) com ${best.last30d.conversions} conversões em 30 dias.`,
        }
      : null,
    campaigns: clientCampaigns,
    alerts: buildAlerts(clientAccounts.filter((a) => a.selected), clientCampaigns),
    auditLogs: (db.adsAuditLogs || []).filter((l) => l.userId === user.id).slice(0, 40),
    publishedPostsForBoost,
  };
}

export function setSelectedAdsAccounts(
  user: StoredUser,
  selectedAccountIds: string[],
  emailAlertsEnabled?: boolean,
): AdsAccount[] {
  const db = getDb();
  const allowed = new Set(selectedAccountIds);
  const userAccounts = (db.adsAccounts || []).filter((a) => a.userId === user.id);
  for (const acc of userAccounts) {
    acc.selected = allowed.has(acc.id);
  }
  const sub = getOrCreateUserAdsSub(user.id);
  sub.selectedAccountIds = userAccounts.filter((a) => a.selected).map((a) => a.id);
  if (typeof emailAlertsEnabled === 'boolean') {
    sub.emailAlertsEnabled = emailAlertsEnabled;
  }
  sub.updatedAt = new Date().toISOString();
  addAdsAudit({
    userId: user.id,
    actorEmail: user.email,
    accountId: 'multi',
    accountName: 'Contas de anúncio',
    action: 'select_accounts',
    afterValue: `${sub.selectedAccountIds.length} selecionada(s)`,
    detail: `Seleção de contas e alertas por e-mail (${sub.emailAlertsEnabled ? 'ativado' : 'desativado'}) atualizados.`,
    source: 'web',
  });
  saveDb();
  return userAccounts.map(stripAdsSecrets);
}

export function changeCampaignStatusWithConfirmation(params: {
  user: StoredUser;
  campaignId: string;
  targetStatus: 'ACTIVE' | 'PAUSED';
  confirmed: boolean;
  source: 'web' | 'mcp';
}): { ok: boolean; status?: number; error?: string; campaign?: AdsCampaign } {
  if (!params.confirmed) {
    return {
      ok: false,
      status: 400,
      error: 'Ação bloqueada: pause/ativação de campanha exige confirmação explícita do dono (confirmed: true).',
    };
  }
  const db = getDb();
  const camp = (db.adsCampaigns || []).find((c) => c.id === params.campaignId && c.userId === params.user.id);
  if (!camp) {
    return { ok: false, status: 404, error: 'Campanha não encontrada.' };
  }
  const acc = (db.adsAccounts || []).find((a) => a.id === camp.accountId && a.userId === params.user.id);
  const prevStatus = camp.status;
  camp.status = params.targetStatus;
  camp.updatedAt = new Date().toISOString();

  addAdsAudit({
    userId: params.user.id,
    actorEmail: params.user.email,
    accountId: camp.accountId,
    accountName: acc?.name || camp.clientLabel,
    campaignId: camp.id,
    campaignName: camp.name,
    action: params.targetStatus === 'PAUSED' ? 'pause_campaign' : 'activate_campaign',
    beforeValue: prevStatus,
    afterValue: params.targetStatus,
    detail: `${params.targetStatus === 'PAUSED' ? 'Pausou' : 'Ativou'} campanha "${camp.name}" após confirmação explícita (${camp.mode === 'demo' ? 'modo demonstração' : 'API oficial'}).`,
    source: params.source,
  });
  saveDb();
  return { ok: true, campaign: camp };
}

export function adjustCampaignBudgetWithConfirmation(params: {
  user: StoredUser;
  campaignId: string;
  dailyBudgetCents: number;
  confirmed: boolean;
  source: 'web' | 'mcp';
}): { ok: boolean; status?: number; error?: string; campaign?: AdsCampaign } {
  if (!params.confirmed) {
    return {
      ok: false,
      status: 400,
      error: 'Ação bloqueada: ajuste de orçamento diário exige confirmação explícita do dono (confirmed: true).',
    };
  }
  const nextCents = Math.round(params.dailyBudgetCents);
  if (!Number.isFinite(nextCents) || nextCents < 500 || nextCents > 100_000_000) {
    return {
      ok: false,
      status: 400,
      error: 'Informe um orçamento diário válido (mínimo R$ 5,00/dia).',
    };
  }
  const db = getDb();
  const camp = (db.adsCampaigns || []).find((c) => c.id === params.campaignId && c.userId === params.user.id);
  if (!camp) {
    return { ok: false, status: 404, error: 'Campanha não encontrada.' };
  }
  const acc = (db.adsAccounts || []).find((a) => a.id === camp.accountId && a.userId === params.user.id);
  const prevCents = camp.dailyBudgetCents;
  camp.dailyBudgetCents = nextCents;
  camp.updatedAt = new Date().toISOString();

  addAdsAudit({
    userId: params.user.id,
    actorEmail: params.user.email,
    accountId: camp.accountId,
    accountName: acc?.name || camp.clientLabel,
    campaignId: camp.id,
    campaignName: camp.name,
    action: 'adjust_budget',
    beforeValue: `R$ ${(prevCents / 100).toFixed(2).replace('.', ',')}/dia`,
    afterValue: `R$ ${(nextCents / 100).toFixed(2).replace('.', ',')}/dia`,
    detail: `Ajustou orçamento diário de "${camp.name}" após confirmação explícita (${camp.mode === 'demo' ? 'modo demonstração' : 'API oficial'}).`,
    source: params.source,
  });
  saveDb();
  return { ok: true, campaign: camp };
}

export function createDraftCampaignFromPost(params: {
  user: StoredUser;
  postId: string;
  accountId: string;
  name: string;
  dailyBudgetCents: number;
  days: number;
  destinationUrl?: string;
  audienceSummary: string;
  callToAction?: string;
  confirmed: boolean;
}): { ok: boolean; status?: number; error?: string; campaign?: AdsCampaign } {
  if (!params.confirmed) {
    return {
      ok: false,
      status: 400,
      error: 'A criação do rascunho de campanha exige revisão e confirmação explícita do usuário.',
    };
  }
  const db = getDb();
  const post = db.posts.find((p) => p.id === params.postId && p.userId === params.user.id);
  if (!post) {
    return { ok: false, status: 404, error: 'Post publicado não encontrado na sua conta.' };
  }
  const acc = (db.adsAccounts || []).find((a) => a.id === params.accountId && a.userId === params.user.id);
  if (!acc) {
    return { ok: false, status: 404, error: 'Conta de anúncios selecionada não encontrada.' };
  }
  const dailyBudgetCents = Math.max(500, Math.round(params.dailyBudgetCents));
  const days = Math.min(90, Math.max(1, Math.round(params.days || 7)));
  const cta = (params.callToAction || (acc.network === 'meta_ads' ? 'Saiba mais' : 'Acessar')).slice(0, 40);
  const media = db.media.find((m) => m.id === post.mediaId && m.userId === params.user.id);
  const nowIso = new Date().toISOString();

  const draft: AdsCampaign = {
    id: newId('camp'),
    userId: params.user.id,
    accountId: acc.id,
    clientLabel: acc.clientLabel,
    network: acc.network,
    externalCampaignId: `draft_${newId('d')}`,
    name: (params.name || `Impulsionamento — ${post.baseCaption.slice(0, 40)}`).slice(0, 120),
    objective: 'OUTCOME_TRAFFIC',
    status: 'DRAFT', // NEVER auto-publishes!
    dailyBudgetCents,
    estimatedTaxPct: 0,
    destinationUrl: (params.destinationUrl || 'https://post.avatix.com.br').slice(0, 300),
    audienceSummary: (params.audienceSummary || 'Brasil · Público semelhante').slice(0, 180),
    sourcePostId: post.id,
    mode: acc.mode,
    today: makeWindow(0, 0, 0, 0, 0),
    last7d: makeWindow(0, 0, 0, 0, 0),
    last30d: makeWindow(0, 0, 0, 0, 0),
    adSets: [
      {
        id: newId('adset'),
        name: `Conjunto rascunho (${days} dias)`,
        status: 'PAUSED',
        audienceSummary: (params.audienceSummary || 'Brasil · Público semelhante').slice(0, 180),
        dailyBudgetCents,
        ads: [
          {
            id: newId('ad'),
            name: media?.filename || 'Criativo do post publicado',
            status: 'PAUSED',
            destinationUrl: (params.destinationUrl || 'https://post.avatix.com.br').slice(0, 300),
            callToAction: cta,
            previewText: post.baseCaption.slice(0, 180),
            thumbUrl: media ? `/api/media/${media.id}/thumb` : undefined,
            spendCents: 0,
            clicks: 0,
            conversions: 0,
          },
        ],
      },
    ],
    updatedAt: nowIso,
  };

  if (!db.adsCampaigns) db.adsCampaigns = [];
  db.adsCampaigns.unshift(draft);
  addAdsAudit({
    userId: params.user.id,
    actorEmail: params.user.email,
    accountId: acc.id,
    accountName: acc.name,
    campaignId: draft.id,
    campaignName: draft.name,
    action: 'create_draft_from_post',
    beforeValue: `post:${post.id}`,
    afterValue: `DRAFT · R$ ${(dailyBudgetCents / 100).toFixed(2).replace('.', ',')}/dia × ${days}d (CTA: ${cta})`,
    detail: `Rascunho criado a partir do post publicado (${post.id}). Não publicado automaticamente.`,
    source: 'web',
  });
  saveDb();
  return { ok: true, campaign: draft };
}

export function buildAdsAdminOverview(): AdsAdminOverview {
  const db = getDb();
  const config = getAdsAddonConfig();
  const accounts = db.adsAccounts || [];
  const subs = db.adsSubscriptions || [];
  const userMap = new Map(db.users.map((u) => [u.id, u]));

  const recentErrors = accounts
    .filter((a) => Boolean(a.lastError))
    .map((a) => ({
      accountName: a.name,
      network: a.network,
      userEmail: userMap.get(a.userId)?.email || a.userId,
      error: a.lastError || '',
      lastSyncedAt: a.lastSyncedAt,
    }));

  const subscribers = subs.map((s) => {
    const u = userMap.get(s.userId);
    const userAccs = accounts.filter((a) => a.userId === s.userId);
    return {
      userId: s.userId,
      userName: u?.name || 'Usuário',
      userEmail: u?.email || s.userId,
      status: s.status,
      accountsConnected: userAccs.length,
      lastSyncedAt: userAccs[0]?.lastSyncedAt,
      expiresAt: s.expiresAt,
    };
  });

  return {
    config,
    connectedAccountsCount: accounts.length,
    activeSubscribersCount: subs.filter((s) => s.status === 'active' || s.status === 'trial').length,
    adminGrantedCount: subs.filter((s) => s.status === 'admin_granted').length,
    recentErrors,
    subscribers,
    recentAudit: (db.adsAuditLogs || []).slice(0, 30),
  };
}
