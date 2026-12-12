/**
 * Shared payment-amount helpers (audit fix, 4 Dec 2026; Batch 2,
 * 12 Dec 2026).
 *
 * The amount a student must actually pay for a course is the course price
 * minus any discount recorded on the payment row. Both verification paths
 * (the verifyPayment server action and the Paystack webhook) use this one
 * formula so they can never drift apart.
 *
 * Batch 2: no invented fallback price. A course with no usable price, or
 * no currency, has NO expected amount (null) and verification must fail
 * closed — the old `price ?? 50000` / `currency ?? 'NGN'` defaults let an
 * unpriced course verify against a made-up amount.
 */

/**
 * Expected amount (major units, e.g. NGN) and currency for a payment,
 * or null when the course price/currency cannot be determined.
 * Math is done in minor units and clamped to [0, price] so a discount
 * can never make the expected amount negative or exceed the price.
 */
export function expectedPaymentAmount(
  course: { price: number | null; currency: string | null },
  discountAmount: number | null | undefined
): { amount: number; currency: string } | null {
  const price = course.price === null ? NaN : Number(course.price);
  if (!Number.isFinite(price) || price <= 0) return null;
  if (!course.currency) return null;

  const priceMinor = Math.round(price * 100);
  const discount = Number(discountAmount ?? 0);
  const discountMinor = Number.isFinite(discount)
    ? Math.min(Math.max(Math.round(discount * 100), 0), priceMinor)
    : 0;

  return {
    amount: (priceMinor - discountMinor) / 100,
    currency: course.currency,
  };
}

/** True when a Paystack amount (integer minor units) equals a major-units amount. */
export function minorUnitsEqual(
  minorUnits: number,
  majorAmount: number | string | null | undefined
): boolean {
  if (majorAmount === null || majorAmount === undefined) return false;
  return minorUnits === Math.round(Number(majorAmount) * 100);
}
