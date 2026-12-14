'use server';

import { createClient, createAdminClient, getSupabaseConfig } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { validateDiscountCode, incrementDiscountCodeUse, type DiscountValidation } from './discount';
import {
  buildVerifiedPaymentMetadata,
  expectedPaymentAmount,
  parsePaystackFeeMinor,
  validateVerifiedPaymentAmount,
} from '@/lib/payments';
import { checkRateLimit } from '@/lib/rate-limit';
import { logPaymentEvent } from '@/lib/payment-audit';
import { notifyUsers } from '@/lib/notifications';
import {
  sendAdminPaymentNotificationEmail,
  sendEnrolmentEmail,
  sendPaymentConfirmation,
} from '@/lib/email';
import {
  resolveCoursePrice,
  isCourseCurrency,
  type CourseCurrency,
} from '@/lib/course-prices';
import { notExpiredFilter } from '@/lib/enrolments';

// Paystack keys required for paid checkout. There is NO simulated
// payment path in this file (audit C1, fixed 4 Dec 2026): without the
// keys paid checkout refuses with a clear error and creates nothing.
// Do NOT re-add a simulation branch — enrolment must only follow a
// real Paystack verification, or a server-validated 100% discount
// (Batch 2 free-enrolment path below, which never touches Paystack).
// The webhook handler is the other verification path.
function paystackIsTestMode(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY?.startsWith('pk_test_') ||
      process.env.PAYSTACK_SECRET_KEY?.startsWith('sk_test_')
  );
}

function paystackConfigured(): boolean {
  return Boolean(
    process.env.PAYSTACK_SECRET_KEY &&
      process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY
  );
}

type AdminClient = Awaited<ReturnType<typeof createAdminClient>>;

/**
 * Consume the discount use recorded on a payment, after fulfilment.
 *
 * Batch 2: a discount use is burned only once payment is verified (or
 * a free enrolment granted) — never at checkout initiation, so an
 * abandoned Paystack window cannot exhaust a code. Only the caller
 * that wins the atomic pending/failed -> successful claim calls this,
 * so verifyPayment and the webhook racing cannot double-count.
 * Best-effort: the student has paid and is enrolled; a failed
 * increment is logged, never used to revoke a verified enrolment.
 */
async function consumeDiscountForPayment(
  adminSupabase: AdminClient,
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
      const { data } = await adminSupabase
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
        'Discount use could not be consumed after verified payment:',
        payment.id
      );
    }
  } catch (err) {
    console.error('Discount consumption after payment failed:', err);
  }
}

/**
 * True when the signed-in user already has a current (active,
 * unexpired) enrolment in the course. Throws on lookup failure so
 * callers fail closed instead of risking a duplicate charge.
 */
async function findCurrentEnrolment(
  supabase: Awaited<ReturnType<typeof createClient>> | AdminClient,
  userId: string,
  courseId: string
): Promise<{ id: string; payment_id: string | null } | null> {
  const { data, error } = await supabase
    .from('enrolments')
    .select('id, payment_id')
    .eq('student_id', userId)
    .eq('course_id', courseId)
    .eq('is_active', true)
    .or(notExpiredFilter())
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function hasCurrentEnrolment(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  courseId: string
): Promise<boolean> {
  return Boolean(await findCurrentEnrolment(supabase, userId, courseId));
}

/** Checkout UI guard: is the signed-in user already enrolled? */
export async function checkAlreadyEnrolled(courseId: string) {
  getSupabaseConfig();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { enrolled: false };
  try {
    return { enrolled: await hasCurrentEnrolment(supabase, user.id, courseId) };
  } catch (err) {
    console.error('Enrolment check failed:', err);
    return { enrolled: false, error: 'Could not check your enrolment status.' };
  }
}

export async function initiatePayment(
  courseId: string,
  discountCode?: string,
  currency?: string
) {
  // getSupabaseConfig() throws when Supabase is unconfigured (fail-closed).
  getSupabaseConfig();
  const supabase = await createClient();

  const { data } = await supabase.auth.getUser();
  const user = data.user;

  if (!user) {
    return { error: 'Sign in to enrol in this course.' };
  }

  // Rate limit (security fix, 11 Dec 2026): payment initiation is capped
  // per student so checkout cannot be hammered.
  const limit = await checkRateLimit(`pay:${user.id}`, 5, 600);
  if (!limit.allowed) {
    return { error: limit.message };
  }

  // The student chooses a currency at checkout when the course is priced
  // in both (migration 20261210000001). The price is resolved server-side
  // for that currency and refused when the course has no price in it —
  // the client never picks the amount. No currency given means the legacy
  // single price.
  let requestedCurrency: CourseCurrency | null = null;
  if (currency !== undefined) {
    if (!isCourseCurrency(currency)) {
      return { error: 'Choose USD or NGN' };
    }
    requestedCurrency = currency;
  }

  // Fetch course details from Supabase
  const { data: course, error: courseError } = await supabase
    .from('courses')
    .select('id, title, price, currency, status')
    .eq('id', courseId)
    .single();

  if (courseError || !course) {
    return { error: 'Course not found' };
  }

  // Only published courses can be bought. RLS already hides unpublished
  // courses from students; this is the explicit server-side check (it also
  // covers admin callers, for whom RLS would return the row).
  if (course.status !== 'published') {
    return { error: 'This course is not available for enrolment yet.' };
  }

  // Duplicate-charge guard (14 Dec 2026): a student with a current
  // enrolment must never be charged again for the same course. This
  // runs before discount validation and any payment row is created,
  // and fails closed if the enrolment lookup itself fails.
  try {
    if (await hasCurrentEnrolment(supabase, user.id, courseId)) {
      return {
        error: 'You are already enrolled in this course.',
        alreadyEnrolled: true,
        courseId,
      };
    }
  } catch (err) {
    console.error('Enrolment check failed at checkout:', err);
    return {
      error: 'Could not verify your enrolment status. Please try again.',
    };
  }

  // Resolve the price FIRST, fail closed (Batch 2): no 50000 fallback,
  // no invented NGN default. An unpriced course cannot be checked out.
  // resolveCoursePrice reads course_prices.amount (the active sale price)
  // only — compare_at_amount is display-only and is never charged, and
  // no client-supplied amount is ever trusted.
  let baseAmount: number;
  let chargeCurrency: CourseCurrency;
  if (requestedCurrency) {
    const resolved = await resolveCoursePrice(supabase, courseId, requestedCurrency);
    if (!resolved || !Number.isFinite(resolved.amount) || resolved.amount <= 0) {
      return { error: `This course is not priced in ${requestedCurrency}` };
    }
    baseAmount = resolved.amount;
    chargeCurrency = resolved.currency;
  } else {
    if (
      typeof course.price !== 'number' ||
      !Number.isFinite(course.price) ||
      course.price <= 0 ||
      !isCourseCurrency(course.currency)
    ) {
      return { error: 'This course is not available for enrolment yet.' };
    }
    baseAmount = course.price;
    chargeCurrency = course.currency;
  }

  // A discount code is always re-validated server-side here, in the
  // exact charge currency; the amount the client shows is never
  // trusted. On failure no payment is created.
  let discount: DiscountValidation | null = null;
  if (discountCode) {
    const validation = await validateDiscountCode(
      discountCode,
      courseId,
      chargeCurrency
    );
    if (!validation.valid) {
      return { error: validation.error };
    }
    if (validation.currency !== chargeCurrency) {
      return {
        error: 'This discount code does not apply to this checkout currency.',
      };
    }
    discount = validation;
  }

  const amount = discount ? discount.amount : baseAmount;
  if (!Number.isFinite(amount) || amount < 0) {
    return { error: 'Could not calculate payment amount.' };
  }

  // Generate a unique payment reference
  const reference = `JP_${Date.now()}_${Math.random()
    .toString(36)
    .substring(2, 8)
    .toUpperCase()}`;

  // Zero total: only reachable through a server-validated discount that
  // covers the full price. Never send amount 0 to Paystack. Grant the
  // enrolment server-side instead (admin client; students have no RLS
  // path to a successful payment or an enrolment).
  if (amount === 0) {
    if (!discount) {
      return { error: 'This course is not available for enrolment yet.' };
    }
    const adminSupabase = await createAdminClient();
    const { data: payment, error: paymentError } = await adminSupabase
      .from('payments')
      .insert({
        student_id: user.id,
        course_id: courseId,
        amount: 0,
        currency: chargeCurrency,
        payment_reference: reference,
        status: 'pending',
        discount_code: discount.code,
        discount_amount: discount.discountAmount,
        is_test: paystackIsTestMode(),
        metadata: {
          discount_code_id: discount.discountCodeId,
          settlement: 'free_discount',
          is_test: paystackIsTestMode(),
        },
      })
      .select('id')
      .single();
    if (paymentError || !payment) {
      console.error('Failed to create free payment record:', paymentError);
      return { error: 'Failed to initialize payment transaction' };
    }

    const markFailed = async () => {
      await adminSupabase
        .from('payments')
        .update({ status: 'failed' })
        .eq('id', payment.id);
    };

    // Consume the discount atomically BEFORE granting access, so two
    // simultaneous free checkouts cannot both take a single-use code.
    let consumed = false;
    try {
      consumed = await incrementDiscountCodeUse(discount.discountCodeId);
    } catch (err) {
      console.error('Discount increment failed:', err);
    }
    if (!consumed) {
      await markFailed();
      return {
        error: 'This discount code has reached its usage limit.',
      };
    }

    const { error: updateError } = await adminSupabase
      .from('payments')
      .update({
        status: 'successful',
        verified_at: new Date().toISOString(),
      })
      .eq('id', payment.id)
      .eq('status', 'pending');
    if (updateError) {
      console.error('Failed to finalise free payment:', updateError);
      await markFailed();
      return { error: 'Failed to initialize payment transaction' };
    }

    const { error: enrolError } = await adminSupabase
      .from('enrolments')
      .upsert(
        {
          student_id: user.id,
          course_id: courseId,
          payment_id: payment.id,
          is_active: true,
          enrolled_at: new Date().toISOString(),
          expires_at: null,
        },
        { onConflict: 'student_id,course_id' }
      );
    if (enrolError) {
      console.error('Failed to create free enrolment:', enrolError);
      await markFailed();
      return { error: 'Failed to initialize payment transaction' };
    }

    await notifyUsers(
      [user.id],
      {
        title: 'Enrolment confirmed',
        body: `Your discount was applied and your enrolment in ${course.title} is active.`,
        link: `/student/courses/${courseId}`,
      },
      { eventKey: `payment:${payment.id}:confirmed` }
    );

    const { data: studentProfile } = await adminSupabase
      .from('profiles')
      .select('email, full_name')
      .eq('id', user.id)
      .maybeSingle();
    const recipientEmail = studentProfile?.email || user.email;
    const recipientName =
      studentProfile?.full_name ||
      (user.user_metadata?.full_name as string | undefined) ||
      recipientEmail?.split('@')[0] ||
      'Student';
    if (recipientEmail) {
      const enrolEmailRes = await sendEnrolmentEmail(
        recipientEmail,
        recipientName,
        course.title,
        { userId: user.id, courseId, eventKey: `enrolment:payment:${payment.id}` }
      );
      if (!enrolEmailRes.success) {
        console.error('[payment] Failed to send free-discount enrolment email:', enrolEmailRes.error);
      }
    }

    revalidatePath('/student/courses');
    revalidatePath(`/courses/${courseId}`);

    await logPaymentEvent({
      event: 'verified',
      provider: 'discount',
      reference,
      paymentId: payment.id,
      amountMinor: 0,
      currency: chargeCurrency,
      actorId: user.id,
    });

    return { freeEnrolment: true, reference, courseId };
  }

  // Paid path: fail closed without Paystack keys — no checkout payload,
  // no payment row. (Checked after the free path, which needs no keys.)
  if (!paystackConfigured()) {
    return {
      error:
        'Online payment is not available right now. Please contact support to enrol.',
    };
  }

  // Supersede older pending checkouts for this course: only the newest
  // reference should be payable. A superseded reference that was in
  // fact paid can still be claimed failed -> successful by verify /
  // webhook, where the duplicate-enrolment guard then applies.
  try {
    const adminForPending = await createAdminClient();
    await adminForPending
      .from('payments')
      .update({ status: 'failed' })
      .eq('student_id', user.id)
      .eq('course_id', courseId)
      .eq('status', 'pending');
  } catch (err) {
    console.error('Could not supersede pending payments:', err);
  }

  // Create pending payment record. The discount use is NOT consumed
  // here (Batch 2); its id is recorded in metadata and consumed only
  // by whichever verification path wins the claim after real payment.
  const { data: payment, error: paymentError } = await supabase
    .from('payments')
    .insert({
      student_id: user.id,
      course_id: courseId,
      amount,
      currency: chargeCurrency,
      payment_reference: reference,
      status: 'pending',
      discount_code: discount?.code ?? null,
      discount_amount: discount?.discountAmount ?? null,
      is_test: paystackIsTestMode(),
      metadata: {
        ...(discount ? { discount_code_id: discount.discountCodeId } : {}),
        is_test: paystackIsTestMode(),
      },
    })
    .select('id')
    .single();

  if (paymentError || !payment) {
    console.error('Failed to create payment record:', paymentError);
    return { error: 'Failed to initialize payment transaction' };
  }

  // Audit trail (security fix, 11 Dec 2026).
  await logPaymentEvent({
    event: 'initiated',
    provider: 'paystack',
    reference,
    paymentId: payment.id,
    amountMinor: Math.round(amount * 100),
    currency: chargeCurrency,
    actorId: user.id,
  });

  return {
    reference,
    amount,
    currency: chargeCurrency,
    publicKey: process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY || '',
    email: user.email || '',
  };
}

export async function verifyPayment(reference: string) {
  // No course id is accepted from the caller: enrolment is granted only
  // for the course on the payment row, after a real Paystack verification
  // (audit CRITICAL, fixed 4 Dec 2026 — the old `fallbackCourseId` came
  // straight from the verify page's URL query params).

  // getSupabaseConfig() throws when Supabase is unconfigured (fail-closed).
  getSupabaseConfig();

  // Fail closed: without the Paystack secret no reference can be verified.
  // Verification must be a real Paystack API call — never faked.
  const paystackSecret = process.env.PAYSTACK_SECRET_KEY;
  if (!paystackSecret) {
    return {
      error:
        'Payment verification is not available right now. Please contact support.',
    };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: 'Authentication required' };
  }

  // 1. Find payment record
  const { data: payment, error: paymentError } = await supabase
    .from('payments')
    .select(
      'id, student_id, course_id, amount, currency, discount_code, discount_amount, metadata, status, course:courses(title, price, currency)'
    )
    .eq('payment_reference', reference)
    .single();

  if (paymentError || !payment) {
    return { error: 'Payment transaction reference not found' };
  }

  // Only the paying student (or an admin) may finalise a payment. Without
  // this, any signed-in user could complete another student's checkout.
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();
  const isAdmin = profile?.role === 'admin' || profile?.role === 'super_admin';
  if (payment.student_id !== user.id && !isAdmin) {
    // Same message as "not found": the reference is unguessable, and a
    // distinct error would let anyone probe which references exist.
    return { error: 'Payment transaction reference not found' };
  }

  // Writes below use the admin client: there is no RLS policy letting a
  // student update a payment to 'successful' or insert an enrolment (that
  // would let anyone enrol for free), so the service role is the only
  // writer of successful payments — and only after real verification.
  const adminSupabase = await createAdminClient();

  // If already verified, return success (idempotent)
  if (payment.status === 'successful') {
    return { success: true, courseId: payment.course_id };
  }
  if (payment.status === 'refunded') {
    return { error: 'This payment was refunded. Please contact support.' };
  }

  // 2. Query Paystack API — the ONLY way a payment becomes verified.
  // On any failure (network, non-200, non-success status) the payment is
  // marked failed and the student is NOT enrolled.
  let isVerified = false;
  let verifiedAmountMinor: number | null = null;
  let verifiedCurrency: string | null = null;
  let paystackFeeMinor: number | null = null;
  let paystackTransactionId: string | null = null;
  try {
    const response = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        headers: {
          Authorization: `Bearer ${paystackSecret}`,
        },
      }
    );

    const data = await response.json();

    if (data.status && data.data?.status === 'success') {
      isVerified = true;
      verifiedAmountMinor = data.data.amount;
      verifiedCurrency = data.data.currency;
      paystackFeeMinor = parsePaystackFeeMinor(data.data.fees);
      paystackTransactionId =
        data.data.id !== undefined && data.data.id !== null
          ? String(data.data.id)
          : null;
    }
  } catch (err) {
    console.error('Paystack verification error:', err);
  }

  if (!isVerified) {
    await adminSupabase
      .from('payments')
      .update({ status: 'failed' })
      .eq('id', payment.id)
      .eq('status', 'pending');

    await logPaymentEvent({
      event: 'verification_failed',
      provider: 'paystack',
      reference,
      paymentId: payment.id,
      currency: payment.currency,
      actorId: user.id,
    });

    return { error: 'Payment could not be verified by Paystack' };
  }

  // 2b. Amount + currency check (audit HIGH): the amount Paystack actually
  // charged and the amount on the payment row must both equal the course
  // price (less any discount on the row), in the course's currency. A
  // forged pending payment (wrong amount, wrong course) can never enrol.
  // Batch 2: an undeterminable expected amount (null) fails closed.
  const courseRow = payment.course as unknown as {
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
      adminSupabase,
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
  // Customer-borne Paystack fee: charged amount may exceed expected by the
  // fee; underpayment, currency mismatch, or a tampered row amount fails.
  const amountValidation = validateVerifiedPaymentAmount({
    expected,
    paymentRowAmount: payment.amount,
    paymentRowCurrency: payment.currency,
    verifiedAmountMinor,
    verifiedCurrency,
  });
  if (!amountValidation.valid) {
    console.error('Payment amount/currency mismatch for reference:', reference, {
      verifiedAmountMinor,
      verifiedCurrency,
      rowAmount: payment.amount,
      rowCurrency: payment.currency,
      expected,
    });
    await adminSupabase
      .from('payments')
      .update({ status: 'failed' })
      .eq('id', payment.id)
      .eq('status', 'pending');
    await logPaymentEvent({
      event: 'verification_mismatch',
      provider: 'paystack',
      reference,
      paymentId: payment.id,
      amountMinor: verifiedAmountMinor,
      currency: verifiedCurrency,
      actorId: user.id,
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
    return {
      error:
        'The payment amount does not match this course price. Please contact support.',
    };
  }

  // Duplicate-payment guard: this reference may have been created
  // before the student enrolled (another payment, manual enrolment,
  // 100% discount). If a current enrolment already exists from a
  // different payment, record this charge as successful (money was
  // taken) but do NOT overwrite the enrolment's payment_id, consume
  // the discount again, or re-send enrolment mail. Admin is alerted
  // so the duplicate can be refunded; refunding it then cannot
  // deactivate the original enrolment.
  let isDuplicatePayment = false;
  try {
    const existingEnrolment = await findCurrentEnrolment(
      adminSupabase,
      payment.student_id,
      payment.course_id
    );
    isDuplicatePayment = Boolean(
      existingEnrolment && existingEnrolment.payment_id !== payment.id
    );
  } catch (err) {
    console.error('Duplicate enrolment check failed:', err);
    return {
      error:
        'Your payment was verified but could not be recorded. Please contact support.',
    };
  }

  // 3. Claim the payment atomically (Batch 2): only the path that moves
  // pending/failed -> successful fulfils, consumes the discount, and
  // notifies. The loser of a verify/webhook race sees no claimed row.
  // Real columns only: paystack_transaction_id + verified_at (the old
  // payment_method/paid_at writes failed silently and left the payment
  // pending while reporting success).
  const { metadata: verifiedMetadata, netAmountMinor } =
    buildVerifiedPaymentMetadata({
      existingMetadata: payment.metadata,
      expectedMinor: amountValidation.expectedMinor,
      chargedAmountMinor: amountValidation.verifiedAmountMinor,
      customerFeeMinor: amountValidation.feeSurchargeMinor,
      paystackFeeMinor,
      currency: payment.currency,
    });
  const { data: claimed, error: claimError } = await adminSupabase
    .from('payments')
    .update({
      status: 'successful',
      paystack_transaction_id: paystackTransactionId,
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
    console.error('Failed to finalise payment:', claimError);
    return {
      error:
        'Your payment was verified but could not be recorded. Please contact support.',
    };
  }
  if (!claimed) {
    // Another path already fulfilled (or refunded) this payment.
    const { data: latest } = await adminSupabase
      .from('payments')
      .select('status')
      .eq('id', payment.id)
      .maybeSingle();
    if (latest?.status === 'successful') {
      return { success: true, courseId: payment.course_id };
    }
    return {
      error:
        'Your payment could not be finalised. Please contact support.',
    };
  }

  if (isDuplicatePayment) {
    console.error('Duplicate payment for already-enrolled student:', payment.id);
    await logPaymentEvent({
      event: 'verified',
      provider: 'paystack',
      reference,
      paymentId: payment.id,
      amountMinor: amountValidation.verifiedAmountMinor,
      currency: verifiedCurrency,
      actorId: payment.student_id,
      details: { duplicate_enrolment: true, refund_review_required: true },
    });
    const { data: dupProfile } = await adminSupabase
      .from('profiles')
      .select('email, full_name')
      .eq('id', payment.student_id)
      .maybeSingle();
    await sendAdminPaymentNotificationEmail(
      {
        studentName: dupProfile?.full_name || dupProfile?.email || 'Student',
        studentEmail: dupProfile?.email ?? null,
        courseTitle: courseRow?.title ?? 'Your course',
        amount: Number(payment.amount),
        currency: payment.currency,
        reference,
        paymentId: payment.id,
        timestampIso: new Date().toISOString(),
      },
      { userId: payment.student_id, eventKey: `admin:payment:${payment.id}` }
    );
    return { success: true, courseId: payment.course_id, duplicate: true };
  }

  // 4. Create enrolment (idempotent upsert — safe if the webhook already
  // created it). expires_at cleared so a re-enrolment after expiry is
  // not born expired.
  const { error: enrolError } = await adminSupabase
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
    console.error('Failed to create enrolment after payment:', enrolError);
    // Honest failure: put the payment back to pending so verification
    // can be retried; never report success without enrolment.
    await adminSupabase
      .from('payments')
      .update({ status: 'pending' })
      .eq('id', payment.id);
    return {
      error:
        'Your payment was verified but enrolment failed. Please contact support.',
    };
  }

  // 5. Consume the discount use now that payment is verified, then
  // notify through the dedup helper (body + event_key; the old direct
  // insert wrote nonexistent message/type columns and always failed).
  await consumeDiscountForPayment(adminSupabase, payment);

  const courseTitle = courseRow?.title ?? 'Your course';
  await notifyUsers(
    [payment.student_id],
    {
      title: 'Enrolment confirmed',
      body: `Your payment for ${courseTitle} was verified and your enrolment is active.`,
      link: `/student/courses/${payment.course_id}`,
    },
    { eventKey: `payment:${payment.id}:confirmed` }
  );

  const { data: studentProfile } = await adminSupabase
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
        console.error('[payment] Failed to send admin payment email:', res.error);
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
          console.error('[payment] Failed to send payment receipt email:', receiptRes.error);
        }
      }),
      sendEnrolmentEmail(studentEmail, studentName, courseTitle, {
        userId: payment.student_id,
        courseId: payment.course_id,
        eventKey: `enrolment:payment:${payment.id}`,
      }).then((enrolEmailRes) => {
        if (!enrolEmailRes.success) {
          console.error('[payment] Failed to send enrolment email:', enrolEmailRes.error);
        }
      })
    );
  }
  await Promise.all(emailTasks);

  revalidatePath('/student/courses');
  revalidatePath(`/courses/${payment.course_id}`);

  await logPaymentEvent({
    event: 'verified',
    provider: 'paystack',
    reference,
    paymentId: payment.id,
    amountMinor: amountValidation.verifiedAmountMinor,
    currency: verifiedCurrency,
    actorId: payment.student_id,
    details: {
      expectedAmountMinor: amountValidation.expectedMinor,
      chargedAmountMinor: amountValidation.verifiedAmountMinor,
      customerFeeMinor: amountValidation.feeSurchargeMinor,
      paystackFeeMinor,
      netAmountMinor,
    },
  });

  return {
    success: true,
    courseId: payment.course_id,
  };
}

// Get user's payment history
export async function getPaymentHistory() {
  const supabase = await createClient();

  const { data } = await supabase.auth.getUser();
  const user = data.user;

  if (!user) {
    return { error: 'Authentication required' };
  }

  const { data: payments, error } = await supabase
    .from('payments')
    .select('*, course:courses(title, slug)')
    .eq('student_id', user.id)
    .order('created_at', { ascending: false });

  if (error) {
    return { error: 'Failed to load payment history' };
  }

  return { payments };
}
