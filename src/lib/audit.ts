import { createAdminClient } from '@/lib/supabase/server';

/**
 * Internal audit-log writer (audit fix, 4 Dec 2026).
 *
 * This module is NOT a server action: only server code can call it, so it
 * is not an endpoint any signed-in user can invoke. The exported
 * `createAuditLog` action in src/actions/admin.ts wraps this with a
 * role check (admin/super_admin only).
 *
 * Server-side callers inside the app (moderation, announcements) use this
 * helper DIRECTLY, because their legitimate callers are not always
 * admin/super_admin — community moderators and explicitly authorised
 * course managers also write audit rows, and their permission was
 * already checked by the calling action before it gets here.
 *
 * Best-effort by design: audit logging must never break the action it
 * records, so write failures are logged and swallowed.
 */
export async function writeAuditLog(
  userId: string | null,
  action: string,
  resourceType?: string,
  resourceId?: string,
  details?: Record<string, unknown>
): Promise<void> {
  try {
    const adminSupabase = await createAdminClient();
    const { error } = await adminSupabase.from('audit_logs').insert({
      user_id: userId,
      action,
      resource_type: resourceType ?? null,
      resource_id: resourceId ?? null,
      details: details ?? null,
    });
    if (error) console.error('Audit log insert failed:', error);
  } catch (err) {
    console.error('Audit log failed:', err);
  }
}
