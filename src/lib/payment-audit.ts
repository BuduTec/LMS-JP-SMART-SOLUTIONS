import { createAdminClient } from '@/lib/supabase/server';

/**
 * Append-only payment audit trail (security fix, 11 Dec 2026).
 *
 * Every payment event — initiation, verification, failure, mismatch,
 * webhook receipt — is recorded in payment_audit_log with the provider,
 * reference, amount and currency. The table is admin-read-only and
 * writable only by the service role, so a student can never alter the
 * trail of their own payment.
 *
 * Best-effort by design: audit logging must never break the payment
 * flow it records, so failures are logged and swallowed.
 */
export type PaymentAuditEvent =
  | 'initiated'
  | 'verified'
  | 'verification_failed'
  | 'verification_mismatch'
  | 'webhook_received'
  | 'webhook_signature_failed'
  | 'webhook_mismatch'
  | 'webhook_fulfilled'
  | 'refund_initiated'
  | 'refunded'
  | 'refund_failed'
  | 'receipt_resent';

export async function logPaymentEvent(input: {
  event: PaymentAuditEvent;
  provider?: string;
  reference?: string | null;
  paymentId?: string | null;
  /** Amount in the provider's minor units (kobo/cents), when known. */
  amountMinor?: number | null;
  currency?: string | null;
  actorId?: string | null;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    const adminSupabase = await createAdminClient();
    const { error } = await adminSupabase.from('payment_audit_log').insert({
      payment_id: input.paymentId ?? null,
      event: input.event,
      provider: input.provider ?? null,
      reference: input.reference ?? null,
      amount_minor: input.amountMinor ?? null,
      currency: input.currency ?? null,
      actor_id: input.actorId ?? null,
      details: input.details ?? null,
    });
    if (error) console.error('Payment audit log insert failed:', error);
  } catch (err) {
    console.error('Payment audit log failed:', err);
  }
}
