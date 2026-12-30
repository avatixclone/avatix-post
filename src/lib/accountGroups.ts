import { PROVIDER_META, type PublicLinkedAccount } from '../types';

export function maskOfficialId(raw?: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return 'sem ID';
  if (clean.length <= 4) return '****';
  if (clean.length <= 8) return `${clean.slice(0, 2)}...${clean.slice(-2)}`;
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

export interface AccountClientGroup {
  key: string;
  label: string;
  subtitle?: string;
  avatarUrl?: string;
  accounts: PublicLinkedAccount[];
}

/**
 * Groups social publishing accounts by client/Page so Facebook Page + linked Instagram
 * appear together cleanly, while standalone networks (Threads, LinkedIn, YouTube, TikTok)
 * group under "Outras redes vinculadas".
 */
export function groupAccountsByClient(accounts: PublicLinkedAccount[]): AccountClientGroup[] {
  const publishable = accounts.filter((a) => a.provider !== 'google_drive' && a.status !== 'revoked');
  const pageGroups = new Map<string, AccountClientGroup>();
  const otherAccounts: PublicLinkedAccount[] = [];

  for (const acc of publishable) {
    if (acc.provider === 'facebook' || acc.provider === 'instagram') {
      const groupKey = acc.pageId
        ? `page::${acc.pageId}`
        : acc.linkedPageName
          ? `name::${acc.linkedPageName.toLowerCase().trim()}`
          : `meta::${acc.id}`;
      const existing = pageGroups.get(groupKey);
      if (existing) {
        existing.accounts.push(acc);
        if (!existing.avatarUrl && acc.avatarUrl) existing.avatarUrl = acc.avatarUrl;
        if (existing.label === acc.displayName && acc.linkedPageName) {
          existing.label = acc.linkedPageName;
        }
      } else {
        pageGroups.set(groupKey, {
          key: groupKey,
          label: acc.linkedPageName || acc.displayName || PROVIDER_META[acc.provider].shortName,
          subtitle: acc.pageId ? `Página ID ${maskOfficialId(acc.pageId)}` : 'Meta',
          avatarUrl: acc.avatarUrl,
          accounts: [acc],
        });
      }
    } else {
      otherAccounts.push(acc);
    }
  }

  const groups = Array.from(pageGroups.values()).map((g) => ({
    ...g,
    accounts: g.accounts.sort((a, b) => (a.provider === 'facebook' ? -1 : b.provider === 'facebook' ? 1 : 0)),
  }));

  groups.sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));

  if (otherAccounts.length > 0) {
    groups.push({
      key: 'others',
      label: 'Outras redes',
      subtitle: 'Threads, LinkedIn, YouTube e TikTok',
      accounts: otherAccounts.sort((a, b) => a.provider.localeCompare(b.provider)),
    });
  }

  return groups;
}

export function getTomorrowDateStr(): string {
  const now = new Date();
  // Format in America/Sao_Paulo local calendar date + 1 day
  const spDateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now.getTime() + 24 * 60 * 60 * 1000));
  return spDateStr;
}

export function getTodayDateStr(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function addDaysToDateStr(dateStr: string, daysToAdd: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(Date.UTC(y, m - 1, d + daysToAdd, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function toIsoFromSaoPaulo(dateStr: string, timeStr: string): string {
  const safeTime = /^\d{2}:\d{2}$/.test(timeStr) ? timeStr : '08:00';
  const parsed = new Date(`${dateStr}T${safeTime}:00-03:00`);
  if (Number.isNaN(parsed.getTime())) {
    return new Date(Date.now() + 3600_000).toISOString();
  }
  return parsed.toISOString();
}

export function formatSpDateTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatSpTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatSpDayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function formatSpDayLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'UTC',
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
  }).format(dt);
}
