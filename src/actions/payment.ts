'use server';

import { createClient, getSupabaseConfig } from '@/lib/supabase/server';
import { SEEDED_COURSES } from '@/lib/constants';
import { revalidatePath } from 'next/cache';
import { validateDiscountCode, incrementDiscountCodeUse } from './discount';

export async function initiatePayment(courseId: string, discountCode?: string) {
  const { isConfigured } = getSupabaseConfig();
  const supabase = await createClient();

  let user: any = null;
  try {
    const { data } = await supabase.auth.getUser();
    user = data.user;
  } catch {
    user = null;
  }

  // A discount code is always re-validated server-side here; the amount the
  // client shows is never trusted. On failure no payment is created.
  let discount: Awaited<ReturnType<typeof validateDiscountCode>> | null = null;
  const trimmedCode = (discountCode || '').trim();
  if (trimmedCode) {
    const validation = await validateDiscountCode(trimmedCode, courseId);
    if (!validation.valid) {
      return { error: validation.error };
    }
    discount = validation;
  }

  const seededCourse = SEEDED_COURSES.find((c) => c.id === courseId || c.slug === courseId);
  const reference = `JP_${Date.now()}_${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

  // If Supabase is not configured or course is a preview seeded course, allow seamless checkout simulation
  if (!isConfigured || !user || seededCourse) {
    const course = seededCourse || {
      id: courseId,
      title: 'Technical Masterclass',
      price: 75000,
      currency: 'NGN',
    };
    const amount = discount ? discount.amount : (course.price ?? 75000);
    if (discount) {
      // The enrolment is granted in this branch, so the code use is consumed.
      await incrementDiscountCodeUse(discount.discountCodeId);
    }
    return {
      reference: `${reference}__${course.id}`,
      amount,
      currency: course.currency || 'NGN',
      publicKey: process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY || '',
      email: user?.email || 'student@jpsmartsolutions.com',
      discountCode: discount ? discount.code : null,
      discountAmount: discount ? discount.discountAmount : null,
    };
  }

  // 1. Fetch course details from Supabase
  const { data: course, error: courseError } = await supabase
    .from('courses')
    .select('id, title, price, currency')
    .eq('id', courseId)
    .single();

  if (courseError || !course) {
    return { error: 'Course not found' };
  }

  const amount = discount ? discount.amount : (course.price ?? 50000);

  // 2. Create pending payment record
  const { error: paymentError } = await supabase
    .from('payments')
    .insert({
      student_id: user.id,
      course_id: course.id,
      payment_reference: reference,
      amount,
      currency: course.currency || 'NGN',
      status: 'pending',
      discount_code: discount ? discount.code : null,
      discount_amount: discount ? discount.discountAmount : null,
      metadata: {
        user_email: user.email,
        course_title: course.title,
      },
    })
    .select('id')
    .single();

  if (paymentError) {
    return { error: paymentError.message };
  }

  if (discount) {
    await incrementDiscountCodeUse(discount.discountCodeId);
  }

  return {
    reference,
    amount,
    currency: course.currency || 'NGN',
    publicKey: process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY || '',
    email: user.email,
    discountCode: discount ? discount.code : null,
    discountAmount: discount ? discount.discountAmount : null,
  };
}

export async function verifyPayment(reference: string, fallbackCourseId?: string) {
  const { isConfigured } = getSupabaseConfig();
  const embeddedCourseId = reference.includes('__') ? reference.split('__')[1] : fallbackCourseId;

  if (!isConfigured || embeddedCourseId) {
    const targetCourseId = embeddedCourseId || SEEDED_COURSES[0].id;
    return { success: true, courseId: targetCourseId };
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
    .select('id, student_id, course_id, amount, status, course:courses(title)')
    .eq('payment_reference', reference)
    .single();

  if (paymentError || !payment) {
    return { error: 'Payment transaction reference not found' };
  }

  if (payment.status === 'successful') {
    return { success: true, courseId: payment.course_id };
  }

  // 2. Query Paystack API
  const paystackSecret = process.env.PAYSTACK_SECRET_KEY;
  let isVerified = false;

  if (paystackSecret) {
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
      }
    } catch (err) {
      console.error('Paystack verification error:', err);
    }
  } else {
    isVerified = true;
  }

  if (!isVerified) {
    await supabase
      .from('payments')
      .update({ status: 'failed' })
      .eq('id', payment.id);
    return { error: 'Payment could not be verified by Paystack' };
  }

  // 3. Mark payment successful
  await supabase
    .from('payments')
    .update({
      status: 'successful',
      verified_at: new Date().toISOString(),
    })
    .eq('id', payment.id);

  // 4. Create enrolment (idempotent via unique constraint)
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

  // 5. Create notification for student
  await supabase.from('notifications').insert({
    user_id: payment.student_id,
    title: 'Enrolment Confirmed!',
    body: `Your payment was verified. You now have full access to ${(payment.course as any)?.title || 'your course'}.`,
    link: `/student/courses/${payment.course_id}`,
  });

  revalidatePath('/student/dashboard');
  revalidatePath('/student/courses');
  revalidatePath(`/student/courses/${payment.course_id}`);

  return { success: true, courseId: payment.course_id };
}

export async function getPaymentHistory() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return [];

  const { data: payments } = await supabase
    .from('payments')
    .select(`
      *,
      course:courses(title, slug)
    `)
    .eq('student_id', user.id)
    .order('created_at', { ascending: false });

  return payments || [];
}
