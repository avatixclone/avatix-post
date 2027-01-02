import type { SocialProvider } from '../types.ts';

export interface HashtagNormalizationResult {
  normalized: string[];
  autoFixed: Array<{ raw: string; fixed: string }>;
  warnings: string[];
}

/**
 * Validates and normalizes hashtag entries so EVERY tag starts with `#`,
 * splits whitespace/comma/semicolon-separated strings, strips invalid characters,
 * and reports exactly what was auto-fixed (e.g. `AvatixImagine` -> `#AvatixImagine`).
 */
export function validateAndNormalizeHashtags(
  input: string | string[] | undefined | null,
): HashtagNormalizationResult {
  const entries = Array.isArray(input)
    ? input.map((v) => String(v ?? ''))
    : typeof input === 'string'
      ? [input]
      : [];

  const seen = new Set<string>();
  const normalized: string[] = [];
  const autoFixed: Array<{ raw: string; fixed: string }> = [];
  const warnings: string[] = [];

  for (const entry of entries) {
    const tokens = entry
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    for (const token of tokens) {
      const hadHash = token.startsWith('#');
      const cleaned = token.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');
      if (!cleaned) {
        warnings.push(`Tag inválida ignorada: "${token}".`);
        continue;
      }
      const fixed = `#${cleaned}`;
      const lower = fixed.toLowerCase();
      if (!hadHash) {
        autoFixed.push({ raw: token, fixed });
      }
      if (!seen.has(lower)) {
        seen.add(lower);
        normalized.push(fixed);
      }
    }
  }

  if (autoFixed.length > 0) {
    const sample = autoFixed
      .slice(0, 5)
      .map((item) => `"${item.raw}" → "${item.fixed}"`)
      .join(', ');
    warnings.push(
      `${autoFixed.length} hashtag(s) estava(m) sem "#" e foram corrigidas automaticamente: ${sample}.`,
    );
  }

  return { normalized: normalized.slice(0, 30), autoFixed, warnings };
}

export const NETWORK_CHAR_LIMITS: Partial<Record<SocialProvider, number>> = {
  instagram: 2200,
  threads: 500,
  linkedin: 3000,
  youtube: 5000,
  facebook: 5000,
  tiktok: 2200,
};

/**
 * Produces the exact preview caption that will be sent to a network,
 * matching server-side `composeSafeNetworkCaption`.
 */
export function buildNetworkCaptionPreview(params: {
  baseCaption: string;
  networkCaptions?: Record<string, string>;
  hashtags?: string | string[];
  provider: SocialProvider;
  accountId?: string;
}): {
  text: string;
  charCount: number;
  limit: number;
  wasTruncated: boolean;
  hashtagCheck: HashtagNormalizationResult;
  usedOverride: boolean;
} {
  const { baseCaption, networkCaptions, hashtags, provider, accountId } = params;
  const byAccount = accountId ? networkCaptions?.[accountId]?.trim() : '';
  const byProvider = networkCaptions?.[provider]?.trim();
  const usedOverride = Boolean(byAccount || byProvider);
  const chosenCaption = (byAccount || byProvider || baseCaption || '').trim();

  const hashtagCheck = validateAndNormalizeHashtags(hashtags);
  const existingTags = new Set(
    (chosenCaption.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.toLowerCase()),
  );
  const appendTags = hashtagCheck.normalized.filter((t) => !existingTags.has(t.toLowerCase()));
  const tagsBlock = appendTags.join(' ');
  const combined = [chosenCaption, tagsBlock].filter(Boolean).join('\n\n').trim();
  const limit = NETWORK_CHAR_LIMITS[provider] ?? 2200;

  let text = combined;
  let wasTruncated = false;

  if (combined.length > limit) {
    wasTruncated = true;
    if (tagsBlock && tagsBlock.length + 2 < limit) {
      const bodyBudget = limit - tagsBlock.length - 2;
      let trimmedBody = chosenCaption.slice(0, Math.max(0, bodyBudget)).trim();
      const lastSpace = trimmedBody.lastIndexOf(' ');
      if (lastSpace > bodyBudget * 0.45) {
        trimmedBody = trimmedBody.slice(0, lastSpace).trim();
      }
      if (trimmedBody.length >= 4 && trimmedBody.length + 1 <= bodyBudget) {
        trimmedBody = `${trimmedBody}…`;
      }
      text = [trimmedBody, tagsBlock].filter(Boolean).join('\n\n').trim();
    } else {
      const slice = combined.slice(0, limit);
      const lastSpace = slice.lastIndexOf(' ');
      text = (lastSpace > limit * 0.5 ? slice.slice(0, lastSpace) : slice).trim();
    }
  }

  return {
    text,
    charCount: text.length,
    limit,
    wasTruncated,
    hashtagCheck,
    usedOverride,
  };
}
