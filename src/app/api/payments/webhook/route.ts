import { type NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { createAdminClient } from '@/lib/supabase/server';
import {
  buildVerifiedPaymentMetadata,
  expectedPaymentAmount,
  parsePaystackFeeMinor,
  validateVerifiedPaymentAmount,
} from '@/lib/payments';
import { resolveCoursePrice, isCourseCurrency } from '@/lib/course-prices';
import { logPaymentEvent } from '@/lib/payment-audit';
import { notifyUsers } from '@/lib/notifications';
import { incrementDiscountCodeUse } from '@/actions/discount';
import { notExpiredFilter } from '@/lib/enrolments';
import {
  sendAdminPaymentNotificationEmail,
  sendEnrolmentEmail,
  sendPaymentConfirmation,
} from '@/lib/email';

type AdminClient = Awaited<ReturnType<typeof createAdminClient>>;

/**
 * Consume the discount use recorded on a payment, after fulfilment
 * (Batch 2). Only the caller that wins the atomic claim calls this,
 * so verifyPayment and the webhook racing cannot double-count.
 * Best-effort: a verified, enrolled student is never revoked because
 * the counter failed; the failure is logged.
 */
async function consumeDiscountForPayment(
  supabase: AdminClient,
  payment: {
    id: string;
    discount_code?: string | null;
    metadata?: unknown;
  }
): Promise<void> {
  try {
    let discountCodeId: string | null = null;
    const metadata = payment.metadata as
      | { discount_code_id?: unknown }
      | null
      | undefined;
    if (metadata && typeof metadata.discount_code_id === 'string') {
      discountCodeId = metadata.discount_code_id;
    } else if (payment.discount_code) {
      const { data } = await supabase
        .from('discount_codes')
        .select('id')
        .eq('code', payment.discount_code)
        .maybeSingle();
      discountCodeId = (data?.id as string | undefined) ?? null;
    }
    if (!discountCodeId) return;
    const consumed = await incrementDiscountCodeUse(discountCodeId);
    if (!consumed) {
      console.error(
        '[webhook] Discount use could not be consumed after payment:',
        payment.id
      );
    }
  } catch (err) {
    console.error('[webhook] Discount consumption failed:', err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.text();
    const signature = request.headers.get('x-paystack-signature');

    // Paystack signs webhooks with the secret API key: HMAC SHA512 of
    // the raw body, hex digest in x-paystack-signature
    // (https://paystack.com/docs/payments/webhooks/). Batch 2 removed
    // the separate PAYSTACK_WEBHOOK_SECRET, which Paystack does not
    // issue — a webhook configured per Paystack docs could never
    // verify against it.
    const secretKey = process.env.PAYSTACK_SECRET_KEY;

    if (!secretKey) {
      console.error('[webhook] PAYSTACK_SECRET_KEY env var is not configured');
      return NextResponse.json({ error: 'Webhook not configured' }, { status: 500 });
    }

    if (!signature) {
      return NextResponse.json({ error: 'Missing x-paystack-signature header' }, { status: 401 });
    }

    // Verify signature before trusting anything in the payload.
    const hash = crypto
      .createHmac('sha512', secretKey)
      .update(body)
      .digest('hex');

    // Timing-safe comparison prevents timing-based attacks
    const sigBuffer = Buffer.from(signature, 'utf8');
    const hashBuffer = Buffer.from(hash, 'utf8');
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
    const supabase = await createAdminClient();

    if (payload.event === 'charge.success') {
      const data = payload.data;
      const reference = data?.reference;

      if (!reference) {
        return NextResponse.json({ received: true });
      }

      await logPaymentEvent({
        event: 'webhook_received',
        provider: 'paystack',
        reference,
        amountMinor: typeof data.amount === 'number' ? data.amount : null,
        currency: data.currency ?? null,
      });

      const { data: payment } = await supabase
        .from('payments')
        .select(
          'id, status, student_id, course_id, amount, currency, discount_code, discount_amount, metadata, course:courses(title, price, currency)'
        )
        .eq('payment_reference', reference)
        .maybeSingle();

      if (!payment) {
        // Unknown reference — not our transaction
        console.warn(`[webhook] No payment found for reference: ${reference}`);
        return NextResponse.json({ received: true });
      }

      // Idempotency guard: only process once
      if (payment.status === 'successful' || payment.status === 'refunded') {
        return NextResponse.json({ received: true });
      }

      // Amount + currency check (audit HIGH): the amount Paystack charged
      // must equal the course price (less any discount on the payment row),
      // in the course's currency. A forged pending payment (wrong amount,
      // wrong course) must never enrol — reject it and stop. Batch 2: an
      // undeterminable expected amount (null) fails closed.
      const courseRow = payment.course as {
        title?: string;
        price?: number | null;
        currency?: string | null;
      } | null;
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
      const paystackFeeMinor = parsePaystackFeeMinor(data?.fees);
      const amountValidation = validateVerifiedPaymentAmount({
        expected,
        paymentRowAmount: payment.amount,
        paymentRowCurrency: payment.currency,
        verifiedAmountMinor: data?.amount,
        verifiedCurrency: data?.currency,
      });
      if (!amountValidation.valid) {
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
          .eq('id', payment.id)
          .eq('status', 'pending');
        await logPaymentEvent({
          event: 'webhook_mismatch',
          provider: 'paystack',
          reference,
          paymentId: payment.id,
          amountMinor: typeof data.amount === 'number' ? data.amount : null,
          currency: data.currency ?? null,
          actorId: payment.student_id,
          details: {
            reason: amountValidation.reason,
            rowAmount: payment.amount,
            rowCurrency: payment.currency,
            expectedAmount: expected?.amount ?? null,
            expectedCurrency: expected?.currency ?? null,
            expectedMinor: amountValidation.expectedMinor,
            chargedAmountMinor: amountValidation.verifiedAmountMinor,
          },
        });
        return NextResponse.json({ received: true });
      }

      // Duplicate-payment guard (see verifyPayment): a reference
      // created before enrolment must not overwrite the enrolment's
      // payment_id or consume the discount again.
      const { data: existingEnrolment, error: enrolLookupError } = await supabase
        .from('enrolments')
        .select('id, payment_id')
        .eq('student_id', payment.student_id)
        .eq('course_id', payment.course_id)
        .eq('is_active', true)
        .or(notExpiredFilter())
        .maybeSingle();
      if (enrolLookupError) {
        console.error('[webhook] Duplicate enrolment check failed:', enrolLookupError);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
      }
      const isDuplicatePayment = Boolean(
        existingEnrolment && existingEnrolment.payment_id !== payment.id
      );

      // Atomic claim (Batch 2): only the path that moves
      // pending/failed -> successful fulfils. A DB error returns 500
      // so Paystack retries; losing the race returns 200.
      const { metadata: verifiedMetadata, netAmountMinor } =
        buildVerifiedPaymentMetadata({
          existingMetadata: payment.metadata,
          expectedMinor: amountValidation.expectedMinor,
          chargedAmountMinor: amountValidation.verifiedAmountMinor,
          customerFeeMinor: amountValidation.feeSurchargeMinor,
          paystackFeeMinor,
          currency: payment.currency,
        });
      const { data: claimed, error: claimError } = await supabase
        .from('payments')
        .update({
          status: 'successful',
          paystack_transaction_id:
            data.id !== undefined && data.id !== null ? String(data.id) : null,
          metadata: isDuplicatePayment
            ? { ...verifiedMetadata, duplicate_enrolment: true }
            : verifiedMetadata,
          verified_at: new Date().toISOString(),
        })
        .eq('id', payment.id)
        .in('status', ['pending', 'failed'])
        .select('id')
        .maybeSingle();

      if (claimError) {
        console.error('[webhook] Failed to finalise payment:', claimError);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
      }
      if (!claimed) {
        return NextResponse.json({ received: true });
      }

      if (isDuplicatePayment) {
        console.error('[webhook] Duplicate payment for already-enrolled student:', payment.id);
        await logPaymentEvent({
          event: 'webhook_fulfilled',
          provider: 'paystack',
          reference,
          paymentId: payment.id,
          amountMinor: amountValidation.verifiedAmountMinor,
          currency: data.currency ?? null,
          actorId: payment.student_id,
          details: { duplicate_enrolment: true, refund_review_required: true },
        });
        const { data: dupProfile } = await supabase
          .from('profiles')
          .select('email, full_name')
          .eq('id', payment.student_id)
          .maybeSingle();
        await sendAdminPaymentNotificationEmail(
          {
            studentName: dupProfile?.full_name || dupProfile?.email || 'Student',
            studentEmail: dupProfile?.email ?? null,
            courseTitle: courseRow?.title || 'your course',
            amount: Number(payment.amount),
            currency: payment.currency,
            reference,
            paymentId: payment.id,
            timestampIso: new Date().toISOString(),
          },
          { userId: payment.student_id, eventKey: `admin:payment:${payment.id}` }
        );
        return NextResponse.json({ received: true });
      }

      // Upsert enrolment to grant course access. expires_at cleared so
      // a re-enrolment after expiry is not born expired.
      const { error: enrolError } = await supabase
        .from('enrolments')
        .upsert(
          {
            student_id: payment.student_id,
            course_id: payment.course_id,
            payment_id: payment.id,
            is_active: true,
            enrolled_at: new Date().toISOString(),
            expires_at: null,
          },
          { onConflict: 'student_id,course_id' }
        );
      if (enrolError) {
        console.error('[webhook] Failed to create enrolment:', enrolError);
        // Back to pending + 500 so Paystack retries the webhook.
        await supabase
          .from('payments')
          .update({ status: 'pending' })
          .eq('id', payment.id);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
      }

      await consumeDiscountForPayment(supabase, payment);

      const courseTitle = courseRow?.title || 'your course';
      await notifyUsers(
        [payment.student_id],
        {
          title: "Payment Successful — You're Enrolled!",
          body: `Your payment has been verified. You now have full access to "${courseTitle}".`,
          link: `/student/courses/${payment.course_id}`,
        },
        { eventKey: `payment:${payment.id}:confirmed` }
      );

      const { data: studentProfile } = await supabase
        .from('profiles')
        .select('email, full_name')
        .eq('id', payment.student_id)
        .maybeSingle();
      const studentEmail = studentProfile?.email ?? null;
      const studentName =
        studentProfile?.full_name || studentEmail?.split('@')[0] || 'Student';
      const emailTasks: Promise<unknown>[] = [
        sendAdminPaymentNotificationEmail(
          {
            studentName,
            studentEmail,
            courseTitle,
            amount: Number(payment.amount),
            currency: payment.currency,
            reference,
            paymentId: payment.id,
            timestampIso: new Date().toISOString(),
          },
          {
            userId: payment.student_id,
            eventKey: `admin:payment:${payment.id}`,
          }
        ).then((res) => {
          if (!res.success) {
            console.error('[webhook] Failed to send admin payment email:', res.error);
          }
        }),
      ];
      if (studentEmail) {
        emailTasks.push(
          sendPaymentConfirmation(
            studentEmail,
            studentName,
            courseTitle,
            Number(payment.amount),
            reference,
            payment.currency,
            { userId: payment.student_id, eventKey: `payment:${payment.id}` }
          ).then((receiptRes) => {
            if (!receiptRes.success) {
              console.error('[webhook] Failed to send payment receipt email:', receiptRes.error);
            }
          }),
          sendEnrolmentEmail(studentEmail, studentName, courseTitle, {
            userId: payment.student_id,
            courseId: payment.course_id,
            eventKey: `enrolment:payment:${payment.id}`,
          }).then((enrolEmailRes) => {
            if (!enrolEmailRes.success) {
              console.error('[webhook] Failed to send enrolment email:', enrolEmailRes.error);
            }
          })
        );
      }
      await Promise.all(emailTasks);

      await logPaymentEvent({
        event: 'webhook_fulfilled',
        provider: 'paystack',
        reference,
        paymentId: payment.id,
        amountMinor: amountValidation.verifiedAmountMinor,
        currency: data.currency ?? null,
        actorId: payment.student_id,
        details: {
          expectedAmountMinor: amountValidation.expectedMinor,
          chargedAmountMinor: amountValidation.verifiedAmountMinor,
          customerFeeMinor: amountValidation.feeSurchargeMinor,
          paystackFeeMinor,
          netAmountMinor,
        },
      });

      return NextResponse.json({ received: true });
    }

    if (payload.event === 'refund.processed') {
      const data = payload.data ?? {};
      const reference =
        data.transaction_reference ?? data.transaction?.reference ?? null;
      const transactionId =
        data.transaction?.id !== undefined && data.transaction?.id !== null
          ? String(data.transaction.id)
          : data.transaction_id !== undefined && data.transaction_id !== null
            ? String(data.transaction_id)
            : null;

      let payment: {
        id: string;
        status: string;
        student_id: string;
        course_id: string;
      } | null = null;
      if (reference) {
        const { data: row } = await supabase
          .from('payments')
          .select('id, status, student_id, course_id')
          .eq('payment_reference', reference)
          .maybeSingle();
        payment = row;
      }
      if (!payment && transactionId) {
        const { data: row } = await supabase
          .from('payments')
          .select('id, status, student_id, course_id')
          .eq('paystack_transaction_id', transactionId)
          .maybeSingle();
        payment = row;
      }
      if (!payment) {
        console.warn('[webhook] Refund for unknown payment:', reference);
        return NextResponse.json({ received: true });
      }
      if (payment.status === 'refunded') {
        return NextResponse.json({ received: true });
      }

      const { error: refundError } = await supabase
        .from('payments')
        .update({ status: 'refunded' })
        .eq('id', payment.id);
      if (refundError) {
        console.error('[webhook] Failed to mark payment refunded:', refundError);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
      }

      // Deactivate only the enrolment this payment granted. Legacy
      // enrolments with no payment_id are matched by student+course;
      // an enrolment paid by a different payment is never touched.
      const { error: deactivateError } = await supabase
        .from('enrolments')
        .update({ is_active: false })
        .eq('student_id', payment.student_id)
        .eq('course_id', payment.course_id)
        .or(`payment_id.eq.${payment.id},payment_id.is.null`);
      if (deactivateError) {
        console.error('[webhook] Failed to deactivate enrolment:', deactivateError);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
      }

      await notifyUsers(
        [payment.student_id],
        {
          title: 'Payment Refunded',
          body: 'Your payment was refunded and your enrolment has been deactivated. Please contact support if this was unexpected.',
          link: '/student/courses',
        },
        { eventKey: `payment:${payment.id}:refunded` }
      );

      await logPaymentEvent({
        event: 'webhook_received',
        provider: 'paystack',
        reference,
        paymentId: payment.id,
        actorId: payment.student_id,
        details: { refundReference: data.reference ?? null },
      });

      return NextResponse.json({ received: true });
    }

    // Unknown events are acknowledged so Paystack stops retrying.
    return NextResponse.json({ received: true });
  } catch (err: any) {
    console.error('[webhook] Unhandled error:', err?.message);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
