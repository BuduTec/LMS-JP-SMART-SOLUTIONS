'use server';

import { createClient, createAdminClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/roles';
import { checkRateLimit } from '@/lib/rate-limit';
import { writeAuditLog } from '@/lib/audit';
import { requireStepUp } from '@/lib/security';
import {
  resolveCoursePrice,
  isCourseCurrency,
  type CourseCurrency,
} from '@/lib/course-prices';

export type DiscountType = 'percentage' | 'fixed';
export type DiscountAppliesTo = 'all' | 'course';

export interface DiscountCodeRow {
  id: string;
  code: string;
  discount_type: DiscountType;
  value: number;
  applies_to: DiscountAppliesTo;
  course_id: string | null;
  max_uses: number | null;
  used_count: number;
  valid_from: string | null;
  valid_until: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DiscountValidation {
  valid: true;
  code: string;
  discountType: DiscountType;
  value: number;
  originalAmount: number;
  discountAmount: number;
  amount: number;
  currency: string;
  courseId: string;
  discountCodeId: string;
}

/** Shape the checkout page uses for an applied discount. */
export interface AppliedDiscount {
  code: string;
  /** Amount saved, in the course currency. */
  discount: number;
  currency: string;
  /** Percentage off, for display (derived for fixed-amount codes). */
  discountPercentage: number;
  /** Amount the student pays, in the course currency. */
  amount: number;
}

function normaliseCode(raw: string | null | undefined): string {
  return (raw || '').toUpperCase().replace(/\s+/g, '');
}

/**
 * Validate a discount code for a course, server-side only.
 * Never trusts a price or discount from the client: the price is resolved
 * here and the discounted amount is computed here.
 * Does NOT consume a use — the caller increments used_count only after
 * a payment is verified (or a free enrolment is granted), never at
 * checkout initiation, so an abandoned checkout cannot burn a use.
 *
 * The discount is computed against the price the student will actually
 * pay: in the requested currency when one is given (refused when the
 * course has no price in it), otherwise the course's default price.
 *
 * Coupon stacking rules (explicit): a single discount code applies on
 * top of the server-resolved active sale price (course_prices.amount,
 * never compare_at_amount). Only one coupon code per checkout.
 */
export async function validateDiscountCode(
  code: string,
  courseId: string,
  currency?: string
): Promise<DiscountValidation | { valid: false; error: string }> {
  if (typeof code === 'string' && /[,;+]/.test(code)) {
    return {
      valid: false,
      error: 'Only one discount code can be applied per checkout.',
    };
  }
  const normalised = normaliseCode(code);
  if (!normalised) {
    return { valid: false, error: 'Enter a discount code' };
  }
  if (!courseId) {
    return { valid: false, error: 'Course not found' };
  }

  // Service-role lookup: discount_codes is admin-only under RLS, and a
  // student must never be able to read the table directly.
  let row: DiscountCodeRow | null = null;
  try {
    const adminSupabase = await createAdminClient();
    const { data, error } = await adminSupabase
      .from('discount_codes')
      .select('*')
      .eq('code', normalised)
      .single();
    if (error || !data) {
      return { valid: false, error: 'This discount code is not valid' };
    }
    row = data as DiscountCodeRow;
  } catch {
    return { valid: false, error: 'Discount code could not be validated' };
  }

  if (!row.is_active) {
    return { valid: false, error: 'This discount code is no longer active' };
  }

  const now = new Date();
  if (row.valid_from && new Date(row.valid_from) > now) {
    return { valid: false, error: 'This discount code is not valid yet' };
  }
  if (row.valid_until && new Date(row.valid_until) < now) {
    return { valid: false, error: 'This discount code has expired' };
  }
  if (row.max_uses !== null && row.used_count >= row.max_uses) {
    return { valid: false, error: 'This discount code has reached its usage limit' };
  }
  if (row.applies_to === 'course' && row.course_id && row.course_id !== courseId) {
    return { valid: false, error: 'This discount code does not apply to this course' };
  }

  // Service-role price lookup: the price is resolved here, never from the
  // client. With a currency, it must be a price the course actually has
  // in that currency; without one, the course's default price applies.
  const adminSupabase = await createAdminClient();
  let resolved: { amount: number; currency: CourseCurrency } | null = null;
  if (currency !== undefined) {
    if (!isCourseCurrency(currency)) {
      return { valid: false, error: 'Choose USD or NGN' };
    }
    resolved = await resolveCoursePrice(adminSupabase, courseId, currency);
    if (!resolved) {
      return { valid: false, error: `This course is not priced in ${currency}` };
    }
  } else {
    const { data: course } = await adminSupabase
      .from('courses')
      .select('id, price, currency')
      .eq('id', courseId)
      .single();
    if (
      course &&
      typeof course.price === 'number' &&
      Number.isFinite(course.price) &&
      course.price > 0 &&
      isCourseCurrency(course.currency)
    ) {
      resolved = {
        amount: course.price,
        currency: course.currency,
      };
    }
  }
  if (!resolved || !Number.isFinite(resolved.amount) || resolved.amount <= 0) {
    return { valid: false, error: 'Course price could not be determined' };
  }

  // Fixed-amount codes are denominated in NGN (the admin UI labels them
  // in naira). Subtracting a fixed naira amount raw from a USD price
  // would wipe out a dollar checkout, so fixed codes only apply to NGN
  // checkouts. Percentage codes apply in either currency.
  if (row.discount_type === 'fixed' && resolved.currency !== 'NGN') {
    return {
      valid: false,
      error:
        'Fixed-amount discount codes are denominated in NGN and only apply to NGN checkouts.',
    };
  }

  // Minor-unit math, clamped to [0, price]: no rounding drift against
  // resolveCoursePrice, never negative, never above the price.
  const originalMinor = Math.round(resolved.amount * 100);
  const value = Number(row.value);
  if (!Number.isFinite(value) || value <= 0) {
    return { valid: false, error: 'This discount code is not valid' };
  }
  const discountMinor =
    row.discount_type === 'percentage'
      ? Math.min(Math.round((originalMinor * value) / 100), originalMinor)
      : Math.min(Math.round(value * 100), originalMinor);

  const originalAmount = originalMinor / 100;
  const discountAmount = discountMinor / 100;
  const amount = (originalMinor - discountMinor) / 100;

  return {
    valid: true,
    code: row.code,
    discountType: row.discount_type,
    value: Number(row.value),
    originalAmount,
    discountAmount,
    amount,
    currency: resolved.currency,
    courseId,
    discountCodeId: row.id,
  };
}

/**
 * Server action the checkout page calls to apply a discount code.
 * Wraps validateDiscountCode and returns the shape the checkout UI
 * expects: { discountCode } on success, { error } on failure. The
 * currency comes from the course (never from the client), and the
 * display percentage is derived for fixed-amount codes.
 */
export async function validateDiscountCodeAction(
  code: string,
  courseId: string,
  currency?: string
): Promise<{ discountCode?: AppliedDiscount; error?: string }> {
  // Rate limit (security fix, 11 Dec 2026): discount codes must not be
  // guessable without limit. Signed-in users get a per-user bucket;
  // anonymous callers share one bucket (they cannot complete checkout
  // anyway, so denying anonymous checks is low-impact).
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const limit = await checkRateLimit(`discount:${user?.id ?? 'anon'}`, 10, 600);
  if (!limit.allowed) {
    return { error: limit.message };
  }

  const validation = await validateDiscountCode(code, courseId, currency);
  if (!validation.valid) {
    return { error: validation.error };
  }
  const discountPercentage =
    validation.discountType === 'percentage'
      ? validation.value
      : validation.originalAmount > 0
        ? Math.round(
            (validation.discountAmount / validation.originalAmount) * 100
          )
        : 0;
  return {
    discountCode: {
      code: validation.code,
      discount: validation.discountAmount,
      currency: validation.currency,
      discountPercentage,
      amount: validation.amount,
    },
  };
}

/**
 * Atomically consume one use of a discount code (security fix, 11 Dec 2026).
 *
 * One UPDATE with the remaining-uses condition, executed inside the
 * SECURITY DEFINER function increment_discount_use — never read-then-write,
 * so two simultaneous checkouts cannot both consume a single-use code.
 *
 * Returns false when the code is exhausted (or the row is missing).
 * Throws on a database error: the caller must fail the checkout closed
 * instead of silently under-counting uses.
 */
export async function incrementDiscountCodeUse(discountCodeId: string): Promise<boolean> {
  const adminSupabase = await createAdminClient();
  const { data, error } = await adminSupabase.rpc('increment_discount_use', {
    p_code_id: discountCodeId,
  });
  if (error) {
    throw new Error(error.message || 'Could not record discount use');
  }
  return data === true;
}

export type DiscountFormState = { error?: string; success?: string };

export async function createDiscountCode(formData: FormData) {
  const caller = await requireRole(['admin', 'super_admin']);

  const code = normaliseCode(formData.get('code') as string);
  const discountType = (formData.get('discount_type') as string) as DiscountType;
  const valueRaw = formData.get('value') as string;
  const appliesTo = (formData.get('applies_to') as string) as DiscountAppliesTo;
  const courseId = ((formData.get('course_id') as string) || '').trim() || null;
  const maxUsesRaw = (formData.get('max_uses') as string) || '';
  const validFromRaw = (formData.get('valid_from') as string) || '';
  const validUntilRaw = (formData.get('valid_until') as string) || '';

  if (!code) return { error: 'Discount code is required' };
  if (discountType !== 'percentage' && discountType !== 'fixed') {
    return { error: 'Choose a discount type (percentage or fixed amount)' };
  }
  const value = Number(valueRaw);
  if (!Number.isFinite(value) || value <= 0) {
    return { error: 'Discount value must be greater than 0' };
  }
  if (discountType === 'percentage' && (value < 1 || value > 100)) {
    return { error: 'Percentage discount must be between 1 and 100' };
  }
  if (appliesTo !== 'all' && appliesTo !== 'course') {
    return { error: 'Choose whether the code applies to all courses or one course' };
  }
  if (appliesTo === 'course' && !courseId) {
    return { error: 'Choose the course this discount applies to' };
  }

  let maxUses: number | null = null;
  if (maxUsesRaw.trim() !== '') {
    maxUses = Math.floor(Number(maxUsesRaw));
    if (!Number.isFinite(maxUses) || maxUses < 1) {
      return { error: 'Max uses must be a whole number of 1 or more' };
    }
  }

  let validFrom: string | null = null;
  let validUntil: string | null = null;
  if (validFromRaw.trim() !== '') {
    const d = new Date(validFromRaw);
    if (Number.isNaN(d.getTime())) return { error: 'Valid-from date is not valid' };
    validFrom = d.toISOString();
  }
  if (validUntilRaw.trim() !== '') {
    const d = new Date(validUntilRaw);
    if (Number.isNaN(d.getTime())) return { error: 'Valid-until date is not valid' };
    validUntil = d.toISOString();
  }
  if (validFrom && validUntil && new Date(validFrom) > new Date(validUntil)) {
    return { error: 'Valid-from must be before valid-until' };
  }

  try {
    const supabase = await createClient();
    const { data: created, error } = await supabase.from('discount_codes').insert({
      code,
      discount_type: discountType,
      value,
      applies_to: appliesTo,
      course_id: appliesTo === 'course' ? courseId : null,
      max_uses: maxUses,
      valid_from: validFrom,
      valid_until: validUntil,
      is_active: true,
    }).select('id').single();
    if (error || !created) {
      await writeAuditLog(caller.userId, 'discount.created', 'discount_code', undefined,
        { code, discount_type: discountType, applies_to: appliesTo, reason: error?.code === '23505' ? 'duplicate_code' : error?.message || 'db_error' },
        { outcome: 'failure', actorRole: caller.role });
      if (error?.code === '23505') {
        return { error: `A discount code "${code}" already exists` };
      }
      return { error: error?.message || 'Could not create the discount code' };
    }
    await writeAuditLog(caller.userId, 'discount.created', 'discount_code', created.id,
      { code, discount_type: discountType, value, applies_to: appliesTo, course_id: appliesTo === 'course' ? courseId : null, max_uses: maxUses, valid_from: validFrom, valid_until: validUntil, is_active: true },
      { outcome: 'success', actorRole: caller.role });
  } catch (err: any) {
    await writeAuditLog(caller.userId, 'discount.created', 'discount_code', undefined,
      { code, discount_type: discountType, reason: err?.message || 'unexpected_error' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: err?.message || 'Could not create the discount code' };
  }

  revalidatePath('/admin/discounts');
  revalidatePath('/admin/dashboard');
  redirect('/admin/discounts');
}

export async function createDiscountCodeAction(
  _prevState: DiscountFormState,
  formData: FormData
): Promise<DiscountFormState> {
  try {
    const res = await createDiscountCode(formData);
    return res ?? {};
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      'digest' in err &&
      typeof (err as { digest?: unknown }).digest === 'string' &&
      (err as { digest: string }).digest.startsWith('NEXT_REDIRECT')
    ) {
      throw err;
    }
    return {
      error: err instanceof Error ? err.message : 'Could not create the discount code',
    };
  }
}

export async function toggleDiscountCode(id: string, isActive: boolean) {
  let caller: Awaited<ReturnType<typeof requireRole>>;
  try {
    caller = await requireRole(['admin', 'super_admin']);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Permission denied' };
  }

  const supabase = await createClient();
  const { data: beforeCode } = await supabase
    .from('discount_codes').select('is_active').eq('id', id).maybeSingle();
  const { data: updatedCode, error } = await supabase
    .from('discount_codes')
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('id')
    .maybeSingle();
  if (error) {
    await writeAuditLog(caller.userId, 'discount.toggled', 'discount_code', id,
      { target_is_active: isActive, reason: error.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: error.message || 'Could not update the discount code' };
  }
  if (!updatedCode) {
    await writeAuditLog(caller.userId, 'discount.toggled', 'discount_code', id,
      { target_is_active: isActive, reason: 'discount_not_found' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: 'Discount code not found' };
  }
  await writeAuditLog(caller.userId, 'discount.toggled', 'discount_code', id,
    { changes: { is_active: { before: beforeCode?.is_active ?? null, after: isActive } } },
    { outcome: 'success', actorRole: caller.role });
  revalidatePath('/admin/discounts');
  revalidatePath('/admin/dashboard');
  return { success: isActive ? 'Discount code activated.' : 'Discount code deactivated.' };
}

export async function deleteDiscountCode(id: string) {
  let caller: Awaited<ReturnType<typeof requireRole>>;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Permission denied' };
  }

  const supabase = await createClient();
  const { data: beforeCode } = await supabase
    .from('discount_codes').select('code, discount_type, value').eq('id', id).maybeSingle();
  const { data: deletedCode, error } = await supabase
    .from('discount_codes').delete().eq('id', id).select('id').maybeSingle();
  if (error) {
    await writeAuditLog(caller.userId, 'discount.deleted', 'discount_code', id,
      { reason: error.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: error.message || 'Could not delete the discount code' };
  }
  if (!deletedCode) {
    await writeAuditLog(caller.userId, 'discount.deleted', 'discount_code', id,
      { reason: 'discount_not_found' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: 'Discount code not found' };
  }
  await writeAuditLog(caller.userId, 'discount.deleted', 'discount_code', id,
    { code: beforeCode?.code ?? null, discount_type: beforeCode?.discount_type ?? null, value: beforeCode?.value ?? null },
    { outcome: 'success', actorRole: caller.role });
  revalidatePath('/admin/discounts');
  revalidatePath('/admin/dashboard');
  return { success: 'Discount code deleted.' };
}
