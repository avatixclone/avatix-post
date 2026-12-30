import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface FirebaseConfigJson {
  projectId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

let cachedConfig: FirebaseConfigJson | null = null;
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

export function getFirebaseConfig(): FirebaseConfigJson | null {
  if (cachedConfig) return cachedConfig;
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as FirebaseConfigJson;
    if (!parsed.projectId || parsed.projectId === 'remixed-project-id') return null;
    cachedConfig = parsed;
    return cachedConfig;
  } catch {
    return null;
  }
}

async function getGoogleSecureTokenCerts(): Promise<Record<string, string>> {
  if (Date.now() < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const res = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
  );
  if (!res.ok) {
    throw new Error('Não foi possível validar certificados do Firebase Auth.');
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = (await res.json()) as Record<string, string>;
  certsExpiresAt = Date.now() + Math.max(60, maxAgeSec) * 1000;
  return cachedCerts;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser | null> {
  const cfg = getFirebaseConfig();
  if (!cfg) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256' || !header.kid) return null;

    const certs = await getGoogleSecureTokenCerts();
    const certPem = certs[header.kid];
    if (!certPem) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const sigBuf = Buffer.from(sigB64, 'base64url');
    if (!verifier.verify(certPem, sigBuf)) return null;

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== cfg.projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${cfg.projectId}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;
    if (!payload.exp || payload.exp <= nowSec) return null;
    if (!payload.iat || payload.iat > nowSec + 300) return null;

    const email = String(payload.email || '').trim().toLowerCase();
    if (!email || !payload.email_verified) return null;

    return {
      uid: payload.sub,
      email,
      emailVerified: Boolean(payload.email_verified),
      name: String(payload.name || email.split('@')[0] || 'Cliente').trim().slice(0, 120),
    };
  } catch {
    return null;
  }
}
