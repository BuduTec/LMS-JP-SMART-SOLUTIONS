import { headers } from 'next/headers';
import { createAdminClient } from '@/lib/supabase/server';
import type { Json } from '@/types/database';

/**
 * Fixed taxonomy of administrative & operational audit events (Batch 8).
 */
export const AUDIT_EVENT_ACTIONS = [
  'auth.login',
  'auth.logout',
  'auth.signup',
  'auth.password_reset_requested',
  'auth.password_updated',
  'auth.oauth_callback',
  'auth.email_confirmed',
  'auth.mfa_enrolled',
  'auth.mfa_verified',
  'auth.mfa_failed',
  'auth.mfa_unenrolled',
  'auth.step_up_verified',
  'auth.session_revoked',
  'security.alert',
  'data.exported',
  'create_course',
  'course.updated',
  'course.published',
  'course.unpublished',
  'course.deleted',
  'enrolment.granted',
  'enrolment.reactivated',
  'enrolment.revoked',
  'user.deactivated',
  'user.reactivated',
  'user.role_updated',
  'user.profile_updated',
  'user.password_reset_sent',
  'user.verification_resent',
  'staff.invited',
  'course.instructor_assigned',
  'assessment.attempt_reset',
  'payment.refund_initiated',
  'payment.refund_failed',
  'payment.receipt_resent',
  'certificate.revoked',
  'certificate.reissued',
  'certificate.issued_admin',
  'export.csv',
  'discount.created',
  'discount.toggled',
  'discount.deleted',
  'update_platform_settings',
  'category.created',
  'contact.status_updated',
  'contact.replied',
  'bulk.enrolled',
  'bulk.notified',
  'bulk.users_imported',
  'broadcast.draft_saved',
  'broadcast.test_sent',
  'broadcast.live_send_blocked',
  'assignment.created',
  'assignment.graded',
  'blog_post_saved',
  'blog_post_deleted',
  'blog_preview_created',
  'blog_post_transitioned',
  'blog_post_cloned',
  'blog_post_trashed',
  'blog_post_restored',
  'blog_post_exported',
  'blog_posts_promoted',
] as const;

/**
 * Existing community & announcement audit actions kept for backwards compatibility
 * with callers in src/actions/community.ts and src/actions/announcements.ts.
 */
export const LEGACY_AUDIT_ACTIONS = [
  'moderate_delete_post',
  'moderate_restore_post',
  'moderate_delete_reply',
  'moderate_restore_reply',
  'moderate_mark_answered',
  'moderate_reopen_post',
  'moderate_pin_post',
  'moderate_unpin_post',
  'moderate_lock_post',
  'moderate_unlock_post',
  'add_community_manager',
  'remove_community_manager',
  'resolve_community_report',
  'publish_announcement',
  'edit_announcement',
  'unpublish_announcement',
  'archive_announcement',
  'unarchive_announcement',
  'delete_announcement',
  'revoke_enrolment',
] as const;

export const ALL_AUDIT_ACTIONS = [
  ...AUDIT_EVENT_ACTIONS,
  ...LEGACY_AUDIT_ACTIONS,
] as const;

export type AuditEventAction = (typeof AUDIT_EVENT_ACTIONS)[number];
export type LegacyAuditAction = (typeof LEGACY_AUDIT_ACTIONS)[number];
export type AuditAction = AuditEventAction | LegacyAuditAction;
export type AuditOutcome = 'success' | 'failure' | 'denied';

export interface WriteAuditLogOptions {
  outcome?: AuditOutcome;
  actorRole?: string | null;
  requestId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

const AUDIT_ACTION_SET = new Set<string>(ALL_AUDIT_ACTIONS);
const AUDIT_OUTCOME_SET = new Set<string>(['success', 'failure', 'denied']);

export function isKnownAuditAction(action: string): action is AuditAction {
  return AUDIT_ACTION_SET.has(action);
}

const SENSITIVE_KEY_FRAGMENTS = [
  'password',
  'passwd',
  'passcode',
  'token',
  'secret',
  'key',
  'authorization',
  'authentication',
  'cookie',
  'card',
  'cvv',
  'otp',
  'pin',
  'credential',
  'session',
  'jwt',
  'bearer',
  'signature',
  'private',
] as const;

const REDACTED_VALUE = '[REDACTED]';
const MAX_DEPTH = 6;
const MAX_KEYS = 50;
const MAX_ARRAY_ITEMS = 50;
const MAX_STRING_LENGTH = 1000;
const MAX_DETAILS_BYTES = 16 * 1024; // 16 KB

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_KEY_FRAGMENTS.some((fragment) => lower.includes(fragment));
}

function truncateString(value: string): string {
  if (value.length <= MAX_STRING_LENGTH) return value;
  return `${value.slice(0, MAX_STRING_LENGTH)}...[truncated]`;
}

function sanitizeAuditValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>
): Json | undefined {
  if (value === null || value === undefined) return null;

  if (typeof value === 'string') {
    return truncateString(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }

  if (typeof value !== 'object') {
    return truncateString(String(value));
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  if (depth >= MAX_DEPTH) {
    return '[MAX_DEPTH]';
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const slice = value.slice(0, MAX_ARRAY_ITEMS);
      const items: Json[] = [];
      for (const item of slice) {
        const sanitized = sanitizeAuditValue(item, depth + 1, seen);
        items.push(sanitized === undefined ? null : sanitized);
      }
      if (value.length > MAX_ARRAY_ITEMS) {
        items.push(`... (+${value.length - MAX_ARRAY_ITEMS} more)`);
      }
      return items;
    }

    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, Json | undefined> = {};
    let count = 0;

    for (const [key, entryVal] of entries) {
      if (count >= MAX_KEYS) {
        out._truncated_keys = entries.length - MAX_KEYS;
        break;
      }
      if (isSensitiveKey(key)) {
        out[key] = REDACTED_VALUE;
      } else {
        const sanitized = sanitizeAuditValue(entryVal, depth + 1, seen);
        if (sanitized !== undefined) {
          out[key] = sanitized;
        }
      }
      count += 1;
    }

    return out;
  } finally {
    seen.delete(value);
  }
}

export function sanitizeAuditDetails(
  details?: Record<string, unknown> | null
): Json | null {
  if (!details || typeof details !== 'object') return null;

  const sanitized = sanitizeAuditValue(details, 0, new WeakSet());
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) {
    return null;
  }

  try {
    const serialized = JSON.stringify(sanitized);
    const bytes = new TextEncoder().encode(serialized).length;
    if (bytes <= MAX_DETAILS_BYTES) {
      return sanitized;
    }
    return {
      _truncated: true,
      _original_bytes: bytes,
      preview: serialized.slice(0, 2000),
    };
  } catch {
    return { _truncated: true, reason: 'unserializable_details' };
  }
}

function isValidIpv4(candidate: string): boolean {
  const parts = candidate.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number(part);
    return num >= 0 && num <= 255;
  });
}

function isValidIpv6(candidate: string): boolean {
  if (!candidate.includes(':') || candidate.length > 45) return false;
  // IPv4-mapped/embedded form e.g. ::ffff:1.2.3.4
  const v4Tail = candidate.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4Tail) {
    return isValidIpv4(v4Tail[2]) && isValidIpv6(`${v4Tail[1]}0:0`);
  }
  if (!/^[0-9a-fA-F:]+$/.test(candidate)) return false;
  const doubleColonCount = candidate.split('::').length - 1;
  if (doubleColonCount > 1) return false;
  if (doubleColonCount === 0) {
    const groups = candidate.split(':');
    return groups.length === 8 && groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
  }
  const [left, right] = candidate.split('::');
  const leftGroups = left === '' ? [] : left.split(':');
  const rightGroups = right === '' ? [] : right.split(':');
  if (leftGroups.length + rightGroups.length > 7) return false;
  return [...leftGroups, ...rightGroups].every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
}

export function normalizeIpAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const firstHop = raw.split(',')[0]?.trim();
  if (!firstHop) return null;

  // Handle [IPv6]:port
  if (firstHop.startsWith('[')) {
    const closingIdx = firstHop.indexOf(']');
    if (closingIdx > 1) {
      const inner = firstHop.slice(1, closingIdx);
      return isValidIpv6(inner) ? inner : null;
    }
    return null;
  }

  if (isValidIpv4(firstHop)) return firstHop;

  // Handle IPv4:port
  const colonIdx = firstHop.indexOf(':');
  if (colonIdx > 0 && firstHop.indexOf(':', colonIdx + 1) === -1) {
    const hostPart = firstHop.slice(0, colonIdx);
    const portPart = firstHop.slice(colonIdx + 1);
    if (/^\d{1,5}$/.test(portPart) && isValidIpv4(hostPart)) {
      return hostPart;
    }
  }

  if (isValidIpv6(firstHop)) return firstHop;
  return null;
}

async function readRequestMetadata(
  options?: WriteAuditLogOptions
): Promise<{
  requestId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}> {
  let requestId = options?.requestId?.trim().slice(0, 128) || null;
  let ipAddress =
    options?.ip !== undefined ? normalizeIpAddress(options.ip) : null;
  let userAgent = options?.userAgent?.trim().slice(0, 512) || null;

  const needsHeaderLookup =
    options?.requestId === undefined ||
    options?.ip === undefined ||
    options?.userAgent === undefined;

  if (!needsHeaderLookup) {
    return { requestId, ipAddress, userAgent };
  }

  try {
    const headerList = await headers();
    if (options?.requestId === undefined) {
      const hdrReqId =
        headerList.get('x-request-id') || headerList.get('x-vercel-id');
      requestId = hdrReqId ? hdrReqId.trim().slice(0, 128) : null;
    }
    if (options?.ip === undefined) {
      const hdrIp =
        headerList.get('x-forwarded-for') || headerList.get('x-real-ip');
      ipAddress = normalizeIpAddress(hdrIp);
    }
    if (options?.userAgent === undefined) {
      const hdrUa = headerList.get('user-agent');
      userAgent = hdrUa ? hdrUa.trim().slice(0, 512) : null;
    }
  } catch {
    // Outside a Next.js request scope; leave missing header metadata as null.
  }

  return { requestId, ipAddress, userAgent };
}

/**
 * Internal audit-log writer (Batch 8 hardened).
 *
 * This module is NOT a server action: only server code can call it, so it
 * is not an endpoint any signed-in user can invoke. The exported
 * `createAuditLog` action in src/actions/admin.ts wraps this with a
 * role check (admin/super_admin only).
 *
 * Server-side callers inside the app (moderation, announcements) use this
 * helper DIRECTLY because their legitimate callers are checked by the
 * calling server action before reaching here.
 *
 * Best-effort by design: returns `true` on persistence, `false` on failure,
 * and logs structured error metadata without exposing secrets or raw payloads.
 */
export async function writeAuditLog(
  userId: string | null,
  action: AuditAction,
  resourceType?: string,
  resourceId?: string,
  details?: Record<string, unknown>,
  options?: WriteAuditLogOptions
): Promise<boolean> {
  const outcome: AuditOutcome =
    options?.outcome && AUDIT_OUTCOME_SET.has(options.outcome)
      ? options.outcome
      : 'success';

  if (!isKnownAuditAction(action)) {
    console.error('[audit] rejected_unknown_action', { action: String(action).slice(0, 128) });
    return false;
  }

  try {
    const adminSupabase = await createAdminClient();
    const sanitizedDetails = sanitizeAuditDetails(details);
    const { requestId, ipAddress, userAgent } = await readRequestMetadata(options);
    const actorRole = options?.actorRole?.trim().slice(0, 64) || null;

    const { error } = await adminSupabase.from('audit_logs').insert({
      user_id: userId,
      action,
      actor_role: actorRole,
      outcome,
      resource_type: resourceType ?? null,
      resource_id: resourceId ?? null,
      details: sanitizedDetails,
      ip_address: ipAddress,
      request_id: requestId,
      user_agent: userAgent,
    });

    if (!error) {
      return true;
    }

    // Graceful fallback if the Batch 8 migration has not been applied yet on a target DB.
    if (error.code === '42703' || error.code === 'PGRST204' || error.code === '22P02') {
      console.warn('[audit] schema_fallback_pre_migration', {
        action,
        outcome,
        code: error.code,
      });
      const { error: fallbackError } = await adminSupabase
        .from('audit_logs')
        .insert({
          user_id: userId,
          action,
          resource_type: resourceType ?? null,
          resource_id: resourceId ?? null,
          details: sanitizedDetails,
          ip_address: error.code === '22P02' ? null : ipAddress,
        });
      if (!fallbackError) return true;
      console.error('[audit] insert_failed', {
        action,
        outcome,
        resourceType: resourceType ?? null,
        code: fallbackError.code ?? 'unknown',
        message: fallbackError.message,
      });
      return false;
    }

    console.error('[audit] insert_failed', {
      action,
      outcome,
      resourceType: resourceType ?? null,
      code: error.code ?? 'unknown',
      message: error.message,
    });
    return false;
  } catch (err) {
    console.error('[audit] write_exception', {
      action,
      outcome,
      resourceType: resourceType ?? null,
      message: err instanceof Error ? err.message : 'Unexpected audit error',
    });
    return false;
  }
}
