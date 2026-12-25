import { NextResponse } from 'next/server';
import { verifyBlogPreviewToken } from '@/lib/blog-preview';
import { createAdminClient } from '@/lib/supabase/server';
import {
  BLOG_BASE_SELECT,
  BLOG_EXTENDED_SELECT,
  isMissingBlogSchemaError,
} from '@/lib/blog-admin';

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
    // Extended fields (tags, FAQ, author profile, SEO extras, ...) so the
    // blog preview can render exactly what publishing will show. Before
    // the blog-admin migration those columns do not exist; fall back to
    // the base columns instead of failing every preview.
    let result = await supabase
      .from('blog_posts')
      .select(BLOG_EXTENDED_SELECT)
      .eq('id', payload.id)
      .eq('slug', payload.slug)
      .maybeSingle();
    if (result.error && isMissingBlogSchemaError(result.error)) {
      result = await supabase
        .from('blog_posts')
        .select(BLOG_BASE_SELECT)
        .eq('id', payload.id)
        .eq('slug', payload.slug)
        .maybeSingle();
    }
    const post = result.data as { status?: string } | null;
    // A trashed post is never previewable, even with a token minted
    // before it was trashed.
    if (result.error || !post || post.status === 'trash') {
      return NextResponse.json({ error: 'Not found' }, { status: 404, headers: HEADERS });
    }
    return NextResponse.json({ post }, { headers: HEADERS });
  } catch {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: HEADERS });
  }
}
