import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { exec, query } from '../db/duckdbClient.ts';

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

interface SessionPayload {
  role: 'admin';
  issuedAt: number;
  expiresAt: number;
  nonce: string;
}

function hashPasscode(passcode: string, saltHex?: string): string {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasscodeHash(passcode: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(passcode, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function signToken(payload: SessionPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyBearerToken(authHeader: string | undefined): SessionPayload | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (parsed.role !== 'admin' || Date.now() > parsed.expiresAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function getAuthStatus(): Promise<{
  envConfigured: boolean;
  setupRequired: boolean;
  adminClaimed: boolean;
}> {
  const envPass = (process.env.ADMIN_PASSCODE || '').trim();
  if (envPass.length > 0) {
    return { envConfigured: true, setupRequired: false, adminClaimed: true };
  }
  const rows = await query<{ config_value: string }>(
    `SELECT config_value FROM admin_config WHERE config_key = 'admin_passcode_hash'`
  );
  const claimed = rows.length > 0 && Boolean(rows[0].config_value);
  return {
    envConfigured: false,
    setupRequired: !claimed,
    adminClaimed: claimed,
  };
}

export async function claimFirstRunAdmin(passcode: string): Promise<{ token: string; expiresAt: number }> {
  const status = await getAuthStatus();
  if (status.envConfigured || status.adminClaimed) {
    throw new Error('Admin credentials are already configured. Use Sign In instead.');
  }
  const trimmed = passcode.trim();
  if (trimmed.length < 8) {
    throw new Error('Admin passcode must be at least 8 characters long.');
  }
  const hashed = hashPasscode(trimmed);
  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
  await exec(
    `INSERT INTO admin_config (config_key, config_value, updated_at) VALUES ('admin_passcode_hash', ?, ?)`,
    [hashed, nowIso]
  );
  const issuedAt = Date.now();
  const expiresAt = issuedAt + SESSION_TTL_MS;
  const token = signToken({ role: 'admin', issuedAt, expiresAt, nonce: crypto.randomBytes(8).toString('hex') });
  return { token, expiresAt };
}

export async function loginAdmin(passcode: string): Promise<{ token: string; expiresAt: number }> {
  const trimmed = passcode.trim();
  if (!trimmed) {
    throw new Error('Passcode is required.');
  }

  const envPass = (process.env.ADMIN_PASSCODE || '').trim();
  if (envPass.length > 0) {
    const a = crypto.createHash('sha256').update(trimmed).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    if (!crypto.timingSafeEqual(a, b)) {
      throw new Error('Invalid administrator passcode.');
    }
  } else {
    const rows = await query<{ config_value: string }>(
      `SELECT config_value FROM admin_config WHERE config_key = 'admin_passcode_hash'`
    );
    if (rows.length === 0) {
      throw new Error('Administrator account has not been set up yet.');
    }
    if (!verifyPasscodeHash(trimmed, rows[0].config_value)) {
      throw new Error('Invalid administrator passcode.');
    }
  }

  const issuedAt = Date.now();
  const expiresAt = issuedAt + SESSION_TTL_MS;
  const token = signToken({ role: 'admin', issuedAt, expiresAt, nonce: crypto.randomBytes(8).toString('hex') });
  return { token, expiresAt };
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const session = verifyBearerToken(req.headers.authorization);
  if (!session) {
    res.status(401).json({
      error: 'Administrator authentication required for this operation.',
      code: 'ADMIN_AUTH_REQUIRED',
    });
    return;
  }
  next();
}
