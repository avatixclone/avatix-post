import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Request, Response } from 'express';
import {
  PROVIDER_META,
  type McpScope,
  type SocialProvider,
} from '../src/types.ts';
import { encryptBuffer, newId, timingSafeEqualString } from './crypto.ts';
import { publishPostById } from './publisher.ts';
import {
  APP_TIMEZONE,
  MEDIA_DIR,
  THUMBS_DIR,
  addAuditLog,
  addMcpAuditLog,
  computeStorageSummary,
  computeUsageBreakdown,
  countPostsInMonth,
  getDb,
  getUserMediaDir,
  getUserPlan,
  getUserThumbsDir,
  safeResolveInside,
  saveDb,
  toMonthKeyInSaoPaulo,
  type StoredAccount,
  type StoredMcpKey,
  type StoredMedia,
  type StoredPost,
  type StoredUser,
} from './store.ts';

const MCP_PROTOCOL_VERSION = '2025-03-26';
const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const ALLOWED_VIDEO_MIMES = ['video/mp4', 'video/quicktime', 'video/webm'];
const ALLOWED_MIMES = [...ALLOWED_IMAGE_MIMES, ...ALLOWED_VIDEO_MIMES];
const MAX_MEDIA_BYTES = 80 * 1024 * 1024;

export function hashMcpSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function generateMcpSecret(): {
  secret: string;
  prefix: string;
  hash: string;
} {
  const randomPart = crypto.randomBytes(24).toString('hex');
  const secret = `avtx_mcp_${randomPart}`;
  const prefix = `${secret.slice(0, 15)}...${secret.slice(-4)}`;
  return {
    secret,
    prefix,
    hash: hashMcpSecret(secret),
  };
}

export function resolveMcpEndpointUrl(req?: Request): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && envUrl !== 'MY_APP_URL') {
    return `${envUrl.replace(/\/+$/, '')}/api/mcp`;
  }
  if (req) {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
      .split(',')[0]
      .trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'post.avatix.com.br')
      .split(',')[0]
      .trim();
    return `${proto}://${host}/api/mcp`;
  }
  return 'https://post.avatix.com.br/api/mcp';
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

function formatSaoPauloIso(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: APP_TIMEZONE,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(dt);
}

/**
 * Interprets either ISO-8601 (with Z or offset) or naive "YYYY-MM-DD HH:mm" / "YYYY-MM-DDTHH:mm"
 * strictly as America/Sao_Paulo (-03:00).
 */
function parseSaoPauloDateTime(input: string): Date | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
    const normalized = trimmed.replace(' ', 'T');
    const withSeconds = normalized.length === 16 ? `${normalized}:00` : normalized;
    const d = new Date(`${withSeconds}-03:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function buildSaoPauloDayTime(dateStr: string, timeStr: string, addDays: number): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return null;
  const cleanTime = /^\d{2}:\d{2}$/.test(timeStr.trim()) ? timeStr.trim() : '08:00';
  const base = new Date(`${dateStr.trim()}T${cleanTime}:00-03:00`);
  if (Number.isNaN(base.getTime())) return null;
  return new Date(base.getTime() + addDays * 24 * 60 * 60 * 1000);
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrBlockedIp(normalized.slice(7));
  }
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(normalized)) {
    if (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb') ||
      normalized.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

async function fetchSafeRemoteMedia(mediaUrl: string): Promise<{
  buffer: Buffer;
  mimeType: string;
  filename: string;
}> {
  let parsed: URL;
  try {
    parsed = new URL(mediaUrl);
  } catch {
    throw new Error('URL da mídia inválida.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Por segurança, a URL temporária assinada deve usar HTTPS.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Host da URL não permitido.');
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrBlockedIp(hostname)) {
      throw new Error('Endereço IP privado ou local não permitido.');
    }
  } else {
    const resolved = await dns.lookup(hostname, { all: true });
    if (resolved.length === 0 || resolved.some((entry) => isPrivateOrBlockedIp(entry.address))) {
      throw new Error('O domínio da URL aponta para um endereço de rede não permitido.');
    }
  }

  const response = await fetch(parsed.toString(), {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Falha ao baixar mídia assinada (HTTP ${response.status}).`);
  }

  const contentTypeRaw = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_MIMES.includes(contentTypeRaw)) {
    throw new Error(`Tipo MIME não suportado na URL: ${contentTypeRaw || 'desconhecido'}.`);
  }

  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_MEDIA_BYTES) {
    throw new Error('Arquivo excede o limite de 80 MB por mídia.');
  }

  const arrBuf = await response.arrayBuffer();
  const buffer = Buffer.from(arrBuf);
  if (buffer.length === 0 || buffer.length > MAX_MEDIA_BYTES) {
    throw new Error('Arquivo vazio ou maior que 80 MB.');
  }

  const baseName = path.basename(parsed.pathname || '') || 'midia_mcp';
  return {
    buffer,
    mimeType: contentTypeRaw,
    filename: baseName.slice(0, 120),
  };
}

function getDemoDriveCatalog(folderName: string) {
  return [
    {
      driveId: 'drv_demo_cafe_01',
      filename: `${folderName} — Café Especial.jpg`,
      assetFile: 'sample_post_cafe_1798568840259.jpg',
      mimeType: 'image/jpeg',
    },
    {
      driveId: 'drv_demo_botanica_02',
      filename: `${folderName} — Linha Botânica.jpg`,
      assetFile: 'sample_post_produto_1798568841947.jpg',
      mimeType: 'image/jpeg',
    },
    {
      driveId: 'drv_demo_estudio_03',
      filename: `${folderName} — Bastidores Estúdio.jpg`,
      assetFile: 'sample_post_estudio_1798568841896.jpg',
      mimeType: 'image/jpeg',
    },
  ];
}

interface McpToolDef {
  name: string;
  requiredScope: McpScope;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'listar_contas',
    requiredScope: 'read',
    description:
      'Lista as contas sociais já vinculadas pelo cliente no Avatix Post (rede, @handle, status, modo demo/oauth e limite diário restante). Nunca expõe senhas ou tokens.',
    inputSchema: {
      type: 'object',
      properties: {
        incluirDrive: {
          type: 'boolean',
          description: 'Se verdadeiro, inclui conexão do Google Drive na listagem.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'subir_midia',
    requiredScope: 'schedule',
    description:
      'Envia foto ou vídeo (via base64Content ou mediaUrl HTTPS assinada temporária) para o armazenamento isolado e criptografado do cliente, devolvendo mediaId, miniatura, tamanho e espaço restante.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Nome do arquivo, ex: foto_produto.jpg' },
        mimeType: {
          type: 'string',
          description: 'Ex: image/jpeg, image/png, image/webp, video/mp4',
        },
        base64Content: {
          type: 'string',
          description: 'Conteúdo binário em Base64 (opcional se mediaUrl for informado).',
        },
        mediaUrl: {
          type: 'string',
          description: 'URL HTTPS temporária assinada da mídia (opcional se base64Content for informado).',
        },
        thumbnailBase64: {
          type: 'string',
          description: 'Miniatura JPEG em Base64 opcional (máx 300 KB).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'importar_drive',
    requiredScope: 'schedule',
    description:
      'Lista arquivos da pasta conectada no Google Drive ou importa os itens selecionados para o Avatix Post. Nunca apaga do Drive salvo se deleteFromDriveOnPublish for marcado explicitamente como true.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'import'],
          description: 'list apenas mostra os arquivos disponíveis; import copia para a fila temporária criptografada.',
        },
        folderName: { type: 'string', description: 'Nome da pasta no Drive (padrão: Posts do Mês).' },
        fileIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'IDs específicos de arquivos retornados por action=list para importar.',
        },
        deleteFromDriveOnPublish: {
          type: 'boolean',
          description: 'Padrão false. Só marque true se o cliente pedir explicitamente para apagar do Google Drive após publicar.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'agendar_post',
    requiredScope: 'schedule',
    description:
      'Agenda um post individual com mídia já enviada, contas selecionadas, data e horário no fuso America/Sao_Paulo, legenda geral ou por rede e declaração de IA.',
    inputSchema: {
      type: 'object',
      required: ['mediaId', 'accountIds', 'scheduledAt'],
      properties: {
        mediaId: { type: 'string' },
        accountIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        scheduledAt: {
          type: 'string',
          description: 'Data e hora no formato YYYY-MM-DD HH:mm (America/Sao_Paulo) ou ISO-8601.',
        },
        baseCaption: { type: 'string', description: 'Legenda principal do post.' },
        networkCaptions: {
          type: 'object',
          description: 'Legendas opcionais por rede (ex: {"instagram":"...", "linkedin":"..."}).',
        },
        hashtags: { type: 'array', items: { type: 'string' } },
        aiGenerated: {
          type: 'boolean',
          description: 'Marque true se a imagem/vídeo ou conteúdo principal foi gerado por IA.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'agendar_lote',
    requiredScope: 'schedule',
    description:
      'Agenda várias mídias em lote (padrão: 1 por dia às 08:00 America/Sao_Paulo, até 30 dias), aceitando modelo de legenda com variáveis {{numero}}, {{total}}, {{data}} e {{dia_semana}}.',
    inputSchema: {
      type: 'object',
      required: ['mediaIds', 'accountIds', 'startDate'],
      properties: {
        mediaIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 30 },
        accountIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        startDate: { type: 'string', description: 'Data inicial YYYY-MM-DD (America/Sao_Paulo).' },
        time: { type: 'string', description: 'Horário HH:mm (padrão 08:00).' },
        intervalDays: { type: 'number', description: 'Intervalo em dias entre posts (padrão 1).' },
        captionTemplate: {
          type: 'string',
          description: 'Legenda modelo. Aceita {{numero}}, {{total}}, {{data}} e {{dia_semana}}.',
        },
        aiGenerated: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'listar_fila',
    requiredScope: 'read',
    description:
      'Lista posts agendados, pausados, publicados e com erro, com filtro opcional por status, conta e período.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'scheduled', 'paused', 'published', 'failed', 'draft'],
        },
        accountId: { type: 'string' },
        startDate: { type: 'string', description: 'Filtro YYYY-MM-DD inicial.' },
        endDate: { type: 'string', description: 'Filtro YYYY-MM-DD final.' },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'pausar_post',
    requiredScope: 'schedule',
    description: 'Pausa um post agendado para que não seja publicado no horário até ser retomado.',
    inputSchema: {
      type: 'object',
      required: ['postId'],
      properties: { postId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'retomar_post',
    requiredScope: 'schedule',
    description: 'Retoma um post pausado de volta para a fila agendada.',
    inputSchema: {
      type: 'object',
      required: ['postId'],
      properties: { postId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'cancelar_post',
    requiredScope: 'schedule',
    description:
      'Cancela e remove um post não publicado (ou vários via postIds, exigindo confirmação explícita em lote quando habilitada).',
    inputSchema: {
      type: 'object',
      properties: {
        postId: { type: 'string' },
        postIds: { type: 'array', items: { type: 'string' } },
        confirmacaoExclusaoLote: {
          type: 'boolean',
          description: 'Obrigatório quando cancelar mais de 1 post ao mesmo tempo.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'duplicar_post',
    requiredScope: 'schedule',
    description: 'Duplica um post existente para uma nova data/horário (ou +1 dia por padrão), respeitando o limite mensal do plano.',
    inputSchema: {
      type: 'object',
      required: ['postId'],
      properties: {
        postId: { type: 'string' },
        newScheduledAt: {
          type: 'string',
          description: 'Opcional YYYY-MM-DD HH:mm (America/Sao_Paulo) ou ISO-8601.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'historico',
    requiredScope: 'read',
    description:
      'Mostra histórico de publicações concluídas: link público, miniatura, legenda, contas, métricas básicas quando disponíveis e confirmação da exclusão automática do arquivo original.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'uso_plano',
    requiredScope: 'read',
    description:
      'Retorna o plano atual, posts usados e restantes (mês atual e futuros em America/Sao_Paulo), contas usadas/máximas, espaço disponível e data de renovação.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'publicar_agora',
    requiredScope: 'publish_now',
    description:
      'Dispara publicação imediata de um post (escopo DESLIGADO por padrão nas configurações MCP; exige permissão e confirmação explícita do dono).',
    inputSchema: {
      type: 'object',
      required: ['postId'],
      properties: {
        postId: { type: 'string' },
        confirmacaoPublicacaoImediata: {
          type: 'boolean',
          description: 'Confirmação explícita do dono da conta para publicar agora.',
        },
      },
      additionalProperties: false,
    },
  },
];

export function authenticateMcpKey(req: Request): {
  user: StoredUser;
  key: StoredMcpKey;
} | null {
  const authHeader = String(req.headers.authorization || '');
  const rawApiKey =
    authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : String(req.headers['x-api-key'] || '').trim();

  if (!rawApiKey || !rawApiKey.startsWith('avtx_mcp_')) {
    return null;
  }

  const incomingHash = hashMcpSecret(rawApiKey);
  const db = getDb();
  const matchedKey = db.mcpKeys.find(
    (k) => !k.revokedAt && timingSafeEqualString(k.keyHash, incomingHash),
  );
  if (!matchedKey) {
    return null;
  }

  const user = db.users.find((u) => u.id === matchedKey.userId);
  if (!user) {
    return null;
  }

  matchedKey.lastUsedAt = new Date().toISOString();
  saveDb();
  return { user, key: matchedKey };
}

function toolTextResult(data: unknown, isError = false) {
  return {
    content: [
      {
        type: 'text' as const,
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
    structuredContent: typeof data === 'object' && data !== null ? data : undefined,
    isError,
  };
}

export async function executeMcpTool(params: {
  user: StoredUser;
  key: StoredMcpKey;
  toolName: string;
  args: Record<string, unknown>;
  assistantOverride?: string;
}): Promise<{
  isError: boolean;
  payload: unknown;
}> {
  const { user, key, toolName, args, assistantOverride } = params;
  const assistantName = (assistantOverride || key.assistantName || 'Assistente MCP').slice(0, 60);
  const db = getDb();
  const plan = getUserPlan(user);

  const logEntry = (
    status: 'success' | 'blocked' | 'error',
    detail: string,
    extra?: { accountSummary?: string; mediaSummary?: string },
  ) => {
    addMcpAuditLog({
      userId: user.id,
      keyId: key.id,
      keyLabel: key.label,
      assistantName,
      toolName,
      accountSummary: extra?.accountSummary,
      mediaSummary: extra?.mediaSummary,
      status,
      detail,
    });
    saveDb();
  };

  const toolDef = MCP_TOOLS.find((t) => t.name === toolName);
  if (!toolDef) {
    logEntry('error', `Ferramenta desconhecida: ${toolName}`);
    return { isError: true, payload: { error: `Ferramenta MCP "${toolName}" não encontrada.` } };
  }

  if (!key.scopes.includes(toolDef.requiredScope)) {
    const scopeLabel =
      toolDef.requiredScope === 'read'
        ? 'Leitura'
        : toolDef.requiredScope === 'schedule'
          ? 'Agendamento'
          : 'Publicação imediata';
    const msg =
      toolDef.requiredScope === 'publish_now'
        ? `Publicação imediata está desligada por padrão nesta chave MCP ("${key.label}"). Ative o escopo "Publicação imediata" em Configurações → Assistentes de IA (MCP) se desejar permitir.`
        : `Permissão negada: a chave "${key.label}" não possui o escopo "${scopeLabel}".`;
    logEntry('blocked', msg);
    return { isError: true, payload: { error: msg, requiredScope: toolDef.requiredScope } };
  }

  switch (toolName) {
    case 'listar_contas': {
      const includeDrive = Boolean(args.incluirDrive);
      const accounts = db.accounts
        .filter((a) => a.userId === user.id && (includeDrive || a.provider !== 'google_drive'))
        .map((a) => {
          const meta = PROVIDER_META[a.provider];
          return {
            id: a.id,
            provider: a.provider,
            networkName: meta.name,
            handle: a.handle,
            displayName: a.displayName,
            accountType: a.accountType || null,
            externalId: a.externalId || null,
            avatarUrl: a.avatarUrl || null,
            status: a.status,
            mode: a.mode,
            dailyLimitTotal: meta.rateLimitPerDay,
            dailyLimitRemaining: a.rateLimitRemaining,
            approvalNote: meta.approvalNote,
          };
        });
      logEntry('success', `Listou ${accounts.length} conta(s) vinculada(s).`, {
        accountSummary: accounts.map((a) => a.handle).join(', ') || 'Nenhuma',
      });
      return {
        isError: false,
        payload: {
          accounts,
          planLimit: {
            usedAccounts: accounts.filter((a) => a.provider !== 'google_drive').length,
            maxAccounts: plan.maxAccounts,
          },
          notice:
            'Contas em modo demo simulam a publicação no Avatix Post. Publicação real depende de aprovação oficial de cada rede.',
        },
      };
    }

    case 'uso_plano': {
      const usage = computeUsageBreakdown(user.id);
      const storage = computeStorageSummary(user.id, plan);
      const linkedSocial = db.accounts.filter(
        (a) => a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
      ).length;

      const summary = {
        plan: {
          id: plan.id,
          name: plan.name,
          isDemo: plan.isDemo,
          subscriptionStatus: user.subscriptionStatus,
          cancelAtPeriodEnd: Boolean(user.cancelAtPeriodEnd),
          accessUntil: user.accessUntil || null,
        },
        posts: {
          timezone: usage.timezone,
          currentMonth: usage.currentMonthLabel,
          usedThisMonth: usage.currentMonthCount,
          maxPerMonth: plan.maxPostsPerMonth,
          remainingThisMonth: Math.max(0, plan.maxPostsPerMonth - usage.currentMonthCount),
          scheduledNextMonths: usage.nextMonthsCount,
          totalPublished: usage.publishedCount,
          ruleText: usage.ruleText,
        },
        accounts: {
          used: linkedSocial,
          max: plan.maxAccounts,
          remaining: Math.max(0, plan.maxAccounts - linkedSocial),
        },
        storage: {
          usedBytes: storage.usedBytes,
          limitBytes: storage.limitBytes,
          remainingBytes: Math.max(0, storage.limitBytes - storage.usedBytes),
          pendingFilesCount: storage.pendingFilesCount,
          cleanedFilesCount: storage.cleanedFilesCount,
          savedBytesByCleanup: storage.savedBytesByCleanup,
        },
      };
      logEntry('success', `Consultou uso do plano ${plan.name}.`);
      return { isError: false, payload: summary };
    }

    case 'subir_midia': {
      try {
        let buffer: Buffer;
        let mimeType = String(args.mimeType || '').trim().toLowerCase();
        let filename = String(args.filename || '').trim();

        if (typeof args.mediaUrl === 'string' && args.mediaUrl.trim()) {
          const remote = await fetchSafeRemoteMedia(args.mediaUrl.trim());
          buffer = remote.buffer;
          mimeType = mimeType || remote.mimeType;
          filename = filename || remote.filename;
        } else if (typeof args.base64Content === 'string' && args.base64Content.trim()) {
          let rawB64 = args.base64Content.trim();
          const dataUriMatch = rawB64.match(/^data:([^;]+);base64,(.*)$/s);
          if (dataUriMatch) {
            mimeType = mimeType || dataUriMatch[1].toLowerCase();
            rawB64 = dataUriMatch[2];
          }
          buffer = Buffer.from(rawB64, 'base64');
        } else {
          logEntry('error', 'subir_midia chamado sem base64Content nem mediaUrl.');
          return {
            isError: true,
            payload: { error: 'Informe base64Content ou uma mediaUrl HTTPS assinada.' },
          };
        }

        if (!ALLOWED_MIMES.includes(mimeType)) {
          logEntry('blocked', `Formato não permitido no MCP: ${mimeType || 'desconhecido'}`);
          return {
            isError: true,
            payload: {
              error: `Formato não suportado (${mimeType || 'vazio'}). Use JPG, PNG, WEBP, GIF, MP4, MOV ou WEBM.`,
            },
          };
        }
        if (buffer.length === 0 || buffer.length > MAX_MEDIA_BYTES) {
          logEntry('blocked', 'Arquivo vazio ou acima de 80 MB.');
          return {
            isError: true,
            payload: { error: 'Arquivo vazio ou acima do limite máximo de 80 MB.' },
          };
        }

        const storageBefore = computeStorageSummary(user.id, plan);
        if (storageBefore.usedBytes + buffer.length > storageBefore.limitBytes) {
          const freeBytes = Math.max(0, storageBefore.limitBytes - storageBefore.usedBytes);
          const msg = `Espaço insuficiente no plano ${plan.name}. Restam ${freeBytes} bytes livres.`;
          logEntry('blocked', msg);
          return {
            isError: true,
            payload: { error: msg },
          };
        }

        const mediaId = newId('med');
        const mediaType: 'image' | 'video' = mimeType.startsWith('video/') ? 'video' : 'image';
        const safeFilename = path.basename(filename || `${mediaType}_${mediaId}.bin`).slice(0, 120);

        const userMediaDir = getUserMediaDir(user.id);
        const userThumbsDir = getUserThumbsDir(user.id);
        const encRelative = path.join(user.id, `${mediaId}.enc`);
        fs.mkdirSync(userMediaDir, { recursive: true });
        fs.writeFileSync(safeResolveInside(MEDIA_DIR, encRelative), encryptBuffer(buffer));

        let thumbExt = 'svg';
        let thumbBuffer: Buffer;
        if (typeof args.thumbnailBase64 === 'string' && args.thumbnailBase64.trim()) {
          const cleanThumb = args.thumbnailBase64.replace(/^data:image\/[a-z+]+;base64,/, '');
          const candidate = Buffer.from(cleanThumb, 'base64');
          if (candidate.length > 0 && candidate.length <= 400 * 1024) {
            thumbExt = 'jpg';
            thumbBuffer = candidate;
          } else {
            thumbBuffer = Buffer.from(buildFallbackThumbSvg(safeFilename, mediaType), 'utf8');
          }
        } else if (ALLOWED_IMAGE_MIMES.includes(mimeType) && buffer.length <= 4 * 1024 * 1024) {
          thumbExt = mimeType === 'image/png' ? 'png' : 'jpg';
          thumbBuffer = buffer;
        } else {
          thumbBuffer = Buffer.from(buildFallbackThumbSvg(safeFilename, mediaType), 'utf8');
        }

        const thumbRelative = path.join(user.id, `${mediaId}.${thumbExt}`);
        fs.mkdirSync(userThumbsDir, { recursive: true });
        fs.writeFileSync(safeResolveInside(THUMBS_DIR, thumbRelative), thumbBuffer);

        const maxOrder = db.media
          .filter((m) => m.userId === user.id)
          .reduce((max, m) => Math.max(max, m.orderIndex), -1);

        const item: StoredMedia = {
          id: mediaId,
          userId: user.id,
          filename: safeFilename,
          mimeType,
          mediaType,
          originalSizeBytes: buffer.length,
          thumbSizeBytes: thumbBuffer.length,
          source: 'upload',
          deleteFromDriveOnPublish: false,
          encryptedFilePath: encRelative,
          thumbPath: thumbRelative,
          orderIndex: maxOrder + 1,
          createdAt: new Date().toISOString(),
        };
        db.media.push(item);
        addAuditLog('mcp_media_upload', `Mídia ${safeFilename} enviada via MCP (${assistantName}).`, user.id);
        const storageAfter = computeStorageSummary(user.id, plan);
        logEntry('success', `Mídia ${safeFilename} armazenada e criptografada via MCP.`, {
          mediaSummary: `${safeFilename} (${mediaId})`,
        });

        return {
          isError: false,
          payload: {
            mediaId: item.id,
            filename: item.filename,
            mediaType: item.mediaType,
            originalSizeBytes: item.originalSizeBytes,
            thumbUrl: `/api/media/${item.id}/thumb`,
            storageRemainingBytes: Math.max(0, storageAfter.limitBytes - storageAfter.usedBytes),
            encrypted: true,
          },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Falha ao processar mídia via MCP.';
        logEntry('error', msg);
        return { isError: true, payload: { error: msg } };
      }
    }

    case 'importar_drive': {
      const action = args.action === 'list' || (!Array.isArray(args.fileIds) && args.action !== 'import')
        ? 'list'
        : 'import';
      const folderName = String(args.folderName || 'Posts do Mês').trim().slice(0, 60);
      const deleteFromDrive = args.deleteFromDriveOnPublish === true;
      const catalog = getDemoDriveCatalog(folderName);

      if (action === 'list') {
        logEntry('success', `Listou ${catalog.length} arquivos na pasta "${folderName}" do Drive.`);
        return {
          isError: false,
          payload: {
            mode: 'demo',
            folderName,
            note: 'Pasta demonstrativa do Google Drive (OAuth Google em revisão). Os arquivos no Drive nunca são apagados por padrão.',
            files: catalog.map((c) => ({
              driveId: c.driveId,
              filename: c.filename,
              mimeType: c.mimeType,
            })),
          },
        };
      }

      const requestedIds = Array.isArray(args.fileIds) ? args.fileIds.map(String) : [];
      const selected =
        requestedIds.length > 0
          ? catalog.filter((c) => requestedIds.includes(c.driveId))
          : catalog;

      if (selected.length === 0) {
        logEntry('error', 'Nenhum arquivo válido do Drive selecionado para importação.');
        return {
          isError: true,
          payload: { error: 'Nenhum fileId válido encontrado. Use action="list" primeiro.' },
        };
      }

      const userMediaDir = getUserMediaDir(user.id);
      const userThumbsDir = getUserThumbsDir(user.id);
      const maxOrder = db.media
        .filter((m) => m.userId === user.id)
        .reduce((max, m) => Math.max(max, m.orderIndex), -1);

      const imported: Array<{ mediaId: string; filename: string; driveId: string; thumbUrl: string }> = [];
      let runningStorage = computeStorageSummary(user.id, plan).usedBytes;
      const limitBytes = plan.maxStorageMb * 1024 * 1024;

      for (let i = 0; i < selected.length; i += 1) {
        const sample = selected[i];
        const assetPath = safeResolveInside(path.resolve(process.cwd(), 'src/assets/images'), sample.assetFile);
        const rawBuf = fs.existsSync(assetPath)
          ? fs.readFileSync(assetPath)
          : Buffer.from(buildFallbackThumbSvg(sample.filename, 'image'), 'utf8');

        if (runningStorage + rawBuf.length > limitBytes) {
          logEntry('blocked', 'Limite de espaço do plano atingido ao importar do Drive.');
          return {
            isError: true,
            payload: {
              error: `Espaço insuficiente no plano ${plan.name} para importar todas as mídias do Drive.`,
            },
          };
        }

        const mediaId = newId('med');
        const encRelative = path.join(user.id, `${mediaId}.enc`);
        fs.mkdirSync(userMediaDir, { recursive: true });
        fs.writeFileSync(safeResolveInside(MEDIA_DIR, encRelative), encryptBuffer(rawBuf));

        const ext = fs.existsSync(assetPath) ? 'jpg' : 'svg';
        const thumbRelative = path.join(user.id, `${mediaId}.${ext}`);
        fs.mkdirSync(userThumbsDir, { recursive: true });
        fs.writeFileSync(safeResolveInside(THUMBS_DIR, thumbRelative), rawBuf);

        const item: StoredMedia = {
          id: mediaId,
          userId: user.id,
          filename: sample.filename,
          mimeType: ext === 'jpg' ? 'image/jpeg' : 'image/svg+xml',
          mediaType: 'image',
          originalSizeBytes: rawBuf.length,
          thumbSizeBytes: Math.min(rawBuf.length, 48 * 1024),
          source: 'google_drive',
          driveFileId: sample.driveId,
          deleteFromDriveOnPublish: deleteFromDrive,
          encryptedFilePath: encRelative,
          thumbPath: thumbRelative,
          orderIndex: maxOrder + 1 + i,
          createdAt: new Date().toISOString(),
        };
        db.media.push(item);
        runningStorage += rawBuf.length;
        imported.push({
          mediaId: item.id,
          filename: item.filename,
          driveId: sample.driveId,
          thumbUrl: `/api/media/${item.id}/thumb`,
        });
      }

      logEntry(
        'success',
        `Importou ${imported.length} mídia(s) da pasta "${folderName}" (apagar do Drive após post: ${deleteFromDrive ? 'SIM' : 'NÃO'}).`,
        { mediaSummary: imported.map((x) => x.filename).join(', ') },
      );

      return {
        isError: false,
        payload: {
          imported,
          deleteFromDriveOnPublish: deleteFromDrive,
          storageRemainingBytes: Math.max(0, limitBytes - runningStorage),
          note: deleteFromDrive
            ? 'Marcado para remover do Drive somente após confirmação explícita na publicação.'
            : 'Seus arquivos originais no Google Drive serão mantidos intactos; apenas a cópia do Avatix Post será excluída após publicar.',
        },
      };
    }

    case 'agendar_post': {
      const mediaId = String(args.mediaId || '');
      const media = db.media.find((m) => m.id === mediaId && m.userId === user.id);
      if (!media) {
        logEntry('error', `Mídia ${mediaId} não encontrada.`);
        return { isError: true, payload: { error: 'Mídia não encontrada na conta do cliente.' } };
      }

      const rawAccountIds = Array.isArray(args.accountIds) ? args.accountIds.map(String) : [];
      const validAccounts = rawAccountIds
        .map((id) =>
          db.accounts.find(
            (a) => a.id === id && a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
          ),
        )
        .filter((a): a is StoredAccount => Boolean(a));

      if (validAccounts.length === 0) {
        logEntry('blocked', 'Tentativa de agendamento sem contas vinculadas válidas.');
        return {
          isError: true,
          payload: { error: 'Selecione ao menos uma conta social vinculada ativa do cliente.' },
        };
      }

      const dt = parseSaoPauloDateTime(String(args.scheduledAt || ''));
      if (!dt) {
        logEntry('error', 'Data/horário inválido no agendar_post.');
        return {
          isError: true,
          payload: { error: 'Data/horário inválido. Use YYYY-MM-DD HH:mm (America/Sao_Paulo) ou ISO-8601.' },
        };
      }

      const scheduledIso = dt.toISOString();
      const monthKey = toMonthKeyInSaoPaulo(scheduledIso);
      const existingInMonth = countPostsInMonth(user.id, monthKey);
      if (existingInMonth + 1 > plan.maxPostsPerMonth) {
        const msg = `Limite mensal atingido: o plano ${plan.name} permite ${plan.maxPostsPerMonth} posts em ${monthKey} (${APP_TIMEZONE}). Você já possui ${existingInMonth}.`;
        logEntry('blocked', msg, {
          accountSummary: validAccounts.map((a) => a.handle).join(', '),
          mediaSummary: media.filename,
        });
        return { isError: true, payload: { error: msg } };
      }

      const nowIso = new Date().toISOString();
      const post: StoredPost = {
        id: newId('post'),
        userId: user.id,
        mediaId: media.id,
        status: 'scheduled',
        scheduledAt: scheduledIso,
        baseCaption: String(args.baseCaption || '').slice(0, 2200),
        networkCaptions:
          typeof args.networkCaptions === 'object' && args.networkCaptions !== null
            ? (args.networkCaptions as Record<string, string>)
            : {},
        accountIds: validAccounts.map((a) => a.id),
        aiGenerated: Boolean(args.aiGenerated),
        hashtags: Array.isArray(args.hashtags) ? args.hashtags.map(String).slice(0, 30) : [],
        retryCount: 0,
        maxRetries: 3,
        results: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      db.posts.push(post);
      addAuditLog('mcp_schedule', `Post ${post.id} agendado via MCP (${assistantName}).`, user.id);
      logEntry('success', `Post agendado para ${formatSaoPauloIso(scheduledIso)} (${APP_TIMEZONE}).`, {
        accountSummary: validAccounts.map((a) => `${PROVIDER_META[a.provider].shortName} ${a.handle}`).join(', '),
        mediaSummary: media.filename,
      });

      return {
        isError: false,
        payload: {
          postId: post.id,
          status: post.status,
          scheduledAt: post.scheduledAt,
          scheduledAtSaoPaulo: formatSaoPauloIso(post.scheduledAt),
          accounts: validAccounts.map((a) => ({
            id: a.id,
            provider: a.provider,
            handle: a.handle,
            mode: a.mode,
          })),
          media: { id: media.id, filename: media.filename },
          aiGenerated: post.aiGenerated,
          confirmationSummary: `Agendado para ${formatSaoPauloIso(post.scheduledAt)} (${APP_TIMEZONE}) em ${validAccounts.map((a) => a.handle).join(', ')}. O arquivo original será excluído automaticamente após a publicação confirmada.`,
        },
      };
    }

    case 'agendar_lote': {
      const mediaIds = Array.isArray(args.mediaIds) ? args.mediaIds.map(String) : [];
      if (mediaIds.length === 0 || mediaIds.length > 30) {
        logEntry('error', 'Quantidade de mídias fora do intervalo 1..30 em agendar_lote.');
        return {
          isError: true,
          payload: { error: 'Envie entre 1 e 30 mediaIds por agendamento em lote.' },
        };
      }

      const medias = mediaIds.map((id) => db.media.find((m) => m.id === id && m.userId === user.id));
      if (medias.some((m) => !m)) {
        logEntry('error', 'Uma ou mais mídias não pertencem ao cliente.');
        return {
          isError: true,
          payload: { error: 'Uma ou mais mídias informadas não foram encontradas na sua conta.' },
        };
      }

      const rawAccountIds = Array.isArray(args.accountIds) ? args.accountIds.map(String) : [];
      const validAccounts = rawAccountIds
        .map((id) =>
          db.accounts.find(
            (a) => a.id === id && a.userId === user.id && a.provider !== 'google_drive' && a.status !== 'revoked',
          ),
        )
        .filter((a): a is StoredAccount => Boolean(a));

      if (validAccounts.length === 0) {
        logEntry('blocked', 'agendar_lote sem contas vinculadas ativas.');
        return { isError: true, payload: { error: 'Selecione ao menos uma conta social vinculada ativa.' } };
      }

      const startDate = String(args.startDate || '').trim();
      const time = String(args.time || '08:00').trim();
      const intervalDays = Math.min(14, Math.max(1, Number(args.intervalDays || 1)));
      const captionTemplate = String(args.captionTemplate || '').slice(0, 2000);

      const slots: Date[] = [];
      for (let i = 0; i < mediaIds.length; i += 1) {
        const dt = buildSaoPauloDayTime(startDate, time, i * intervalDays);
        if (!dt) {
          logEntry('error', `startDate inválido em agendar_lote: ${startDate}`);
          return { isError: true, payload: { error: 'Informe startDate no formato YYYY-MM-DD.' } };
        }
        slots.push(dt);
      }

      const incomingByMonth = new Map<string, number>();
      for (const dt of slots) {
        const mk = toMonthKeyInSaoPaulo(dt);
        incomingByMonth.set(mk, (incomingByMonth.get(mk) ?? 0) + 1);
      }
      for (const [mk, count] of incomingByMonth.entries()) {
        const existing = countPostsInMonth(user.id, mk);
        if (existing + count > plan.maxPostsPerMonth) {
          const msg = `Limite mensal do plano ${plan.name} excedido em ${mk} (${APP_TIMEZONE}): já existem ${existing} posts e você tentou adicionar ${count} (máximo ${plan.maxPostsPerMonth}).`;
          logEntry('blocked', msg, { accountSummary: validAccounts.map((a) => a.handle).join(', ') });
          return { isError: true, payload: { error: msg } };
        }
      }

      const created: Array<{ postId: string; mediaId: string; scheduledAt: string; scheduledAtSaoPaulo: string; caption: string }> = [];
      const nowIso = new Date().toISOString();

      for (let i = 0; i < mediaIds.length; i += 1) {
        const dt = slots[i];
        const iso = dt.toISOString();
        const formattedDate = new Intl.DateTimeFormat('pt-BR', {
          timeZone: APP_TIMEZONE,
          dateStyle: 'short',
        }).format(dt);
        const weekday = new Intl.DateTimeFormat('pt-BR', {
          timeZone: APP_TIMEZONE,
          weekday: 'long',
        }).format(dt);

        const renderedCaption = captionTemplate
          .replace(/\{\{numero\}\}/gi, String(i + 1))
          .replace(/\{\{total\}\}/gi, String(mediaIds.length))
          .replace(/\{\{data\}\}/gi, formattedDate)
          .replace(/\{\{dia_semana\}\}/gi, weekday);

        const post: StoredPost = {
          id: newId('post'),
          userId: user.id,
          mediaId: mediaIds[i],
          status: 'scheduled',
          scheduledAt: iso,
          baseCaption: renderedCaption,
          networkCaptions: {},
          accountIds: validAccounts.map((a) => a.id),
          aiGenerated: Boolean(args.aiGenerated),
          hashtags: [],
          retryCount: 0,
          maxRetries: 3,
          results: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        db.posts.push(post);
        created.push({
          postId: post.id,
          mediaId: post.mediaId,
          scheduledAt: iso,
          scheduledAtSaoPaulo: formatSaoPauloIso(iso),
          caption: renderedCaption,
        });
      }

      addAuditLog('mcp_batch_schedule', `Lote de ${created.length} posts agendado via MCP (${assistantName}).`, user.id);
      logEntry('success', `Agendou lote de ${created.length} posts a partir de ${startDate} às ${time}.`, {
        accountSummary: validAccounts.map((a) => a.handle).join(', '),
        mediaSummary: `${created.length} mídias`,
      });

      return {
        isError: false,
        payload: {
          count: created.length,
          accounts: validAccounts.map((a) => ({ id: a.id, provider: a.provider, handle: a.handle })),
          posts: created,
        },
      };
    }

    case 'listar_fila': {
      const statusFilter = String(args.status || 'all');
      const accountFilter = args.accountId ? String(args.accountId) : '';
      const startMs = args.startDate ? Date.parse(`${String(args.startDate)}T00:00:00-03:00`) : null;
      const endMs = args.endDate ? Date.parse(`${String(args.endDate)}T23:59:59-03:00`) : null;
      const limit = Math.min(100, Math.max(1, Number(args.limit || 50)));

      const mediaMap = new Map(db.media.filter((m) => m.userId === user.id).map((m) => [m.id, m]));
      const accMap = new Map(db.accounts.filter((a) => a.userId === user.id).map((a) => [a.id, a]));

      const list = db.posts
        .filter((p) => p.userId === user.id)
        .filter((p) => statusFilter === 'all' || p.status === statusFilter)
        .filter((p) => !accountFilter || p.accountIds.includes(accountFilter))
        .filter((p) => {
          const ts = new Date(p.scheduledAt).getTime();
          if (startMs && !Number.isNaN(startMs) && ts < startMs) return false;
          if (endMs && !Number.isNaN(endMs) && ts > endMs) return false;
          return true;
        })
        .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())
        .slice(0, limit)
        .map((p) => {
          const med = mediaMap.get(p.mediaId);
          return {
            postId: p.id,
            status: p.status,
            scheduledAt: p.scheduledAt,
            scheduledAtSaoPaulo: formatSaoPauloIso(p.scheduledAt),
            baseCaption: p.baseCaption,
            aiGenerated: p.aiGenerated,
            lastError: p.lastError || null,
            accounts: p.accountIds.map((aid) => {
              const acc = accMap.get(aid);
              return acc
                ? {
                    id: acc.id,
                    provider: acc.provider,
                    displayName: acc.displayName,
                    handle: acc.handle,
                    accountType: acc.accountType || null,
                  }
                : { id: aid, provider: 'unknown', displayName: aid, handle: aid, accountType: null };
            }),
            results: p.results,
            media: med
              ? { id: med.id, filename: med.filename, thumbUrl: `/api/media/${med.id}/thumb` }
              : null,
          };
        });

      logEntry('success', `Consultou fila (${list.length} item(ns), filtro=${statusFilter}).`);
      return { isError: false, payload: { total: list.length, items: list } };
    }

    case 'pausar_post':
    case 'retomar_post': {
      const postId = String(args.postId || '');
      const post = db.posts.find((p) => p.id === postId && p.userId === user.id);
      if (!post) {
        logEntry('error', `Post ${postId} não encontrado.`);
        return { isError: true, payload: { error: 'Post não encontrado.' } };
      }
      if (post.status === 'published') {
        logEntry('blocked', `Tentativa de alterar post já publicado (${post.id}).`);
        return { isError: true, payload: { error: 'Este post já foi publicado e não pode ser pausado ou retomado.' } };
      }

      if (toolName === 'pausar_post') {
        post.status = 'paused';
      } else {
        post.status = post.accountIds.length > 0 ? 'scheduled' : 'draft';
      }
      post.updatedAt = new Date().toISOString();
      logEntry('success', `${toolName === 'pausar_post' ? 'Pausou' : 'Retomou'} o post ${post.id}.`);
      return {
        isError: false,
        payload: {
          postId: post.id,
          status: post.status,
          scheduledAtSaoPaulo: formatSaoPauloIso(post.scheduledAt),
        },
      };
    }

    case 'cancelar_post': {
      const ids: string[] = Array.isArray(args.postIds) && args.postIds.length > 0
        ? args.postIds.map(String)
        : args.postId
          ? [String(args.postId)]
          : [];

      if (ids.length === 0) {
        logEntry('error', 'cancelar_post sem postId ou postIds.');
        return { isError: true, payload: { error: 'Informe postId ou postIds para cancelar.' } };
      }

      if (ids.length > 1 && key.requireConfirmBatchDelete && args.confirmacaoExclusaoLote !== true) {
        const msg = 'Exclusão/cancelamento em lote exige confirmação explícita do dono (confirmacaoExclusaoLote: true).';
        logEntry('blocked', msg);
        return { isError: true, payload: { error: msg, requiresConfirmation: true } };
      }

      const targetPosts = ids
        .map((id) => db.posts.find((p) => p.id === id && p.userId === user.id))
        .filter((p): p is StoredPost => Boolean(p));

      if (targetPosts.length === 0) {
        logEntry('error', 'Nenhum post encontrado para cancelar.');
        return { isError: true, payload: { error: 'Post(s) não encontrado(s).' } };
      }

      const removable = targetPosts.filter((p) => p.status !== 'published');
      if (removable.length === 0) {
        logEntry('blocked', 'Posts já publicados não são removidos pelo cancelamento.');
        return { isError: true, payload: { error: 'Posts já publicados ficam preservados no histórico.' } };
      }

      const removeSet = new Set(removable.map((p) => p.id));
      db.posts = db.posts.filter((p) => !removeSet.has(p.id));
      logEntry('success', `Cancelou ${removable.length} post(s) da fila.`);
      return {
        isError: false,
        payload: {
          canceledCount: removable.length,
          canceledIds: Array.from(removeSet),
        },
      };
    }

    case 'duplicar_post': {
      const postId = String(args.postId || '');
      const source = db.posts.find((p) => p.id === postId && p.userId === user.id);
      if (!source) {
        logEntry('error', `Post ${postId} não encontrado para duplicar.`);
        return { isError: true, payload: { error: 'Post não encontrado.' } };
      }

      const customDate = args.newScheduledAt
        ? parseSaoPauloDateTime(String(args.newScheduledAt))
        : new Date(new Date(source.scheduledAt).getTime() + 24 * 60 * 60 * 1000);

      if (!customDate) {
        logEntry('error', 'newScheduledAt inválido em duplicar_post.');
        return { isError: true, payload: { error: 'Nova data inválida. Use YYYY-MM-DD HH:mm.' } };
      }

      const nextIso = customDate.toISOString();
      const monthKey = toMonthKeyInSaoPaulo(nextIso);
      const existing = countPostsInMonth(user.id, monthKey);
      if (existing + 1 > plan.maxPostsPerMonth) {
        const msg = `Limite mensal do plano ${plan.name} atingido em ${monthKey} (${APP_TIMEZONE}).`;
        logEntry('blocked', msg);
        return { isError: true, payload: { error: msg } };
      }

      const nowIso = new Date().toISOString();
      const copy: StoredPost = {
        ...source,
        id: newId('post'),
        status: source.accountIds.length > 0 ? 'scheduled' : 'draft',
        scheduledAt: nextIso,
        retryCount: 0,
        lastError: undefined,
        nextRetryAt: undefined,
        publishedAt: undefined,
        results: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      db.posts.push(copy);
      logEntry('success', `Duplicou post ${source.id} -> ${copy.id} (${formatSaoPauloIso(nextIso)}).`);
      return {
        isError: false,
        payload: {
          newPostId: copy.id,
          sourcePostId: source.id,
          scheduledAt: copy.scheduledAt,
          scheduledAtSaoPaulo: formatSaoPauloIso(copy.scheduledAt),
        },
      };
    }

    case 'historico': {
      const accountFilter = args.accountId ? String(args.accountId) : '';
      const limit = Math.min(50, Math.max(1, Number(args.limit || 20)));
      const mediaMap = new Map(db.media.filter((m) => m.userId === user.id).map((m) => [m.id, m]));

      const published = db.posts
        .filter((p) => p.userId === user.id && (p.status === 'published' || p.status === 'partial'))
        .filter((p) => !accountFilter || p.accountIds.includes(accountFilter))
        .sort(
          (a, b) =>
            new Date(b.publishedAt || b.updatedAt).getTime() -
            new Date(a.publishedAt || a.updatedAt).getTime(),
        )
        .slice(0, limit)
        .map((p) => {
          const med = mediaMap.get(p.mediaId);
          const hasOriginal = Boolean(
            med?.encryptedFilePath && fs.existsSync(safeResolveInside(MEDIA_DIR, med.encryptedFilePath)),
          );
          return {
            postId: p.id,
            status: p.status,
            publishedAt: p.publishedAt || null,
            publishedAtSaoPaulo: p.publishedAt ? formatSaoPauloIso(p.publishedAt) : null,
            caption: p.baseCaption,
            thumbUrl: med ? `/api/media/${med.id}/thumb` : null,
            originalDeletedConfirmed: Boolean(med?.originalDeletedAt && !hasOriginal),
            originalDeletedAt: med?.originalDeletedAt || null,
            accounts: p.results.map((r) => ({
              accountId: r.accountId,
              provider: r.provider,
              displayName: r.displayName || r.handle,
              handle: r.handle,
              accountType: r.accountType || null,
              mode: r.mode,
              status: r.status,
              externalPostId: r.externalPostId || null,
              publicUrl: r.publicUrl || null,
              error: r.error || null,
              metrics: r.metrics || null,
            })),
          };
        });

      logEntry('success', `Consultou histórico (${published.length} post(s)).`);
      return { isError: false, payload: { total: published.length, items: published } };
    }

    case 'publicar_agora': {
      if (key.requireConfirmPublish && args.confirmacaoPublicacaoImediata !== true) {
        const msg =
          'Publicação imediata exige confirmação explícita do dono (confirmacaoPublicacaoImediata: true).';
        logEntry('blocked', msg);
        return { isError: true, payload: { error: msg, requiresConfirmation: true } };
      }

      const postId = String(args.postId || '');
      const post = db.posts.find((p) => p.id === postId && p.userId === user.id);
      if (!post) {
        logEntry('error', `Post ${postId} não encontrado para publicação imediata.`);
        return { isError: true, payload: { error: 'Post não encontrado.' } };
      }

      const updated = await publishPostById(post.id, { force: true });
      if (!updated) {
        logEntry('error', 'Falha interna ao tentar publicar.');
        return { isError: true, payload: { error: 'Falha ao executar publicação.' } };
      }

      if (updated.status === 'failed') {
        logEntry('error', updated.lastError || 'Publicação imediata falhou; original preservado.');
        return {
          isError: true,
          payload: {
            error: updated.lastError,
            status: updated.status,
            results: updated.results,
            originalPreserved: true,
          },
        };
      }

      if (updated.status === 'partial') {
        logEntry('success', `Publicação parcial no post ${updated.id} via MCP; original preservado.`);
        return {
          isError: false,
          payload: {
            postId: updated.id,
            status: updated.status,
            message: updated.lastError,
            results: updated.results,
            originalDeletedConfirmed: false,
            originalPreserved: true,
          },
        };
      }

      logEntry('success', `Publicou post ${updated.id} imediatamente via MCP.`);
      return {
        isError: false,
        payload: {
          postId: updated.id,
          status: updated.status,
          publishedAt: updated.publishedAt,
          results: updated.results,
          originalDeletedConfirmed: true,
        },
      };
    }

    default:
      return { isError: true, payload: { error: 'Ferramenta não implementada.' } };
  }
}

export async function handleMcpJsonRpc(req: Request, res: Response): Promise<void> {
  const auth = authenticateMcpKey(req);
  if (!auth) {
    res.status(401).json({
      jsonrpc: '2.0',
      id: req.body?.id ?? null,
      error: {
        code: -32001,
        message: 'Chave MCP ausente, inválida ou revogada. Gere uma chave em Configurações → Assistentes de IA (MCP).',
      },
    });
    return;
  }

  const body = req.body as {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
  };

  if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    res.status(400).json({
      jsonrpc: '2.0',
      id: body?.id ?? null,
      error: { code: -32600, message: 'Requisição JSON-RPC 2.0 inválida.' },
    });
    return;
  }

  const rpcId = body.id ?? null;
  const headerAssistant = String(req.headers['x-assistant-name'] || '').trim();

  if (body.method === 'notifications/initialized') {
    res.status(202).end();
    return;
  }

  if (body.method === 'ping') {
    res.json({ jsonrpc: '2.0', id: rpcId, result: {} });
    return;
  }

  if (body.method === 'initialize') {
    const clientName = String((body.params?.clientInfo as { name?: string } | undefined)?.name || headerAssistant || auth.key.assistantName);
    addMcpAuditLog({
      userId: auth.user.id,
      keyId: auth.key.id,
      keyLabel: auth.key.label,
      assistantName: clientName.slice(0, 60),
      toolName: 'initialize',
      status: 'success',
      detail: `Sessão MCP iniciada (${clientName}).`,
    });
    saveDb();

    res.json({
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: 'avatix-post-mcp',
          title: 'Avatix Post MCP Server',
          version: '1.0.0',
        },
        instructions:
          'Servidor MCP oficial do Avatix Post. Use listar_contas e uso_plano antes de agendar. Datas e horários são interpretados em America/Sao_Paulo.',
      },
    });
    return;
  }

  if (body.method === 'tools/list') {
    res.json({
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        tools: MCP_TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      },
    });
    return;
  }

  if (body.method === 'tools/call') {
    const toolName = String(body.params?.name || '');
    const args =
      typeof body.params?.arguments === 'object' && body.params.arguments !== null
        ? (body.params.arguments as Record<string, unknown>)
        : {};

    const outcome = await executeMcpTool({
      user: auth.user,
      key: auth.key,
      toolName,
      args,
      assistantOverride: headerAssistant || undefined,
    });

    res.json({
      jsonrpc: '2.0',
      id: rpcId,
      result: toolTextResult(outcome.payload, outcome.isError),
    });
    return;
  }

  res.status(404).json({
    jsonrpc: '2.0',
    id: rpcId,
    error: { code: -32601, message: `Método MCP não suportado: ${body.method}` },
  });
}

export function handleMcpGet(req: Request, res: Response): void {
  const acceptsSse = String(req.headers.accept || '').includes('text/event-stream');
  const auth = authenticateMcpKey(req);

  if (acceptsSse) {
    if (!auth) {
      res.status(401).json({ error: 'Chave MCP inválida ou revogada.' });
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.write(`event: ready\ndata: ${JSON.stringify({ server: 'avatix-post-mcp', protocolVersion: MCP_PROTOCOL_VERSION })}\n\n`);
    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 25_000);
    req.on('close', () => {
      clearInterval(heartbeat);
    });
    return;
  }

  res.json({
    name: 'avatix-post-mcp',
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: 'streamable-http',
    endpoint: resolveMcpEndpointUrl(req),
    authentication: 'Bearer <AVATIX_MCP_KEY> ou header X-API-Key',
    docsPath: '/mcp',
    authenticated: Boolean(auth),
    toolsCount: MCP_TOOLS.length,
  });
}
