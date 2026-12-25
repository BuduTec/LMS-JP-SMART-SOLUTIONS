import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/roles';
import { writeAuditLog } from '@/lib/audit';
import { buildCsvDocument } from '@/lib/csv';
import { sanitizePostgrestSearch } from '@/lib/admin-ops-validation';
import {
  BLOG_BASE_SELECT,
  BLOG_EXTENDED_SELECT,
  blogCapability,
  isBlogStatus,
  isMissingBlogSchemaError,
} from '@/lib/blog-admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Blog export for Publishers (super_admin) only. Editors cannot bulk
 * export drafts. Supports the same q/status/category/tag filters as the
 * admin list. CSV carries metadata (no article body); JSON carries the
 * full rows including body, FAQ and references.
 * Before the blog-admin migration, exports fall back to base columns.
 */
export async function GET(request: Request) {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Forbidden' },
      { status: 403 }
    );
  }
  if (blogCapability(caller.role) !== 'publisher') {
    await writeAuditLog(caller.userId, 'blog_post_exported', 'blog_posts', undefined, {
      reason: 'editor_not_publisher',
    }, { outcome: 'denied', actorRole: caller.role });
    return NextResponse.json(
      { error: 'Only a Publisher (super_admin) can export blog posts.' },
      { status: 403 }
    );
  }

  const url = new URL(request.url);
  const format = url.searchParams.get('format') === 'json' ? 'json' : 'csv';
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 120);
  const statusParam = url.searchParams.get('status') ?? '';
  const category = (url.searchParams.get('category') ?? '').trim().slice(0, 120);
  const tag = (url.searchParams.get('tag') ?? '').trim().slice(0, 60);

  const supabase = await createClient();

  async function fetchPosts(extended: boolean) {
    let builder = supabase
      .from('blog_posts')
      .select(extended ? BLOG_EXTENDED_SELECT : BLOG_BASE_SELECT);
    if (isBlogStatus(statusParam)) builder = builder.eq('status', statusParam);
    if (category) builder = builder.eq('category', category);
    if (extended && tag) builder = builder.contains('tags', [tag]);
    if (query) {
      const term = sanitizePostgrestSearch(query);
      if (term) {
        builder = builder.or(
          `title.ilike.%${term}%,slug.ilike.%${term}%,excerpt.ilike.%${term}%,author.ilike.%${term}%,category.ilike.%${term}%`
        );
      }
    }
    return builder.order('created_at', { ascending: false }).limit(1000);
  }

  let migrationPending = false;
  let result = await fetchPosts(true);
  if (result.error && isMissingBlogSchemaError(result.error)) {
    migrationPending = true;
    result = await fetchPosts(false);
  }
  if (result.error) {
    return NextResponse.json({ error: result.error.message }, { status: 500 });
  }
  const posts = (result.data ?? []) as unknown as Record<string, unknown>[];

  await writeAuditLog(caller.userId, 'blog_post_exported', 'blog_posts', undefined, {
    format,
    rows: posts.length,
    status: statusParam || null,
    category: category || null,
    tag: tag || null,
    hasQuery: Boolean(query),
    migrationPending,
  });

  const date = new Date().toISOString().slice(0, 10);
  if (format === 'json') {
    return new NextResponse(
      JSON.stringify({ exported_at: new Date().toISOString(), migrationPending, posts }, null, 2),
      {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="blog-posts-${date}.json"`,
          'Cache-Control': 'private, no-store',
        },
      }
    );
  }

  const headers = [
    'id', 'title', 'slug', 'status', 'category', 'tags', 'series', 'series_order',
    'author', 'excerpt', 'cover_image', 'cover_alt', 'seo_title', 'seo_description',
    'focus_keyword', 'canonical_url', 'noindex', 'og_title', 'og_description',
    'og_image_url', 'cta_label', 'cta_url', 'views_count', 'published_at',
    'created_at', 'updated_at',
  ];
  const rows = posts.map((post) =>
    headers.map((header) => {
      const value = post[header];
      if (Array.isArray(value)) return value.join('; ');
      if (value === null || value === undefined) return '';
      return String(value);
    })
  );
  return new NextResponse(buildCsvDocument(headers, rows), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="blog-posts-${date}.csv"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
