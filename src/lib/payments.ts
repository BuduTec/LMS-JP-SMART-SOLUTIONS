import type { Json } from '@/types/database';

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

/** Parses optional Paystack fee field (minor units) into a non-negative integer or null. */
export function parsePaystackFeeMinor(rawFees: unknown): number | null {
  if (typeof rawFees !== 'number' || !Number.isFinite(rawFees) || rawFees < 0) {
    return null;
  }
  return Math.round(rawFees);
}

export type VerifiedPaymentAmountResult =
  | {
      valid: true;
      expectedMinor: number;
      verifiedAmountMinor: number;
      feeSurchargeMinor: number;
    }
  | {
      valid: false;
      reason:
        | 'invalid_expected'
        | 'currency_mismatch'
        | 'row_amount_mismatch'
        | 'underpayment_or_invalid_amount';
      expectedMinor: number | null;
      verifiedAmountMinor: number | null;
    };

/**
 * Validates verified Paystack charge amount & currency against both the
 * server-resolved expected course price and the pending payment row.
 *
 * Accepts exact payment or overpayment due to customer-borne gateway fees
 * (`verifiedAmountMinor >= expectedMinor`), provided currency matches and the
 * pending payment row's amount equals the expected course price. Never accepts
 * underpayment or a tampered pending row amount.
 */
export function validateVerifiedPaymentAmount(params: {
  expected: { amount: number; currency: string } | null;
  paymentRowAmount: number | string | null | undefined;
  paymentRowCurrency: string | null | undefined;
  verifiedAmountMinor: unknown;
  verifiedCurrency: unknown;
}): VerifiedPaymentAmountResult {
  const {
    expected,
    paymentRowAmount,
    paymentRowCurrency,
    verifiedAmountMinor,
    verifiedCurrency,
  } = params;

  const parsedVerifiedMinor =
    typeof verifiedAmountMinor === 'number' &&
    Number.isFinite(verifiedAmountMinor) &&
    Number.isInteger(verifiedAmountMinor)
      ? verifiedAmountMinor
      : null;

  if (!expected || !Number.isFinite(expected.amount) || expected.amount <= 0) {
    return {
      valid: false,
      reason: 'invalid_expected',
      expectedMinor: null,
      verifiedAmountMinor: parsedVerifiedMinor,
    };
  }

  const expectedMinor = Math.round(expected.amount * 100);

  if (
    typeof verifiedCurrency !== 'string' ||
    !paymentRowCurrency ||
    verifiedCurrency !== paymentRowCurrency ||
    paymentRowCurrency !== expected.currency
  ) {
    return {
      valid: false,
      reason: 'currency_mismatch',
      expectedMinor,
      verifiedAmountMinor: parsedVerifiedMinor,
    };
  }

  if (!minorUnitsEqual(expectedMinor, paymentRowAmount)) {
    return {
      valid: false,
      reason: 'row_amount_mismatch',
      expectedMinor,
      verifiedAmountMinor: parsedVerifiedMinor,
    };
  }

  if (parsedVerifiedMinor === null || parsedVerifiedMinor < expectedMinor) {
    return {
      valid: false,
      reason: 'underpayment_or_invalid_amount',
      expectedMinor,
      verifiedAmountMinor: parsedVerifiedMinor,
    };
  }

  return {
    valid: true,
    expectedMinor,
    verifiedAmountMinor: parsedVerifiedMinor,
    feeSurchargeMinor: parsedVerifiedMinor - expectedMinor,
  };
}

/**
 * Preserves existing `payments.metadata` keys (e.g. `discount_code_id`) and
 * records verified charge, fee, and net breakdown in minor units.
 */
export function buildVerifiedPaymentMetadata(params: {
  existingMetadata: unknown;
  expectedMinor: number;
  chargedAmountMinor: number;
  customerFeeMinor: number;
  paystackFeeMinor: number | null;
  currency: string;
}): {
  metadata: { [key: string]: Json | undefined };
  netAmountMinor: number;
} {
  const baseMeta =
    params.existingMetadata &&
    typeof params.existingMetadata === 'object' &&
    !Array.isArray(params.existingMetadata)
      ? { ...(params.existingMetadata as { [key: string]: Json | undefined }) }
      : {};

  const netAmountMinor =
    params.paystackFeeMinor !== null
      ? params.chargedAmountMinor - params.paystackFeeMinor
      : params.expectedMinor;

  return {
    netAmountMinor,
    metadata: {
      ...baseMeta,
      expected_amount_minor: params.expectedMinor,
      charged_amount_minor: params.chargedAmountMinor,
      customer_fee_minor: params.customerFeeMinor,
      ...(params.paystackFeeMinor !== null
        ? { paystack_fee_minor: params.paystackFeeMinor }
        : {}),
      net_amount_minor: netAmountMinor,
      billing_currency: params.currency,
    },
  };
}

/** Cutoff: every checkout before this used Paystack TEST keys (live keys
 * were not installed until after 13 Dec 2026). Rows from before it are
 * test payments even if is_test was not yet recorded. */
export const TEST_PAYMENT_CUTOFF = '2026-12-14T00:00:00+01:00';

export function isTestPayment(p: {
  is_test?: boolean | null;
  metadata?: unknown;
  created_at?: string | null;
}): boolean {
  if (p.is_test) return true;
  const m = p.metadata as { is_test?: unknown } | null | undefined;
  if (m && (m.is_test === true || m.is_test === 'true')) return true;
  if (p.created_at && new Date(p.created_at) < new Date(TEST_PAYMENT_CUTOFF)) return true;
  return false;
}
