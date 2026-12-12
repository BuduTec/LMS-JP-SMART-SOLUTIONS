import { createAdminClient } from '@/lib/supabase/server';
import { normalizeIpAddress } from '@/lib/audit';
import { requestMeta, sessionLimits, setAppSessionCookie, sha256Hex, type AppSessionPayload } from '@/lib/security';

export async function startAppSession(uid: string, role: string, remember: boolean): Promise<AppSessionPayload> {
  const now = Date.now();
  const payload: AppSessionPayload = { sid: crypto.randomUUID(), uid, iat: now, last: now, remember, role };
  await setAppSessionCookie(payload);
  try {
    const admin = await createAdminClient();
    const meta = await requestMeta();
    const { absoluteMs } = sessionLimits(role, remember);
    const { error } = await admin.from('app_sessions' as never).insert({
      id_hash: await sha256Hex(payload.sid), user_id: uid, role, remember_me: remember,
      ip_address: normalizeIpAddress(meta.ip), user_agent: meta.userAgent,
      expires_at: new Date(now + absoluteMs).toISOString(), last_seen_at: new Date(now).toISOString(),
    } as never);
    if (error) console.error('[security] app_sessions insert failed (migration applied?)', error.code);
  } catch (e) { console.error('[security] app session registry unavailable', e instanceof Error ? e.message : 'unknown'); }
  return payload;
}
export async function revokeAppSession(sid: string | undefined, uid?: string) {
  if (!sid) return;
  try {
    const admin = await createAdminClient();
    let q = admin.from('app_sessions' as never).update({ revoked_at: new Date().toISOString() } as never).eq('id_hash', await sha256Hex(sid));
    if (uid) q = q.eq('user_id', uid);
    await q;
  } catch { /* cookie cleared by caller regardless */ }
}
export async function isAppSessionRevoked(sid: string): Promise<boolean> {
  try {
    const admin = await createAdminClient();
    const { data, error } = await admin.from('app_sessions' as never).select('revoked_at,expires_at').eq('id_hash', await sha256Hex(sid)).maybeSingle();
    if (error || !data) return false; // pre-migration / legacy session: cookie policy still applies
    const row = data as unknown as { revoked_at: string | null; expires_at: string };
    return !!row.revoked_at || new Date(row.expires_at).getTime() <= Date.now();
  } catch { return false; }
}
