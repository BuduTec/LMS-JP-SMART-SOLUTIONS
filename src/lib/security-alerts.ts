import { sendSecurityAlertEmail } from '@/lib/email';
import { writeAuditLog } from '@/lib/audit';

/** Deduped (15-min bucket per kind+actor) security alert to academy inbox.
 * Never include passwords, codes, tokens or full PII in title/detail. */
export async function securityAlert(kind: string, title: string, detail: string, actorId?: string | null, actorRole?: string | null) {
  const bucket = Math.floor(Date.now() / (15 * 60_000));
  const eventKey = `security-alert:${kind}:${actorId || 'anon'}:${bucket}`;
  try {
    await sendSecurityAlertEmail({ title, detail }, { userId: actorId ?? null, eventKey });
    await writeAuditLog(actorId ?? null, 'security.alert', 'security', kind, { title }, { outcome: 'success', actorRole: actorRole ?? undefined });
  } catch (e) { console.error('[security] alert failed', e instanceof Error ? e.message : 'unknown'); }
}
