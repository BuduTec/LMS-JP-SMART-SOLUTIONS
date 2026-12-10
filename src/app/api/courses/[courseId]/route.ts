import { type NextRequest, NextResponse } from 'next/server';
import { createPublicClient } from '@/lib/supabase/server';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ courseId: string }> }
) {
  const { courseId } = await params;

  // Database only (Phase 1): no seeded-course fallback.
  const supabase = createPublicClient();
  const { data: course } = await supabase
    .from('courses')
    .select('id, title, slug, short_description, image_url, price, currency, mode, duration_text, course_prices(currency, amount)')
    .or(`id.eq.${courseId},slug.eq.${courseId}`)
    .maybeSingle();

  if (course) {
    return NextResponse.json(course);
  }

  return NextResponse.json({ error: 'Course not found' }, { status: 404 });
}
