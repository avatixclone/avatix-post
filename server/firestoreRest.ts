import { getFirebaseConfig } from './firebaseAuth.ts';
import type { FirestoreFlowMetric, FirestoreUsageSnapshot } from '../src/types.ts';

type FsValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FsValue[] } }
  | { mapValue: { fields?: Record<string, FsValue> } };

interface FsDocument {
  name?: string;
  fields?: Record<string, FsValue>;
  createTime?: string;
  updateTime?: string;
}

function encodeValue(val: unknown): FsValue | undefined {
  if (val === undefined) return undefined;
  if (val === null) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (val instanceof Date) {
    return { timestampValue: val.toISOString() };
  }
  if (Array.isArray(val)) {
    const values: FsValue[] = [];
    for (const item of val) {
      const encoded = encodeValue(item);
      if (encoded !== undefined) values.push(encoded);
    }
    return { arrayValue: { values } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FsValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const encoded = encodeValue(v);
      if (encoded !== undefined) fields[k] = encoded;
    }
    return { mapValue: { fields } };
  }
  return undefined;
}

function encodeFields(obj: Record<string, unknown>): Record<string, FsValue> {
  const fields: Record<string, FsValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    const encoded = encodeValue(v);
    if (encoded !== undefined) fields[k] = encoded;
  }
  return fields;
}

function decodeValue(val: FsValue | undefined): unknown {
  if (!val) return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return val.doubleValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return undefined;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map((item) => decodeValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      const decoded = decodeValue(v);
      if (decoded !== undefined) out[k] = decoded;
    }
    return out;
  }
  return undefined;
}

function decodeDocument<T>(doc: FsDocument): T | null {
  if (!doc.fields) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    const decoded = decodeValue(v);
    if (decoded !== undefined) out[k] = decoded;
  }
  return out as T;
}

function getEndpoints() {
  const cfg = getFirebaseConfig();
  if (!cfg) {
    throw new Error('Firebase não configurado.');
  }
  const dbId = cfg.firestoreDatabaseId || '(default)';
  const docPrefix = `projects/${cfg.projectId}/databases/${dbId}/documents`;
  const baseUrl = `https://firestore.googleapis.com/v1/${docPrefix}`;
  const commitUrl = `${baseUrl}:commit`;
  const storageBucket = cfg.storageBucket || `${cfg.projectId}.firebasestorage.app`;
  return { cfg, docPrefix, baseUrl, commitUrl, storageBucket };
}

export class FirestoreQuotaError extends Error {
  status = 429;
  code = 'FIRESTORE_QUOTA_EXCEEDED';
  constructor(message?: string) {
    super(
      message ||
        'Cota ou limite temporário do Firestore atingido. Exibindo dados em cache local; tente novamente em instantes.',
    );
    this.name = 'FirestoreQuotaError';
  }
}

const USD_PER_100K_READS = 0.06;
const USD_PER_100K_WRITES = 0.18;
const USD_PER_100K_DELETES = 0.02;
const USD_TO_BRL_ESTIMATE = 5.8;

interface DailyMeterState {
  dateKey: string;
  reads: number;
  writes: number;
  deletes: number;
  errors429: number;
  cacheHits: number;
  cacheMisses: number;
  last429At?: string;
  flows: Record<string, FirestoreFlowMetric>;
}

function todayKeySaoPaulo(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

let meter: DailyMeterState = {
  dateKey: todayKeySaoPaulo(),
  reads: 0,
  writes: 0,
  deletes: 0,
  errors429: 0,
  cacheHits: 0,
  cacheMisses: 0,
  flows: {},
};

function ensureCurrentDayMeter(): DailyMeterState {
  const key = todayKeySaoPaulo();
  if (meter.dateKey !== key) {
    meter = {
      dateKey: key,
      reads: 0,
      writes: 0,
      deletes: 0,
      errors429: 0,
      cacheHits: 0,
      cacheMisses: 0,
      flows: {},
    };
  }
  return meter;
}

export function recordFirestoreMetric(
  op: 'read' | 'write' | 'delete' | '429' | 'cache_hit' | 'cache_miss',
  flow = 'other',
  count = 1,
): void {
  const m = ensureCurrentDayMeter();
  const safeCount = Math.max(0, Math.round(count));
  if (op === 'cache_hit') {
    m.cacheHits += safeCount;
    return;
  }
  if (op === 'cache_miss') {
    m.cacheMisses += safeCount;
    return;
  }
  if (!m.flows[flow]) {
    m.flows[flow] = { flow, reads: 0, writes: 0, deletes: 0, errors429: 0 };
  }
  if (op === 'read') {
    m.reads += safeCount;
    m.flows[flow].reads += safeCount;
  } else if (op === 'write') {
    m.writes += safeCount;
    m.flows[flow].writes += safeCount;
  } else if (op === 'delete') {
    m.deletes += safeCount;
    m.flows[flow].deletes += safeCount;
  } else if (op === '429') {
    m.errors429 += safeCount;
    m.flows[flow].errors429 += safeCount;
    m.last429At = new Date().toISOString();
  }
}

export function getFirestoreUsageSnapshot(
  alertDailyReadsThreshold = 2000,
  alertDailyWritesThreshold = 1000,
): FirestoreUsageSnapshot {
  const m = ensureCurrentDayMeter();
  const estimatedCostUsd =
    (m.reads / 100_000) * USD_PER_100K_READS +
    (m.writes / 100_000) * USD_PER_100K_WRITES +
    (m.deletes / 100_000) * USD_PER_100K_DELETES;
  const estimatedCostBrl = estimatedCostUsd * USD_TO_BRL_ESTIMATE;
  const readsExceeded = m.reads >= alertDailyReadsThreshold;
  const writesExceeded = m.writes >= alertDailyWritesThreshold;
  const alertTriggered = readsExceeded || writesExceeded || m.errors429 > 0;
  let alertMessage: string | undefined;
  if (m.errors429 > 0) {
    alertMessage = `Foram detectados ${m.errors429} erro(s) 429/cota hoje. Cache local ativo com recuo automático.`;
  } else if (readsExceeded || writesExceeded) {
    alertMessage = `Consumo diário acima do alerta configurado (${m.reads}/${alertDailyReadsThreshold} leituras, ${m.writes}/${alertDailyWritesThreshold} gravações).`;
  }
  return {
    dateKey: m.dateKey,
    reads: m.reads,
    writes: m.writes,
    deletes: m.deletes,
    errors429: m.errors429,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(4)),
    estimatedCostBrl: Number(estimatedCostBrl.toFixed(4)),
    alertDailyReadsThreshold,
    alertDailyWritesThreshold,
    alertTriggered,
    alertMessage,
    cacheHits: m.cacheHits,
    cacheMisses: m.cacheMisses,
    last429At: m.last429At,
    flows: Object.values(m.flows).sort((a, b) => b.reads + b.writes - (a.reads + a.writes)),
  };
}

export function resetFirestoreMeterForTest(): void {
  meter = {
    dateKey: todayKeySaoPaulo(),
    reads: 0,
    writes: 0,
    deletes: 0,
    errors429: 0,
    cacheHits: 0,
    cacheMisses: 0,
    flows: {},
  };
}

function isQuotaErrorResponse(status: number, bodyText: string): boolean {
  if (status === 429) return true;
  const lower = bodyText.toLowerCase();
  return (
    lower.includes('resource_exhausted') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('quota exceeded')
  );
}

async function fetchWithQuotaBackoff(
  url: string,
  init: RequestInit,
  flow: string,
): Promise<Response> {
  const delays = [600, 1500];
  let lastRes: Response | null = null;
  let lastTxt = '';
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    const res = await fetch(url, init);
    if (res.ok || res.status === 404) return res;
    const txt = await res.clone().text().catch(() => '');
    lastRes = res;
    lastTxt = txt;
    if (isQuotaErrorResponse(res.status, txt)) {
      recordFirestoreMetric('429', flow, 1);
      if (attempt < delays.length) {
        await new Promise((r) => setTimeout(r, delays[attempt]));
        continue;
      }
      throw new FirestoreQuotaError(
        'Cota ou limite temporário do Firestore atingido (429). Exibindo dados em cache local; tente novamente em instantes.',
      );
    }
    return res;
  }
  if (lastRes && isQuotaErrorResponse(lastRes.status, lastTxt)) {
    throw new FirestoreQuotaError();
  }
  return lastRes!;
}

export async function fsGetDoc<T>(idToken: string, docPath: string, flow = 'doc_get'): Promise<T | null> {
  const { baseUrl } = getEndpoints();
  const clean = docPath.replace(/^\/+/, '');
  const res = await fetchWithQuotaBackoff(
    `${baseUrl}/${clean}`,
    { headers: { Authorization: `Bearer ${idToken}` } },
    flow,
  );
  recordFirestoreMetric('read', flow, 1);
  if (res.status === 404) return null;
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firestore GET ${clean} falhou (${res.status}): ${txt.slice(0, 200)}`);
  }
  const doc = (await res.json()) as FsDocument;
  return decodeDocument<T>(doc);
}

export async function fsListCollection<T>(
  idToken: string,
  collectionPath: string,
  pageSize = 200,
  flow = 'collection_list',
): Promise<T[]> {
  const { baseUrl } = getEndpoints();
  const clean = collectionPath.replace(/^\/+/, '');
  const parts = clean.split('/').filter(Boolean);
  const collectionId = parts.pop();
  if (!collectionId) return [];

  const parentPath = parts.join('/');
  const queryUrl = parentPath ? `${baseUrl}/${parentPath}:runQuery` : `${baseUrl}:runQuery`;

  const structuredQuery: Record<string, unknown> = {
    from: [{ collectionId }],
    limit: pageSize,
  };

  if (parts[0] === 'users' && parts[1]) {
    structuredQuery.where = {
      fieldFilter: {
        field: { fieldPath: 'userId' },
        op: 'EQUAL',
        value: { stringValue: parts[1] },
      },
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }

  const res = await fetchWithQuotaBackoff(
    queryUrl,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ structuredQuery }),
    },
    flow,
  );

  if (res.status === 404) {
    recordFirestoreMetric('read', flow, 1);
    return [];
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firestore QUERY ${clean} falhou (${res.status}): ${txt.slice(0, 240)}`);
  }

  const rows = (await res.json()) as Array<{ document?: FsDocument }>;
  const out: T[] = [];
  for (const row of rows) {
    if (!row.document) continue;
    const parsed = decodeDocument<T>(row.document);
    if (parsed) out.push(parsed);
  }
  // Firestore bills at least 1 read for empty query, otherwise 1 read per returned document
  recordFirestoreMetric('read', flow, Math.max(1, out.length));
  return out;
}

export async function fsCreateDoc(
  idToken: string,
  docPath: string,
  data: Record<string, unknown>,
  serverTimeFields: Array<'createdAt' | 'updatedAt'> = ['createdAt', 'updatedAt'],
  flow = 'doc_write',
): Promise<void> {
  const { docPrefix, commitUrl } = getEndpoints();
  const clean = docPath.replace(/^\/+/, '');
  const payload = { ...data };
  for (const tf of serverTimeFields) {
    delete payload[tf];
  }
  const write = {
    update: {
      name: `${docPrefix}/${clean}`,
      fields: encodeFields(payload),
    },
    currentDocument: { exists: false },
    updateTransforms: serverTimeFields.map((fieldPath) => ({
      fieldPath,
      setToServerValue: 'REQUEST_TIME',
    })),
  };

  const res = await fetchWithQuotaBackoff(
    commitUrl,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes: [write] }),
    },
    flow,
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firestore CREATE ${clean} falhou (${res.status}): ${txt.slice(0, 300)}`);
  }
  recordFirestoreMetric('write', flow, 1);
}

export async function fsUpdateDoc(
  idToken: string,
  docPath: string,
  fieldsData: Record<string, unknown>,
  includeUpdatedAt = true,
  flow = 'doc_write',
): Promise<void> {
  const { docPrefix, commitUrl } = getEndpoints();
  const clean = docPath.replace(/^\/+/, '');
  const payload = { ...fieldsData };
  delete payload.createdAt;
  delete payload.updatedAt;

  const fieldPaths = Object.keys(payload).filter((k) => payload[k] !== undefined);
  if (fieldPaths.length === 0 && !includeUpdatedAt) return;
  const write: Record<string, unknown> = {
    update: {
      name: `${docPrefix}/${clean}`,
      fields: encodeFields(payload),
    },
    ...(fieldPaths.length > 0 ? { updateMask: { fieldPaths } } : {}),
    currentDocument: { exists: true },
  };
  if (includeUpdatedAt) {
    write.updateTransforms = [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }];
  }

  const res = await fetchWithQuotaBackoff(
    commitUrl,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes: [write] }),
    },
    flow,
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firestore UPDATE ${clean} falhou (${res.status}): ${txt.slice(0, 300)}`);
  }
  recordFirestoreMetric('write', flow, 1);
}

export async function fsDeleteDoc(idToken: string, docPath: string, flow = 'doc_delete'): Promise<void> {
  const { baseUrl } = getEndpoints();
  const clean = docPath.replace(/^\/+/, '');
  const res = await fetchWithQuotaBackoff(
    `${baseUrl}/${clean}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${idToken}` },
    },
    flow,
  );
  if (res.status === 404) return;
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firestore DELETE ${clean} falhou (${res.status}): ${txt.slice(0, 200)}`);
  }
  recordFirestoreMetric('delete', flow, 1);
}

export async function storageUploadEncrypted(
  idToken: string,
  objectPath: string,
  encryptedBytes: Buffer,
): Promise<boolean> {
  try {
    const { storageBucket } = getEndpoints();
    const cleanPath = objectPath.replace(/^\/+/, '');
    const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket)}/o?name=${encodeURIComponent(cleanPath)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Firebase ${idToken}`,
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(encryptedBytes),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function storageUploadEncryptedStream(
  idToken: string,
  objectPath: string,
  filePath: string,
): Promise<boolean> {
  try {
    const fsModule = await import('node:fs');
    const stat = await fsModule.promises.stat(filePath);
    if (!stat.isFile() || stat.size === 0) return false;
    const { storageBucket } = getEndpoints();
    const cleanPath = objectPath.replace(/^\/+/, '');
    const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket)}/o?name=${encodeURIComponent(cleanPath)}`;
    const nodeStream = fsModule.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Firebase ${idToken}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(stat.size),
        },
        body: nodeStream as unknown as BodyInit,
        signal: controller.signal,
        // Required by Node/undici for streaming request bodies
        duplex: 'half',
      } as RequestInit);
      return res.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

export async function storageDownloadEncrypted(
  idToken: string,
  objectPath: string,
): Promise<Buffer | null> {
  try {
    const { storageBucket } = getEndpoints();
    const cleanPath = objectPath.replace(/^\/+/, '');
    const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket)}/o/${encodeURIComponent(cleanPath)}?alt=media`;
    const res = await fetch(url, {
      headers: { Authorization: `Firebase ${idToken}` },
    });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

export async function storageDeleteObject(
  idToken: string,
  objectPath: string,
): Promise<void> {
  try {
    const { storageBucket } = getEndpoints();
    const cleanPath = objectPath.replace(/^\/+/, '');
    const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket)}/o/${encodeURIComponent(cleanPath)}`;
    await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Firebase ${idToken}` },
    });
  } catch {
    // ignore cleanup failure
  }
}
