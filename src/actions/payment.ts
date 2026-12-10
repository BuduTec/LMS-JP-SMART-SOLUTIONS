'use server';

import { createClient, createAdminClient, getSupabaseConfig } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { validateDiscountCode, incrementDiscountCodeUse, type DiscountValidation } from './discount';
import { expectedPaymentAmount, minorUnitsEqual } from '@/lib/payments';
import { checkRateLimit } from '@/lib/rate-limit';
import { logPaymentEvent } from '@/lib/payment-audit';
import {
  resolveCoursePrice,
  isCourseCurrency,
  type CourseCurrency,
} from '@/lib/course-prices';

// Paystack keys required for checkout. There is NO simulated payment path
// in this file (audit C1, fixed 4 Dec 2026): without the keys the actions
// refuse with a clear error and create nothing. Do NOT re-add a
// simulation branch — enrolment must only follow a real Paystack
// verification. The webhook handler is the other verification path and
// is already correct; it is untouched by this change.
function paystackConfigured(): boolean {
  return Boolean(
    process.env.PAYSTACK_SECRET_KEY &&
      process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY
  );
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

  // Fail closed: without Paystack keys there is no checkout at all — no
  // checkout payload, no payment row, no discount code consumed.
  if (!paystackConfigured()) {
    return {
      error:
        'Online payment is not available right now. Please contact support to enrol.',
    };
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

  // A discount code is always re-validated server-side here; the amount the
  // client shows is never trusted. On failure no payment is created.
  // validateDiscountCode returns a flat discriminated union: { valid: true,
  // code, discountType, value, originalAmount, discountAmount, amount,
  // currency, courseId, discountCodeId } | { valid: false, error }.
  // There is no `discountCode` property on the result — the old code read
  // one, so every valid code was rejected as "Invalid discount code".
  let discount: DiscountValidation | null = null;
  if (discountCode) {
    const validation = await validateDiscountCode(
      discountCode,
      courseId,
      requestedCurrency ?? undefined
    );
    if (!validation.valid) {
      return { error: validation.error };
    }
    discount = validation;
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

  // Generate a unique payment reference
  const reference = `JP_${Date.now()}_${Math.random()
    .toString(36)
    .substring(2, 8)
    .toUpperCase()}`;
  let amount: number;
  let chargeCurrency: string;
  if (requestedCurrency) {
    const resolved = await resolveCoursePrice(supabase, courseId, requestedCurrency);
    if (!resolved) {
      return { error: `This course is not priced in ${requestedCurrency}` };
    }
    amount = discount ? discount.amount : resolved.amount;
    chargeCurrency = resolved.currency;
  } else {
    amount = discount ? discount.amount : course.price ?? 50000;
    chargeCurrency = course.currency ?? 'NGN';
  }

  // Create pending payment record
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
    })
    .select('id')
    .single();

  if (paymentError || !payment) {
    console.error('Failed to create payment record:', paymentError);
    return { error: 'Failed to initialize payment transaction' };
  }

  // Consume one use of the discount code atomically (security fix,
  // 11 Dec 2026). If the code is exhausted, or the increment fails, the
  // pending payment is marked failed and the checkout is refused — a
  // live payment must never carry a discount that was not recorded.
  if (discount) {
    let consumed = false;
    let incrementError = false;
    try {
      consumed = await incrementDiscountCodeUse(discount.discountCodeId);
    } catch (err) {
      console.error('Discount increment failed:', err);
      incrementError = true;
    }
    if (!consumed) {
      const adminSupabase = await createAdminClient();
      await adminSupabase
        .from('payments')
        .update({ status: 'failed' })
        .eq('id', payment.id);
      return {
        error: incrementError
          ? 'Could not apply the discount code. Please try again.'
          : 'This discount code has reached its usage limit.',
      };
    }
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
      'id, student_id, course_id, amount, currency, discount_amount, status, course:courses(title, price, currency)'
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

  // 2. Query Paystack API — the ONLY way a payment becomes verified.
  // On any failure (network, non-200, non-success status) the payment is
  // marked failed and the student is NOT enrolled.
  let isVerified = false;
  let verifiedAmountMinor: number | null = null;
  let verifiedCurrency: string | null = null;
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
    }
  } catch (err) {
    console.error('Paystack verification error:', err);
  }

  if (!isVerified) {
    await adminSupabase
      .from('payments')
      .update({ status: 'failed' })
      .eq('id', payment.id);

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
  const courseRow = payment.course as unknown as {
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
  const amountMatches =
    verifiedAmountMinor !== null &&
    minorUnitsEqual(verifiedAmountMinor, payment.amount) &&
    minorUnitsEqual(verifiedAmountMinor, expected.amount);
  const currencyMatches =
    verifiedCurrency !== null &&
    verifiedCurrency === payment.currency &&
    payment.currency === expected.currency;
  if (!amountMatches || !currencyMatches) {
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
      .eq('id', payment.id);
    await logPaymentEvent({
      event: 'verification_mismatch',
      provider: 'paystack',
      reference,
      paymentId: payment.id,
      amountMinor: verifiedAmountMinor,
      currency: verifiedCurrency,
      actorId: user.id,
      details: {
        rowAmount: payment.amount,
        rowCurrency: payment.currency,
        expectedAmount: expected.amount,
        expectedCurrency: expected.currency,
      },
    });
    return {
      error:
        'The payment amount does not match this course price. Please contact support.',
    };
  }

  // 3. Update payment status
  await adminSupabase
    .from('payments')
    .update({
      status: 'successful',
      payment_method: 'paystack',
      paid_at: new Date().toISOString(),
    })
    .eq('id', payment.id);

  // 4. Create enrolment (idempotent upsert — safe if the webhook already
  // created it)
  await adminSupabase.from('enrolments').upsert(
    {
      student_id: payment.student_id,
      course_id: payment.course_id,
      is_active: true,
      enrolled_at: new Date().toISOString(),
    },
    { onConflict: 'student_id,course_id' }
  );

  // 5. Create notification for student
  const courseTitle = courseRow?.title ?? 'Your course';
  await adminSupabase.from('notifications').insert({
    user_id: payment.student_id,
    title: 'Enrolment confirmed',
    message: `Your payment for ${courseTitle} was verified and your enrolment is active.`,
    type: 'enrolment',
    is_read: false,
    link: `/student/courses/${payment.course_id}`,
  });

  revalidatePath('/student/courses');
  revalidatePath(`/courses/${payment.course_id}`);

  await logPaymentEvent({
    event: 'verified',
    provider: 'paystack',
    reference,
    paymentId: payment.id,
    amountMinor: verifiedAmountMinor,
    currency: verifiedCurrency,
    actorId: payment.student_id,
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
