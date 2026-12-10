import { type NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { createAdminClient } from '@/lib/supabase/server';
import { expectedPaymentAmount, minorUnitsEqual } from '@/lib/payments';
import { resolveCoursePrice, isCourseCurrency } from '@/lib/course-prices';
import { logPaymentEvent } from '@/lib/payment-audit';

export async function POST(request: NextRequest) {
  try {
    const body = await request.text();
    const signature = request.headers.get('x-paystack-signature');

    // PAYSTACK_WEBHOOK_SECRET must be set to the exact secret configured
    // in the Paystack dashboard Webhooks section (not the secret API key).
    const webhookSecret = process.env.PAYSTACK_WEBHOOK_SECRET;

    if (!webhookSecret) {
      console.error('[webhook] PAYSTACK_WEBHOOK_SECRET env var is not configured');
      return NextResponse.json({ error: 'Webhook not configured' }, { status: 500 });
    }

    if (!signature) {
      return NextResponse.json({ error: 'Missing x-paystack-signature header' }, { status: 401 });
    }

    // Verify HMAC-SHA512 — Paystack uses the secret key as the HMAC key
    const hash = crypto
      .createHmac('sha512', webhookSecret)
      .update(body)
      .digest('hex');

    // Timing-safe comparison prevents timing-based attacks
    const sigBuffer = Buffer.from(signature);
    const hashBuffer = Buffer.from(hash);
    if (
      sigBuffer.length !== hashBuffer.length ||
      !crypto.timingSafeEqual(sigBuffer, hashBuffer)
    ) {
      // Audit trail (security fix, 11 Dec 2026): a failed signature is
      // the one signal that someone is probing the webhook.
      await logPaymentEvent({ event: 'webhook_signature_failed', provider: 'paystack' });
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
    }

    const payload = JSON.parse(body);

    if (payload.event === 'charge.success') {
      const data = payload.data;
      const reference = data.reference;

      await logPaymentEvent({
        event: 'webhook_received',
        provider: 'paystack',
        reference,
        amountMinor: typeof data.amount === 'number' ? data.amount : null,
        currency: data.currency ?? null,
      });

      const supabase = await createAdminClient();

      const { data: payment } = await supabase
        .from('payments')
        .select(
          'id, status, student_id, course_id, amount, currency, discount_amount, course:courses(title, price, currency)'
        )
        .eq('payment_reference', reference)
        .maybeSingle();

      if (!payment) {
        // Unknown reference — not our transaction
        console.warn(`[webhook] No payment found for reference: ${reference}`);
        return NextResponse.json({ received: true });
      }

      // Idempotency guard: only process once
      if (payment.status === 'successful') {
        return NextResponse.json({ received: true });
      }

      // Amount + currency check (audit HIGH): the amount Paystack charged
      // must equal the course price (less any discount on the payment row),
      // in the course's currency. A forged pending payment (wrong amount,
      // wrong course) must never enrol — reject it and stop.
      const courseRow = payment.course as {
        title?: string;
        price?: number | null;
        currency?: string | null;
      } | null;
      // The expected amount is the course price in the currency the student
      // actually paid (course_prices row when set, migration 20261210000001),
      // less any discount — never the other currency's price.
      let expectedCourse: { price: number | null; currency: string | null } = {
        price: courseRow?.price ?? null,
        currency: courseRow?.currency ?? null,
      };
      if (isCourseCurrency(payment.currency)) {
        const resolved = await resolveCoursePrice(
          supabase,
          payment.course_id,
          payment.currency
        );
        if (resolved) {
          expectedCourse = { price: resolved.amount, currency: resolved.currency };
        }
      }
      const expected = expectedPaymentAmount(
        expectedCourse,
        payment.discount_amount
      );
      const amountMatches =
        typeof data.amount === 'number' &&
        minorUnitsEqual(data.amount, payment.amount) &&
        minorUnitsEqual(data.amount, expected.amount);
      const currencyMatches =
        data.currency === payment.currency &&
        payment.currency === expected.currency;
      if (!amountMatches || !currencyMatches) {
        console.error(`[webhook] Amount/currency mismatch for reference: ${reference}`, {
          charged: data.amount,
          chargedCurrency: data.currency,
          rowAmount: payment.amount,
          rowCurrency: payment.currency,
          expected,
        });
        await supabase
          .from('payments')
          .update({ status: 'failed' })
          .eq('id', payment.id);
        await logPaymentEvent({
          event: 'webhook_mismatch',
          provider: 'paystack',
          reference,
          paymentId: payment.id,
          amountMinor: typeof data.amount === 'number' ? data.amount : null,
          currency: data.currency ?? null,
          actorId: payment.student_id,
          details: {
            rowAmount: payment.amount,
            rowCurrency: payment.currency,
            expectedAmount: expected.amount,
            expectedCurrency: expected.currency,
          },
        });
        return NextResponse.json({ received: true });
      }

      await supabase
        .from('payments')
        .update({
          status: 'successful',
          paystack_transaction_id: String(data.id),
          verified_at: new Date().toISOString(),
        })
        .eq('id', payment.id);

      // Upsert enrolment to grant course access
      await supabase.from('enrolments').upsert(
        {
          student_id: payment.student_id,
          course_id: payment.course_id,
          payment_id: payment.id,
          is_active: true,
          enrolled_at: new Date().toISOString(),
        },
        { onConflict: 'student_id,course_id' }
      );

      const courseTitle = (payment.course as any)?.title || 'your course';
      await supabase.from('notifications').insert({
        user_id: payment.student_id,
        title: "Payment Successful — You're Enrolled!",
        body: `Your payment has been verified. You now have full access to "${courseTitle}".`,
        link: `/student/courses/${payment.course_id}`,
      });

      await logPaymentEvent({
        event: 'webhook_fulfilled',
        provider: 'paystack',
        reference,
        paymentId: payment.id,
        amountMinor: typeof data.amount === 'number' ? data.amount : null,
        currency: data.currency ?? null,
        actorId: payment.student_id,
      });
    }

    return NextResponse.json({ received: true });
  } catch (err: any) {
    console.error('[webhook] Unhandled error:', err?.message);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

