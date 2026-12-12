import { cookies, headers } from 'next/headers';

export const STAFF_ROLES = ['admin', 'super_admin', 'instructor'] as const;
export const APP_SESSION_COOKIE = 'jp_app_session';
export const STEP_UP_COOKIE = 'jp_step_up';
export const REMEMBER_COOKIE = 'jp_remember_me';

export function isStaffRole(role: string | null | undefined): boolean {
  return !!role && (STAFF_ROLES as readonly string[]).includes(role);
}
export function mfaRequiredForRole(role: string | null | undefined): boolean {
  if (!isStaffRole(role)) return false;
  const raw = process.env.MFA_REQUIRED_ROLES?.trim().toLowerCase();
  if (!raw) return true; // unset/empty: fail safe, MFA for all staff
  if (raw === 'none') return false; // explicit opt-out only
  const roles = raw.split(',').map((s) => s.trim()).filter((s) => (STAFF_ROLES as readonly string[]).includes(s));
  if (!roles.length) return true; // typo'd env must not silently disable MFA
  return roles.includes(role as string);
}
export function turnstileConfig() {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || '';
  const secretConfigured = !!process.env.TURNSTILE_SECRET_KEY?.trim();
  const required =
    process.env.TURNSTILE_REQUIRED === 'true' ||
    (process.env.NODE_ENV === 'production' && process.env.TURNSTILE_REQUIRED !== 'false');
  return { siteKey, secretConfigured, required, configured: !!siteKey && secretConfigured };
}
/** Returns an error string when Turnstile must block the request. Token is
 * passed to Supabase Auth (captchaToken) which performs siteverify when Bot
 * Protection is enabled in the dashboard; verifying here too would consume
 * the single-use token. Fail closed in production when required but keys or
 * token are missing. */
export function turnstileGate(token: unknown): string | null {
  const cfg = turnstileConfig();
  if (!cfg.required) return null;
  if (!cfg.configured) return 'Sign-in protection is not configured. Please contact support.';
  if (typeof token !== 'string' || token.length < 10) return 'Please complete the security check and try again.';
  return null;
}

function b64url(bytes: Uint8Array): string {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
async function hmac(data: string): Promise<string> {
  const secret = process.env.SECURITY_COOKIE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error('SECURITY_COOKIE_SECRET is not configured');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return b64url(new Uint8Array(sig));
}
export async function signPayload(payload: Record<string, unknown>): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  return `${body}.${await hmac(body)}`;
}
export async function verifyPayload<T>(token: string | undefined | null): Promise<T | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expected = await hmac(body).catch(() => '');
  if (!expected || expected.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  try { return JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as T; } catch { return null; }
}

export interface AppSessionPayload { sid: string; uid: string; iat: number; last: number; remember: boolean; role: string }
export function sessionLimits(role: string, remember: boolean) {
  const staff = isStaffRole(role);
  return {
    idleMs: (staff ? 30 : remember ? 7 * 24 * 60 : 12 * 60) * 60_000,
    absoluteMs: (staff ? 12 * 60 : remember ? 30 * 24 * 60 : 24 * 60) * 60_000,
  };
}
export async function setAppSessionCookie(p: AppSessionPayload) {
  const store = await cookies();
  const { absoluteMs } = sessionLimits(p.role, p.remember);
  store.set(APP_SESSION_COOKIE, await signPayload({ ...p }), {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/',
    ...(p.remember ? { maxAge: Math.floor(absoluteMs / 1000) } : {}),
  });
  store.set(REMEMBER_COOKIE, p.remember ? '1' : '0', {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/',
    ...(p.remember ? { maxAge: Math.floor(absoluteMs / 1000) } : {}),
  });
}
export async function clearSecurityCookies() {
  const store = await cookies();
  for (const name of [APP_SESSION_COOKIE, STEP_UP_COOKIE, REMEMBER_COOKIE]) {
    store.set(name, '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 });
  }
}
export async function setStepUpCookie(uid: string) {
  const store = await cookies();
  store.set(STEP_UP_COOKIE, await signPayload({ uid, exp: Date.now() + 10 * 60_000 }), {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: 600,
  });
}
export async function hasFreshStepUp(uid: string): Promise<boolean> {
  const store = await cookies();
  const p = await verifyPayload<{ uid: string; exp: number }>(store.get(STEP_UP_COOKIE)?.value);
  return !!p && p.uid === uid && p.exp > Date.now();
}
export async function requireStepUp(uid: string): Promise<void> {
  if (!(await hasFreshStepUp(uid))) {
    throw new Error('Step-up verification required. Open /mfa/step-up, verify, then retry this action.');
  }
}
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
export async function requestMeta() {
  const h = await headers().catch(() => null);
  return {
    ip: h?.get('x-forwarded-for')?.split(',')[0]?.trim() || h?.get('x-real-ip') || null,
    userAgent: h?.get('user-agent')?.slice(0, 500) || null,
  };
}
