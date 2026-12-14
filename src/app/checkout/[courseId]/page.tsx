'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { initiatePayment, checkAlreadyEnrolled } from '@/actions/payment';
import { validateDiscountCodeAction } from '@/actions/discount';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Lock, Loader2, CheckCircle2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { formatCurrency } from '@/lib/utils';
import {
  getCoursePriceDetails,
  getCoursePrices,
  type CourseCurrency,
} from '@/lib/course-prices';

declare global {
  interface Window {
    PaystackPop?: any;
  }
}

function loadPaystackScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (window.PaystackPop) {
      resolve(true);
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://js.paystack.co/v1/inline.js';
    script.async = true;
    // The CSP is nonce-based (security fix, 11 Dec 2026): a script tag
    // created without the request nonce is blocked. The middleware puts
    // the nonce on the document element for exactly this.
    const nonce = document.documentElement.dataset.nonce;
    if (nonce) script.nonce = nonce;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export default function CheckoutPage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();
  const courseId = params.courseId as string;

  // No seeded-course fallback: the course must come from the database.
  // If it cannot be loaded (draft, unpublished, or missing), checkout is
  // refused with an error instead of showing a fake course (audit C1).
  const [course, setCourse] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [courseError, setCourseError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [initiating, setInitiating] = useState(false);
  const [discountCode, setDiscountCode] = useState('');
  const [appliedDiscount, setAppliedDiscount] = useState<any>(null);
  const [validatingDiscount, setValidatingDiscount] = useState(false);
  // Currency the student pays in (migration 20261210000001). Defaults to
  // USD — the legacy fallback price is USD-preferred — unless the course
  // is only priced in NGN.
  const [currency, setCurrency] = useState<CourseCurrency>('USD');
  // Already-enrolled guard: never offer Pay to a student who already
  // has access. Server initiatePayment enforces the same rule.
  const [alreadyEnrolled, setAlreadyEnrolled] = useState(false);
  const [checkingEnrolment, setCheckingEnrolment] = useState(true);
  const [enrolmentCheckError, setEnrolmentCheckError] = useState<string | null>(null);
  // Monotonic id for discount validations: rapid currency toggles or
  // Apply taps can resolve out of order, and a stale result must never
  // overwrite the discount for the currency now selected (nor clear
  // the validating flag while a newer validation is still running).
  const discountValidationSeq = useRef(0);
  // "CURRENCY:CODE" of a code the server definitively rejected in that
  // currency (invalid/expired/fixed-NGN-in-USD). Pay must not re-send
  // it: initiatePayment would reject the whole checkout, trapping the
  // student who just wants to pay full price in this currency. The
  // code stays typed so switching back re-validates it there.
  // Transient failures (rate limit, network) are NOT recorded here —
  // Pay still sends the code and the server re-validates it.
  const [rejectedDiscountKey, setRejectedDiscountKey] = useState<string | null>(null);
  // Session cache of discount validations, keyed "CURRENCY:CODE".
  // validateDiscountCodeAction is rate-limited to 10 checks / 10 min
  // per user (anti-guessing), and every currency switch re-validates —
  // toggling USD<->NGN a few times would burn the whole budget on a
  // code already proven in that currency and lock the student out.
  // Cached results are display-only: initiatePayment re-validates the
  // code server-side in the charge currency before any amount is set,
  // so a stale cache can never change what is charged. Definitive
  // rejections are cached too (fixed-NGN code toggled into USD), but
  // only currency switches read them — an explicit Apply tap always
  // re-checks with the server. Rate-limit/transient errors are never
  // cached.
  const discountValidationCache = useRef(
    new Map<string, { discountCode?: any; error?: string }>()
  );
  const discountCacheKey = (code: string, curr: CourseCurrency) =>
    `${curr}:${code.trim().toUpperCase().replace(/\s+/g, '')}`;
  const validateDiscountCached = async (
    code: string,
    curr: CourseCurrency,
    allowCachedRejection: boolean
  ) => {
    const key = discountCacheKey(code, curr);
    const cached = discountValidationCache.current.get(key);
    if (cached && (cached.discountCode || allowCachedRejection)) {
      return cached;
    }
    const result = await validateDiscountCodeAction(code, courseId, curr);
    if (
      result.discountCode ||
      (result.error && !result.error.startsWith('Too many attempts'))
    ) {
      discountValidationCache.current.set(key, result);
    }
    return result;
  };

  // Prices the course actually has, from course_prices with the legacy
  // single price as fallback. The student can only pick a currency the
  // course is priced in; the server re-resolves the price and refuses
  // anything else.
  const prices = course ? getCoursePrices(course) : {};
  const priceDetails = course ? getCoursePriceDetails(course) : {};
  const availableCurrencies = (['USD', 'NGN'] as const).filter(
    (c) => prices[c] !== undefined
  );
  const selectedPriceDetail = priceDetails[currency];
  const priceInCurrency = prices[currency] ?? 0;
  const compareAtInCurrency = selectedPriceDetail?.compareAtAmount ?? null;
  const saleDiscountPercent = selectedPriceDetail?.discountPercent ?? null;

  // Changing currency re-validates the discount against the new
  // currency's price (14 Dec bug: switching USD $75 -> NGN silently
  // voided the discount and charged the full NGN price). The applied
  // discount is cleared only while re-validating, and Pay is disabled
  // until the new-currency amount is known.
  const handleCurrencyChange = async (next: CourseCurrency) => {
    if (next === currency) return;
    const codeToRevalidate = appliedDiscount?.code || discountCode.trim();
    setCurrency(next);
    setAppliedDiscount(null);
    const seq = ++discountValidationSeq.current;
    if (!codeToRevalidate) {
      setValidatingDiscount(false);
      return;
    }
    setValidatingDiscount(true);
    try {
      const result = await validateDiscountCached(codeToRevalidate, next, true);
      if (seq !== discountValidationSeq.current) return;
      if (result.error) {
        toast.error(result.error);
        if (!result.error.startsWith('Too many attempts')) {
          setRejectedDiscountKey(
            `${next}:${codeToRevalidate.trim().toUpperCase()}`
          );
        }
      } else if (result.discountCode) {
        setRejectedDiscountKey(null);
        setAppliedDiscount(result.discountCode);
        toast.success(
          `Discount applied! You save ${formatCurrency(result.discountCode.discount, result.discountCode.currency || next)}`
        );
      }
    } catch {
      if (seq === discountValidationSeq.current) {
        toast.error('Failed to validate discount code');
      }
    } finally {
      if (seq === discountValidationSeq.current) {
        setValidatingDiscount(false);
      }
    }
  };

  useEffect(() => {
    async function loadCourse() {
      try {
        const res = await fetch(`/api/courses/${courseId}`);
        const data = await res.json();
        if (!res.ok || !data?.id) {
          setCourseError(
            'This course is not available for checkout. It may not be published yet, or the link may be wrong.'
          );
          setCourse(null);
          return;
        }
        setCourse(data);
        // Default to the course's only currency when USD is not offered.
        const loadedPrices = getCoursePrices(data);
        if (loadedPrices.USD === undefined && loadedPrices.NGN !== undefined) {
          setCurrency('NGN');
        }
      } catch (err) {
        console.error('Error loading course:', err);
        setCourseError('Could not load this course. Please try again.');
        setCourse(null);
      } finally {
        setLoading(false);
      }
    }
    loadCourse();
  }, [courseId]);

  useEffect(() => {
    let cancelled = false;
    checkAlreadyEnrolled(courseId)
      .then((result) => {
        if (cancelled) return;
        if (result.enrolled) setAlreadyEnrolled(true);
        else if ('error' in result && result.error) setEnrolmentCheckError(result.error);
      })
      .catch(() => {
        if (!cancelled) setEnrolmentCheckError('Could not check your enrolment status.');
      })
      .finally(() => {
        if (!cancelled) setCheckingEnrolment(false);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  // Auto-apply discount code from URL (once the course — and its
  // currency — has loaded, so the discount is validated in the right one).
  // Guarded by ref: enrolment-check completion re-runs this effect while
  // the first validation is still in flight, which would burn the
  // discount rate limit on a duplicate check.
  const autoAppliedCodeRef = useRef<string | null>(null);
  useEffect(() => {
    const code = searchParams.get('code');
    if (
      code &&
      course &&
      !appliedDiscount &&
      !alreadyEnrolled &&
      !checkingEnrolment &&
      autoAppliedCodeRef.current !== code
    ) {
      autoAppliedCodeRef.current = code;
      setDiscountCode(code);
      handleApplyDiscount(code);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [course, alreadyEnrolled, checkingEnrolment]);

  const handleApplyDiscount = async (code?: string) => {
    const codeToValidate = code || discountCode;
    if (!codeToValidate.trim()) {
      toast.error('Please enter a discount code');
      return;
    }

    const seq = ++discountValidationSeq.current;
    const currencyAtStart = currency;
    setValidatingDiscount(true);
    try {
      const result = await validateDiscountCached(
        codeToValidate,
        currencyAtStart,
        false
      );
      if (seq !== discountValidationSeq.current) return;
      if (result.error) {
        toast.error(result.error);
        setAppliedDiscount(null);
        if (!result.error.startsWith('Too many attempts')) {
          setRejectedDiscountKey(
            `${currencyAtStart}:${codeToValidate.trim().toUpperCase()}`
          );
        }
      } else if (result.discountCode) {
        setRejectedDiscountKey(null);
        setAppliedDiscount(result.discountCode);
        toast.success(
          `Discount applied! You save ${formatCurrency(result.discountCode.discount, result.discountCode.currency || currencyAtStart)}`
        );
      }
    } catch (err) {
      if (seq === discountValidationSeq.current) {
        toast.error('Failed to validate discount code');
      }
    } finally {
      if (seq === discountValidationSeq.current) {
        setValidatingDiscount(false);
      }
    }
  };

  const handlePaystackPayment = async () => {
    if (!course) {
      toast.error('Course details could not be loaded.');
      return;
    }

    setInitiating(true);
    try {
      // Send the typed code too, not only the applied one: the server
      // re-validates it in the charge currency, so a discount can never
      // be silently dropped by a currency switch or a missed Apply tap.
      // Exception: a code already rejected in this currency is not
      // re-sent, or the server would block the full-price checkout.
      const typedCode = discountCode.trim();
      const typedCodeRejected =
        typedCode !== '' &&
        rejectedDiscountKey === `${currency}:${typedCode.toUpperCase()}`;
      const initResult = await initiatePayment(
        courseId,
        appliedDiscount?.code ||
          (typedCodeRejected ? undefined : typedCode || undefined),
        availableCurrencies.length > 0 ? currency : undefined
      );

      if ('error' in initResult && initResult.error) {
        if ('alreadyEnrolled' in initResult && initResult.alreadyEnrolled) {
          setAlreadyEnrolled(true);
        }
        toast.error(initResult.error);
        setInitiating(false);
        return;
      }

      // 100% discount: the server already granted the enrolment.
      // Never open Paystack for a zero amount.
      if ('freeEnrolment' in initResult && initResult.freeEnrolment) {
        toast.success('Enrolment confirmed. Welcome to the course!');
        router.push(`/student/courses/${courseId}`);
        return;
      }

      if (!('reference' in initResult) || !initResult.reference) {
        toast.error('Failed to initialize payment transaction');
        setInitiating(false);
        return;
      }

      if (!initResult.publicKey) {
        // The server refuses checkout when Paystack is not configured, so
        // reaching here means a config error — never proceed to verify.
        toast.error(
          'Online payment is not available right now. Please contact support.'
        );
        setInitiating(false);
        return;
      }

      const scriptReady = await loadPaystackScript();
      if (!scriptReady || !window.PaystackPop) {
        toast.error(
          'Could not load the payment gateway. Please check your connection and try again.'
        );
        setInitiating(false);
        return;
      }

      const handler = window.PaystackPop.setup({
        key: initResult.publicKey,
        email: initResult.email,
        amount: Math.round(initResult.amount * 100),
        currency: initResult.currency || 'NGN',
        ref: initResult.reference,
        metadata: {
          course_id: courseId,
          course_title: course?.title,
        },
        callback: function (response: any) {
          router.push(
            `/checkout/verify?ref=${response.reference}&courseId=${courseId}`
          );
        },
        onClose: function () {
          setInitiating(false);
          toast('Payment window closed. Your payment was not completed.');
        },
      });
      handler.openIframe();
    } catch (err) {
      toast.error('Failed to initialize payment. Please try again.');
      setInitiating(false);
    }
  };

  // Never display a discount amount validated in another currency.
  const activeDiscount =
    appliedDiscount && appliedDiscount.currency === currency
      ? appliedDiscount
      : null;
  const finalAmount = activeDiscount
    ? activeDiscount.amount
    : priceInCurrency;
  const originalAmount = priceInCurrency;
  const hasAvailablePrice =
    availableCurrencies.length > 0 && priceInCurrency > 0;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
      <div className="mb-8">
        <h1 className="text-3xl font-bold flex items-center gap-2">
          <Lock className="h-6 w-6" />
          Secure Checkout
        </h1>
        <p className="text-muted-foreground mt-2">
          Complete your enrolment securely with Paystack
        </p>
      </div>

      {alreadyEnrolled ? (
        <Card>
          <CardContent className="py-12 text-center space-y-4">
            <CheckCircle2 className="h-10 w-10 mx-auto text-green-600" />
            <p className="text-lg font-medium">You are already enrolled</p>
            <p className="text-muted-foreground">
              You already have access to this course. No further payment is
              needed.
            </p>
            <Button asChild>
              <Link href={`/student/courses/${courseId}`}>Go to course</Link>
            </Button>
          </CardContent>
        </Card>
      ) : loading ? (
        <Card>
          <CardContent className="flex items-center justify-center py-16">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </CardContent>
        </Card>
      ) : !course ? (
        <Card>
          <CardContent className="py-12 text-center space-y-4">
            <p className="text-lg font-medium">Checkout unavailable</p>
            <p className="text-muted-foreground">
              {courseError ?? 'This course could not be loaded.'}
            </p>
            <Button asChild>
              <Link href="/courses">Browse courses</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid md:grid-cols-2 gap-8">
          {/* Order Summary */}
          <Card>
            <CardHeader>
              <CardTitle>Order Summary</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-4">
                <img
                  src={course?.image_url || '/placeholder-course.jpg'}
                  alt={course?.title}
                  className="w-24 h-24 object-cover rounded-lg"
                />
                <div>
                  <h3 className="font-semibold">{course?.title}</h3>
                  <p className="text-sm text-muted-foreground line-clamp-2">
                    {course?.short_description}
                  </p>
                  <div className="flex gap-2 mt-2">
                    <Badge variant="secondary">{course?.mode}</Badge>
                    <Badge variant="outline">{course?.duration_text}</Badge>
                  </div>
                </div>
              </div>

              <div className="border-t pt-4 space-y-2">
                {compareAtInCurrency !== null && saleDiscountPercent !== null ? (
                  <>
                    <div className="flex justify-between text-sm">
                      <span className="text-muted-foreground">Original price</span>
                      <span className="line-through text-muted-foreground">
                        {formatCurrency(compareAtInCurrency, currency)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-muted-foreground flex items-center gap-2">
                        <span>Sale price</span>
                        <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                          {saleDiscountPercent}% off
                        </span>
                      </span>
                      <span
                        className={
                          activeDiscount
                            ? 'line-through text-muted-foreground'
                            : 'font-semibold'
                        }
                      >
                        {formatCurrency(originalAmount, currency)}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Course price</span>
                    <span
                      className={
                        activeDiscount ? 'line-through text-muted-foreground' : ''
                      }
                    >
                      {formatCurrency(originalAmount, currency)}
                    </span>
                  </div>
                )}
                {activeDiscount && (
                  <>
                    <div className="flex justify-between text-sm text-green-600">
                      <span>Discount ({activeDiscount.code})</span>
                      <span>
                        -
                        {formatCurrency(
                          activeDiscount.discount,
                          activeDiscount.currency || 'NGN'
                        )}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-muted-foreground">
                        Discounted price
                      </span>
                      <span className="font-semibold">
                        {formatCurrency(
                          finalAmount,
                          activeDiscount.currency || currency
                        )}
                      </span>
                    </div>
                  </>
                )}
                <div className="flex justify-between font-bold text-lg border-t pt-2">
                  <span>Total</span>
                  <span>
                    {formatCurrency(
                      finalAmount,
                      activeDiscount?.currency || currency
                    )}
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Payment */}
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Discount Code</CardTitle>
              </CardHeader>
              <CardContent>
                {activeDiscount ? (
                  <div className="flex items-center justify-between p-3 bg-green-50 border border-green-200 rounded-lg">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-5 w-5 text-green-600" />
                      <div>
                        <p className="font-medium text-green-900">
                          {activeDiscount.code}
                        </p>
                        <p className="text-sm text-green-700">
                          {activeDiscount.discountPercentage}% off applied
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={validatingDiscount || initiating}
                      onClick={() => {
                        discountValidationSeq.current++;
                        setValidatingDiscount(false);
                        setAppliedDiscount(null);
                        setRejectedDiscountKey(null);
                        setDiscountCode('');
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <Input
                      placeholder="Enter discount code"
                      value={discountCode}
                      onChange={(e) =>
                        setDiscountCode(e.target.value.toUpperCase())
                      }
                      disabled={validatingDiscount || initiating}
                    />
                    <Button
                      variant="outline"
                      onClick={() => handleApplyDiscount()}
                      disabled={validatingDiscount || initiating || !discountCode.trim()}
                    >
                      {validatingDiscount ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        'Apply'
                      )}
                    </Button>
                  </div>
                )}
                <p className="mt-2.5 text-xs text-muted-foreground">
                  {compareAtInCurrency !== null
                    ? 'Promo codes apply on top of the sale price. One code per checkout.'
                    : 'One discount code may be applied per checkout.'}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Payment Method</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {availableCurrencies.length > 1 && (
                  <div>
                    <p className="text-sm font-medium mb-2">Pay in</p>
                    <div className="grid grid-cols-2 gap-2">
                      {availableCurrencies.map((c) => {
                        const detail = priceDetails[c];
                        return (
                          <button
                            key={c}
                            type="button"
                            disabled={validatingDiscount || initiating}
                            onClick={() => handleCurrencyChange(c)}
                            className={`rounded-lg border px-3 py-2.5 text-sm font-semibold transition-colors ${
                              currency === c
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-input bg-background hover:bg-muted'
                            }`}
                          >
                            <div>
                              {c === 'USD' ? 'USD ($)' : 'NGN (₦)'} —{' '}
                              {formatCurrency(prices[c], c)}
                            </div>
                            {detail?.compareAtAmount != null &&
                              detail.discountPercent != null && (
                                <div className="mt-0.5 flex items-center justify-center gap-1.5 text-xs font-normal">
                                  <span className="line-through text-muted-foreground">
                                    {formatCurrency(detail.compareAtAmount, c)}
                                  </span>
                                  <span className="font-bold text-emerald-700">
                                    {detail.discountPercent}% off
                                  </span>
                                </div>
                              )}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-xs text-muted-foreground mt-2">
                      Choose the currency you want to pay in. Each price is
                      set separately — no conversion.
                    </p>
                  </div>
                )}

                <div className="p-4 border rounded-lg bg-muted/50">
                  <p className="font-medium">Paystack</p>
                  <p className="text-sm text-muted-foreground">
                    Pay securely with card, bank transfer, or USSD
                  </p>
                </div>

                <Button
                  className="w-full"
                  size="lg"
                  onClick={handlePaystackPayment}
                  disabled={
                    processing ||
                    initiating ||
                    validatingDiscount ||
                    checkingEnrolment ||
                    Boolean(enrolmentCheckError) ||
                    !hasAvailablePrice
                  }
                >
                  {initiating ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Initializing payment...
                    </>
                  ) : !hasAvailablePrice ? (
                    <>Course pricing unavailable</>
                  ) : finalAmount === 0 ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 mr-2" />
                      Complete Free Enrolment
                    </>
                  ) : (
                    <>
                      <Lock className="h-4 w-4 mr-2" />
                      Pay{' '}
                      {formatCurrency(
                        finalAmount,
                        activeDiscount?.currency || currency
                      )}
                    </>
                  )}
                </Button>

                {enrolmentCheckError && (
                  <p className="text-sm text-red-600 text-center">
                    {enrolmentCheckError} Please refresh the page before paying,
                    so you are not charged twice.
                  </p>
                )}
                <p className="text-xs text-muted-foreground text-center">
                  Your payment is processed securely by Paystack. You will be
                  enrolled automatically once your payment is verified.
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
