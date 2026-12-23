import { NextResponse } from 'next/server';
import { verifyBlogPreviewToken } from '@/lib/blog-preview';
import { createAdminClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const HEADERS = {
  'Cache-Control': 'no-store, private',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Referrer-Policy': 'no-referrer',
};

/**
 * Server-to-server draft preview exchange.
 *
 * The public blog has only the anon key and RLS exposes published rows
 * only, so it cannot read drafts. An admin first creates a signed,
 * expiring, post-bound token in the Academy admin. The blog forwards
 * that token here; only a valid token returns that one post. Every
 * failure is the same 404 so the endpoint does not confirm drafts.
 */
export async function POST(request: Request) {
  let token: unknown;
  try {
    const body = (await request.json()) as { token?: unknown };
    token = body?.token;
  } catch {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: HEADERS });
  }

  const payload = await verifyBlogPreviewToken(token);
  if (!payload) {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: HEADERS });
  }

  try {
    const supabase = await createAdminClient();
    const { data: post, error } = await supabase
      .from('blog_posts')
      .select('id,title,slug,excerpt,body,cover_image,category,author,status,seo_title,seo_description,published_at,created_at')
      .eq('id', payload.id)
      .eq('slug', payload.slug)
      .single();
    if (error || !post) {
      return NextResponse.json({ error: 'Not found' }, { status: 404, headers: HEADERS });
    }
    return NextResponse.json({ post }, { headers: HEADERS });
  } catch {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: HEADERS });
  }
}
