import Link from 'next/link';
import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getCurrentAdmin } from '@/lib/current-admin';
import { BlogEditor, emptyBlogPostForm } from '@/components/admin/BlogEditor';
import {
  BLOG_BASE_SELECT,
  BLOG_EXTENDED_SELECT,
  isBlogStatus,
  isMissingBlogSchemaError,
  parseFaq,
  parseReferences,
  parseTags,
} from '@/lib/blog-admin';

export const dynamic = 'force-dynamic';

export default async function EditBlogPostPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { user, profile } = await getCurrentAdmin();
  const supabase = await createClient();

  // Extended columns first; before the blog-admin migration they do not
  // exist, so fall back to the base columns and let the editor show the
  // migration banner instead of 404ing on a real post.
  let migrationPending = false;
  let result = await supabase
    .from('blog_posts')
    .select(BLOG_EXTENDED_SELECT)
    .eq('id', id)
    .maybeSingle();
  if (result.error && isMissingBlogSchemaError(result.error)) {
    migrationPending = true;
    result = await supabase
      .from('blog_posts')
      .select(BLOG_BASE_SELECT)
      .eq('id', id)
      .maybeSingle();
  }
  const post = result.data as unknown as Record<string, unknown> | null;
  if (result.error || !post) notFound();

  const text = (key: string) =>
    typeof post[key] === 'string' ? (post[key] as string) : '';

  return (
    <div className="space-y-5">
      <div>
        <Link href="/admin/blog" className="text-sm font-bold text-jpblue hover:underline">
          &larr; Back to Blog
        </Link>
        <h1 className="mt-2 text-2xl font-extrabold text-jpdark">Edit post</h1>
      </div>
      <BlogEditor
        role={profile?.role ?? ''}
        userId={user?.id}
        migrationPending={migrationPending}
        viewsCount={
          migrationPending
            ? null
            : typeof post.views_count === 'number'
              ? post.views_count
              : 0
        }
        updatedAt={text('updated_at') || text('created_at') || null}
        initial={{
          ...emptyBlogPostForm(),
          id: post.id as string,
          title: text('title'),
          slug: text('slug'),
          excerpt: text('excerpt'),
          category: text('category'),
          author: text('author') || 'JP Smart Solutions Ltd',
          cover_image: text('cover_image'),
          cover_alt: text('cover_alt'),
          seo_title: text('seo_title'),
          seo_description: text('seo_description'),
          status: isBlogStatus(post.status) ? post.status : 'draft',
          published_at: text('published_at') || null,
          tags: parseTags(post.tags).join(', '),
          series: text('series'),
          series_order:
            typeof post.series_order === 'number' ? String(post.series_order) : '',
          faq: parseFaq(post.faq),
          reference_links: parseReferences(post.reference_links),
          cta_label: text('cta_label'),
          cta_url: text('cta_url'),
          author_title: text('author_title'),
          author_bio: text('author_bio'),
          author_avatar_url: text('author_avatar_url'),
          author_url: text('author_url'),
          focus_keyword: text('focus_keyword'),
          canonical_url: text('canonical_url'),
          noindex: Boolean(post.noindex),
          og_title: text('og_title'),
          og_description: text('og_description'),
          og_image_url: text('og_image_url'),
          body: text('body'),
        }}
      />
    </div>
  );
}
