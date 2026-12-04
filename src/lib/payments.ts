/**
 * Shared payment-amount helpers (audit fix, 4 Dec 2026).
 *
 * The amount a student must actually pay for a course is the course price
 * minus any discount recorded on the payment row. Both verification paths
 * (the verifyPayment server action and the Paystack webhook) use this one
 * formula so they can never drift apart.
 */

/** Expected amount (major units, e.g. NGN) and currency for a payment. */
export function expectedPaymentAmount(
  course: { price: number | null; currency: string | null },
  discountAmount: number | null | undefined
): { amount: number; currency: string } {
  return {
    // initiatePayment charges `course.price ?? 50000` for a course with no
    // price set; the check must use the same fallback.
    amount: (course.price ?? 50000) - (discountAmount ?? 0),
    currency: course.currency ?? 'NGN',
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
