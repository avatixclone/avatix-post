import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function derivePersistentFallbackSeed(): string {
  let firebaseSeed = '';
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        firestoreDatabaseId?: string;
        apiKey?: string;
      };
      firebaseSeed = `${cfg.projectId || ''}:${cfg.firestoreDatabaseId || ''}:${cfg.apiKey || ''}`;
    }
  } catch {
    // ignore
  }
  const secretSeed = [
    process.env.GOOGLE_CLIENT_SECRET?.trim() || '',
    process.env.META_APP_SECRET?.trim() || '',
    process.env.THREADS_APP_SECRET?.trim() || '',
    process.env.TIKTOK_CLIENT_SECRET?.trim() || '',
  ]
    .filter(Boolean)
    .join('|');
  return `${firebaseSeed}::${secretSeed}::avatix-post-persistent-v1`;
}

const fallbackSeed = derivePersistentFallbackSeed();

const rawSessionSecret = process.env.SESSION_SECRET?.trim();
const SESSION_KEY = rawSessionSecret
  ? crypto.createHash('sha256').update(rawSessionSecret).digest()
  : crypto.createHash('sha256').update(`session:${fallbackSeed}`).digest();

const rawEncryptionSecret = process.env.TOKEN_ENCRYPTION_KEY?.trim();
const ENCRYPTION_KEY = rawEncryptionSecret
  ? crypto.createHash('sha256').update(rawEncryptionSecret).digest()
  : crypto.createHash('sha256').update(`token:${fallbackSeed}`).digest();

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function encryptString(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptString(payload: string): string {
  const [ivB64, tagB64, dataB64] = payload.split(':');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Formato de token criptografado inválido');
  }
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    ENCRYPTION_KEY,
    Buffer.from(ivB64, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function encryptBuffer(data: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Format: [12-byte IV][16-byte GCM tag][ciphertext]
  return Buffer.concat([iv, tag, encrypted]);
}

export function decryptBuffer(payload: Buffer): Buffer {
  if (payload.length < 28) {
    throw new Error('Arquivo criptografado corrompido');
  }
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const ciphertext = payload.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export interface SessionClaims {
  uid: string;
  role: 'user' | 'admin';
  exp: number;
}

export function signSessionToken(claims: Omit<SessionClaims, 'exp'>, ttlHours = 72): string {
  const payload: SessionClaims = {
    uid: claims.uid,
    role: claims.role,
    exp: Date.now() + ttlHours * 60 * 60 * 1000,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_KEY).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): SessionClaims | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_KEY).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionClaims;
    if (!parsed.uid || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function newId(prefix = ''): string {
  const id = crypto.randomBytes(8).toString('hex');
  return prefix ? `${prefix}_${id}` : id;
}

export function hasPersistentKeys(): { session: boolean; encryption: boolean } {
  return {
    session: Boolean(rawSessionSecret),
    encryption: Boolean(rawEncryptionSecret),
  };
}

export function signMediaDownloadToken(mediaId: string, userId: string, ttlSec = 600): { exp: number; sig: string } {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `media:${mediaId}:${userId}:${exp}`;
  const sig = crypto.createHmac('sha256', SESSION_KEY).update(payload).digest('base64url');
  return { exp, sig };
}

export function verifyMediaDownloadToken(
  mediaId: string,
  userId: string,
  expStr: string,
  sig: string,
): boolean {
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  if (!sig) return false;
  const expected = crypto
    .createHmac('sha256', SESSION_KEY)
    .update(`media:${mediaId}:${userId}:${exp}`)
    .digest('base64url');
  return timingSafeEqualString(sig, expected);
}
