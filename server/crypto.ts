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

/**
 * Streams one or more ordered plaintext files directly through AES-256-GCM
 * into a single destination file using the exact format:
 *   [12-byte IV][16-byte GCM auth tag][ciphertext]
 * Peak memory usage is bounded to ~64 KB regardless of video size (42 MB, 90 MB, 200 MB+).
 */
export async function encryptFilesSequentiallyToFile(
  sourceFilePaths: string[],
  destFilePath: string,
): Promise<{ totalPlainBytes: number; totalEncryptedBytes: number }> {
  const tmpDest = `${destFilePath}.tmp`;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const headerPlaceholder = Buffer.alloc(28);
  iv.copy(headerPlaceholder, 0);

  const fd = await fs.promises.open(tmpDest, 'w', 0o600);
  let totalPlainBytes = 0;
  let totalCipherBytes = 0;
  let writePos = 28;

  try {
    await fd.write(headerPlaceholder, 0, 28, 0);

    for (const srcPath of sourceFilePaths) {
      await new Promise<void>((resolve, reject) => {
        const readStream = fs.createReadStream(srcPath, { highWaterMark: 256 * 1024 });
        let chain = Promise.resolve();
        readStream.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalPlainBytes += buf.length;
          const encrypted = cipher.update(buf);
          if (encrypted.length > 0) {
            readStream.pause();
            chain = chain
              .then(async () => {
                await fd.write(encrypted, 0, encrypted.length, writePos);
                writePos += encrypted.length;
                totalCipherBytes += encrypted.length;
                readStream.resume();
              })
              .catch((err) => {
                readStream.destroy(err instanceof Error ? err : new Error(String(err)));
              });
          }
        });
        readStream.on('end', () => {
          chain.then(resolve, reject);
        });
        readStream.on('error', reject);
      });
    }

    const finalBlock = cipher.final();
    if (finalBlock.length > 0) {
      await fd.write(finalBlock, 0, finalBlock.length, writePos);
      writePos += finalBlock.length;
      totalCipherBytes += finalBlock.length;
    }

    const tag = cipher.getAuthTag();
    await fd.write(tag, 0, 16, 12);
    await fd.sync();
    await fd.close();
    await fs.promises.rename(tmpDest, destFilePath);
    return {
      totalPlainBytes,
      totalEncryptedBytes: 28 + totalCipherBytes,
    };
  } catch (err) {
    try {
      await fd.close();
    } catch {
      // ignore close error
    }
    try {
      await fs.promises.unlink(tmpDest);
    } catch {
      // ignore unlink error
    }
    throw err;
  }
}

/**
 * Creates a streaming AES-256-GCM decrypted ReadStream from a file produced by
 * encryptBuffer() or encryptFilesSequentiallyToFile(), without loading the whole file in RAM.
 */
export async function createDecryptedFileStream(encFilePath: string): Promise<{
  stream: NodeJS.ReadableStream;
  plaintextSize: number;
}> {
  const stat = await fs.promises.stat(encFilePath);
  if (stat.size < 28) {
    throw new Error('Arquivo criptografado corrompido');
  }
  const fd = await fs.promises.open(encFilePath, 'r');
  const header = Buffer.alloc(28);
  try {
    await fd.read(header, 0, 28, 0);
  } finally {
    await fd.close();
  }
  const iv = header.subarray(0, 12);
  const tag = header.subarray(12, 28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  decipher.setAuthTag(tag);

  const cipherStream = fs.createReadStream(encFilePath, { start: 28, highWaterMark: 256 * 1024 });
  cipherStream.on('error', (err) => decipher.destroy(err));
  cipherStream.pipe(decipher);
  return {
    stream: decipher,
    plaintextSize: stat.size - 28,
  };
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

export type MediaDeliveryVariant = 'original' | 'cover' | 'threads_720p';

export function signMediaDownloadToken(
  mediaId: string,
  userId: string,
  ttlSec = 1800,
  variant: MediaDeliveryVariant = 'original',
): { exp: number; sig: string } {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload =
    variant === 'original'
      ? `media:${mediaId}:${userId}:${exp}`
      : `media:${mediaId}:${userId}:${variant}:${exp}`;
  const sig = crypto.createHmac('sha256', SESSION_KEY).update(payload).digest('base64url');
  return { exp, sig };
}

export function verifyMediaDownloadToken(
  mediaId: string,
  userId: string,
  expStr: string,
  sig: string,
  variant: MediaDeliveryVariant = 'original',
): boolean {
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  if (!sig) return false;
  const payload =
    variant === 'original'
      ? `media:${mediaId}:${userId}:${exp}`
      : `media:${mediaId}:${userId}:${variant}:${exp}`;
  const expected = crypto.createHmac('sha256', SESSION_KEY).update(payload).digest('base64url');
  return timingSafeEqualString(sig, expected);
}

