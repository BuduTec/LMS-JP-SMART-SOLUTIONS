import { type NextRequest, NextResponse } from 'next/server';
import { createPublicClient } from '@/lib/supabase/server';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ courseId: string }> }
) {
  const { courseId } = await params;

  // Database only (Phase 1): no seeded-course fallback.
  const supabase = createPublicClient();
  // Published courses only: this endpoint is unauthenticated, so draft
  // and coming_soon courses must not be exposed (Hydrogen audit,
  // 12 Dec 2026). Branch on UUID vs slug — mixing id.eq.<slug> into an
  // .or() filter makes Postgres reject the query (22P02 invalid uuid).
  const courseQuery = supabase
    .from('courses')
    .select('id, title, slug, short_description, image_url, price, currency, mode, duration_text, course_prices(currency, amount, compare_at_amount)')
    .eq('status', 'published');
  const { data: course } = await (
    UUID_RE.test(courseId)
      ? courseQuery.eq('id', courseId)
      : courseQuery.eq('slug', courseId)
  ).maybeSingle();

  if (course) {
    // Sanitise embedded prices: only known currencies with a positive
    // sale amount, and a compare-at price only when it strictly exceeds
    // the sale price. Never leak malformed rows to the public API.
    const rawPrices = Array.isArray(
      (course as { course_prices?: unknown }).course_prices
    )
      ? (course as {
          course_prices: Array<{
            currency?: unknown;
            amount?: unknown;
            compare_at_amount?: unknown;
          }>;
        }).course_prices
      : [];
    const sanitizedPrices = rawPrices
      .map((row) => {
        if (row.currency !== 'USD' && row.currency !== 'NGN') return null;
        const amount = Number(row.amount);
        if (!Number.isFinite(amount) || amount <= 0) return null;
        const rawCompareAt =
          row.compare_at_amount !== null &&
          row.compare_at_amount !== undefined
            ? Number(row.compare_at_amount)
            : null;
        const compareAt =
          rawCompareAt !== null &&
          Number.isFinite(rawCompareAt) &&
          rawCompareAt > amount
            ? rawCompareAt
            : null;
        return {
          currency: row.currency,
          amount,
          compare_at_amount: compareAt,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    return NextResponse.json({
      ...course,
      course_prices: sanitizedPrices,
    });
  }

  return NextResponse.json({ error: 'Course not found' }, { status: 404 });
}
