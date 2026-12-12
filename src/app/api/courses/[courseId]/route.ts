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
    .select('id, title, slug, short_description, image_url, price, currency, mode, duration_text, course_prices(currency, amount)')
    .eq('status', 'published');
  const { data: course } = await (
    UUID_RE.test(courseId)
      ? courseQuery.eq('id', courseId)
      : courseQuery.eq('slug', courseId)
  ).maybeSingle();

  if (course) {
    return NextResponse.json(course);
  }

  return NextResponse.json({ error: 'Course not found' }, { status: 404 });
}
