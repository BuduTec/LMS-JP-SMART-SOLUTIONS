/**
 * Per-currency course pricing (migration 20261210000001).
 *
 * A course may carry an optional Price (USD) and Price (NGN) in
 * course_prices — independent amounts, never converted. Students choose
 * their currency at checkout; the server always resolves the price for
 * the chosen currency and never trusts a price from the client.
 * courses.price/currency remains the single-price fallback (USD
 * preferred) so code that only knows one price keeps working.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type CourseCurrency = 'USD' | 'NGN';

export interface CoursePriceRow {
  currency: string;
  amount: number;
  compare_at_amount?: number | null;
}

export interface CoursePriceDetail {
  currency: CourseCurrency;
  /** Active sale / charged price. */
  amount: number;
  /** Optional higher original price; null unless strictly > amount. */
  compareAtAmount: number | null;
  /** Whole-percentage savings (1..99) when compareAtAmount > amount; otherwise null. */
  discountPercent: number | null;
}

export function isCourseCurrency(value: unknown): value is CourseCurrency {
  return value === 'USD' || value === 'NGN';
}

export function calculateCompareAtDiscountPercent(
  saleAmount: number,
  compareAtAmount: number | null | undefined
): number | null {
  if (compareAtAmount === null || compareAtAmount === undefined) return null;
  if (
    !Number.isFinite(saleAmount) ||
    !Number.isFinite(compareAtAmount) ||
    saleAmount <= 0 ||
    compareAtAmount <= saleAmount
  ) {
    return null;
  }
  const pct = Math.round(((compareAtAmount - saleAmount) / compareAtAmount) * 100);
  return Math.min(99, Math.max(1, pct));
}

/**
 * Per-currency pricing details (sale price, valid compare-at price, and
 * percentage off) from course_prices rows, falling back to the legacy
 * single course.price when no course_prices row exists. Used for UI display
 * only — server charging and coupons always resolve through resolveCoursePrice.
 */
export function getCoursePriceDetails(course: {
  price: number | null;
  currency: string;
  course_prices?: CoursePriceRow[] | null;
}): { USD?: CoursePriceDetail; NGN?: CoursePriceDetail } {
  const out: { USD?: CoursePriceDetail; NGN?: CoursePriceDetail } = {};
  for (const row of course.course_prices ?? []) {
    if (row.currency === 'USD' || row.currency === 'NGN') {
      const amount = Number(row.amount);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const rawCompareAt =
        row.compare_at_amount !== null && row.compare_at_amount !== undefined
          ? Number(row.compare_at_amount)
          : null;
      const compareAtAmount =
        rawCompareAt !== null && Number.isFinite(rawCompareAt) && rawCompareAt > amount
          ? rawCompareAt
          : null;
      out[row.currency] = {
        currency: row.currency,
        amount,
        compareAtAmount,
        discountPercent: calculateCompareAtDiscountPercent(amount, compareAtAmount),
      };
    }
  }
  if (
    out.USD === undefined &&
    out.NGN === undefined &&
    course.price !== null &&
    course.price !== undefined
  ) {
    const amount = Number(course.price);
    if (Number.isFinite(amount) && amount > 0) {
      const currency: CourseCurrency = course.currency === 'NGN' ? 'NGN' : 'USD';
      out[currency] = {
        currency,
        amount,
        compareAtAmount: null,
        discountPercent: null,
      };
    }
  }
  return out;
}

/**
 * Prices for a course from its course_prices rows, with the legacy single
 * price as fallback when no per-currency row exists. Used for display
 * (cards, course page, checkout) — never for charging.
 */
export function getCoursePrices(course: {
  price: number | null;
  currency: string;
  course_prices?: CoursePriceRow[] | null;
}): { USD?: number; NGN?: number } {
  const out: { USD?: number; NGN?: number } = {};
  for (const row of course.course_prices ?? []) {
    if (row.currency === 'USD' || row.currency === 'NGN') {
      out[row.currency] = Number(row.amount);
    }
  }
  if (
    out.USD === undefined &&
    out.NGN === undefined &&
    course.price !== null &&
    course.price !== undefined
  ) {
    out[course.currency === 'NGN' ? 'NGN' : 'USD'] = Number(course.price);
  }
  return out;
}

/** Price for one currency, or null when the course has no price in it. */
export function getCoursePriceForCurrency(
  course: {
    price: number | null;
    currency: string;
    course_prices?: CoursePriceRow[] | null;
  },
  currency: CourseCurrency
): number | null {
  const prices = getCoursePrices(course);
  return prices[currency] ?? null;
}

/**
 * Server-side price resolution: what a course costs in a currency.
 * Reads course_prices first; falls back to the legacy single price only
 * when it is in the requested currency. Returns null when the course has
 * no price in that currency — callers must refuse checkout then, never
 * silently charge the other currency's amount.
 */
export async function resolveCoursePrice(
  supabase: SupabaseClient,
  courseId: string,
  currency: CourseCurrency
): Promise<{ amount: number; currency: CourseCurrency } | null> {
  try {
    const { data: rows } = await supabase
      .from('course_prices')
      .select('currency, amount')
      .eq('course_id', courseId)
      .eq('currency', currency)
      .maybeSingle();
    if (rows && typeof rows.amount === 'number') {
      return { amount: Number(rows.amount), currency };
    }
    const { data: course } = await supabase
      .from('courses')
      .select('price, currency')
      .eq('id', courseId)
      .single();
    if (
      course &&
      typeof course.price === 'number' &&
      course.currency === currency
    ) {
      return { amount: Number(course.price), currency };
    }
  } catch {
    // A lookup failure is "no price found", never a throw into checkout:
    // callers refuse the payment with a clean error instead.
    return null;
  }
  return null;
}
