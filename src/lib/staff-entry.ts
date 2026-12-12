/**
 * Helpers for the optional, environment-configured staff sign-in entry path
 * (`STAFF_ENTRY_PATH`).
 *
 * Security invariants:
 * - Server-only env var (`STAFF_ENTRY_PATH`, never `NEXT_PUBLIC_*`).
 * - No hardcoded fallback or secret path in source code.
 * - Fails closed (`null`) if unset, too short (<16 chars), or malformed.
 * - Uses constant-time byte comparison to avoid timing side-channels.
 */

const STAFF_SLUG_PATTERN = /^[a-zA-Z0-9_-]{16,64}$/;

const RESERVED_ROOT_SEGMENTS = new Set([
  'about',
  'admin',
  'api',
  'assessment',
  'checkout',
  'confirm',
  'contact',
  'courses',
  'error',
  'faq',
  'forgot-password',
  'instructor',
  'login',
  'maintenance',
  'opengraph-image',
  'privacy',
  'refunds',
  'register',
  'reset-password',
  'robots.txt',
  'sitemap.xml',
  'student',
  'terms',
  'verify-email',
]);

export function normalizeStaffSlugInput(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^\/+/, '');
  if (!STAFF_SLUG_PATTERN.test(trimmed)) return null;
  if (RESERVED_ROOT_SEGMENTS.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

export function getConfiguredStaffEntrySlug(): string | null {
  return normalizeStaffSlugInput(process.env.STAFF_ENTRY_PATH);
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    const aByte = i < aBytes.length ? aBytes[i] : 0;
    const bByte = i < bBytes.length ? bBytes[i] : 0;
    diff |= aByte ^ bByte;
  }
  return diff === 0;
}

export function isValidStaffEntrySlug(candidate: string | undefined | null): boolean {
  const configured = getConfiguredStaffEntrySlug();
  if (!configured || !candidate || typeof candidate !== 'string') {
    return false;
  }
  return timingSafeEqualStrings(candidate, configured);
}

export function isStaffEntryPathname(pathname: string): boolean {
  if (!pathname.startsWith('/') || pathname.indexOf('/', 1) !== -1) {
    return false;
  }
  return isValidStaffEntrySlug(pathname.slice(1));
}
