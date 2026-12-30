import React, { useState } from 'react';
import { PROVIDER_META, type AccountType, type SocialProvider } from '../types';

export function formatAccountTypeLabel(accountType?: AccountType, provider?: SocialProvider): string {
  if (accountType === 'page') return 'Página';
  if (accountType === 'channel') return 'Canal';
  if (accountType === 'business') return 'Profissional';
  if (accountType === 'personal') return 'Perfil pessoal';
  if (provider === 'facebook') return 'Página / Perfil';
  if (provider === 'youtube') return 'Canal';
  if (provider === 'instagram') return 'Profissional';
  return 'Perfil pessoal';
}

const PROVIDER_COLORS: Record<SocialProvider, string> = {
  instagram: '#E1306C',
  facebook: '#1877F2',
  threads: '#140B24',
  tiktok: '#111827',
  youtube: '#DC2626',
  linkedin: '#0A66C2',
  google_drive: '#16A34A',
};

interface AccountBadgeProps {
  provider: SocialProvider;
  displayName?: string;
  handle?: string;
  avatarUrl?: string;
  accountType?: AccountType;
  mode?: 'demo' | 'oauth';
  size?: 'sm' | 'md';
  inverted?: boolean;
}

export const AccountBadge: React.FC<AccountBadgeProps> = ({
  provider,
  displayName,
  handle,
  avatarUrl,
  accountType,
  mode,
  size = 'md',
  inverted = false,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const meta = PROVIDER_META[provider];
  const primaryName = (displayName || handle || meta.shortName).trim();
  const rawHandle = (handle || '').trim();
  const isLegacyLinkedInEmail =
    provider === 'linkedin' && rawHandle.includes('@') && rawHandle.includes('.');
  const cleanHandle = isLegacyLinkedInEmail ? 'Perfil pessoal' : rawHandle;
  const showSecondaryHandle = Boolean(
    cleanHandle &&
      cleanHandle.toLowerCase() !== primaryName.toLowerCase() &&
      !(provider === 'linkedin' && cleanHandle === 'Perfil pessoal'),
  );
  const typeLabel = formatAccountTypeLabel(accountType, provider);
  const initials = primaryName
    .replace(/^@/, '')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0] || '')
    .join('')
    .toUpperCase() || meta.shortName.slice(0, 2).toUpperCase();

  const dim = size === 'sm' ? 'h-8 w-8 text-[11px]' : 'h-11 w-11 text-sm';

  return (
    <div className="flex min-w-0 items-center gap-3">
      <div className="relative shrink-0">
        {avatarUrl && !imgFailed ? (
          <img
            src={avatarUrl}
            alt={primaryName}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className={`${dim} rounded-full border border-[#E4DFEE] object-cover bg-[#F4F2F8]`}
          />
        ) : (
          <div
            className={`${dim} flex items-center justify-center rounded-full font-bold text-white`}
            style={{ backgroundColor: PROVIDER_COLORS[provider] }}
          >
            {initials}
          </div>
        )}
        <span
          title={meta.name}
          className="absolute -bottom-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full border border-white px-1 text-[9px] font-bold text-white"
          style={{ backgroundColor: PROVIDER_COLORS[provider] }}
        >
          {meta.shortName.slice(0, 2).toUpperCase()}
        </span>
      </div>

      <div className="min-w-0 flex-1 text-left">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`truncate font-bold ${size === 'sm' ? 'text-xs' : 'text-sm'} ${
              inverted ? 'text-white' : 'text-[#140B24]'
            }`}
          >
            {primaryName}
          </span>
          <span
            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
              inverted ? 'bg-white/15 text-white' : 'bg-[#F4F2F8] text-[#5B21B6]'
            }`}
          >
            {typeLabel}
          </span>
          {mode === 'demo' && (
            <span
              className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                inverted ? 'bg-amber-300/20 text-amber-100' : 'bg-amber-50 text-amber-800'
              }`}
            >
              Demo
            </span>
          )}
        </div>
        <p
          className={`truncate text-xs ${
            inverted ? 'text-white/80' : 'text-[#584E6E]'
          }`}
        >
          {meta.shortName}
          {showSecondaryHandle ? ` · ${cleanHandle}` : ''}
        </p>
      </div>
    </div>
  );
};
