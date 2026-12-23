'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/roles';
import { writeAuditLog } from '@/lib/audit';
import { encodeBlockNoteBody, slugify } from '@/lib/blog-body';
import { createBlogPreviewToken } from '@/lib/blog-preview';

/**
 * Blog publishing for blog.jpsmartsolutions.com.
 *
 * Normal route, unchanged: Academy admin (this section) -> Supabase
 * `blog_posts` -> blog site reads published rows. Only admin and
 * super_admin may write; the blog_posts RLS policies (admin full access,
 * public read of published only) are the backstop.
 */

export type BlogPostInput = {
  id?: string;
  title: string;
  slug: string;
  excerpt: string;
  category: string;
  author: string;
  coverImage: string;
  seoTitle: string;
  seoDescription: string;
  status: 'draft' | 'published';
  blocks: unknown;
};

function clean(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max);
}

export async function saveBlogPost(
  input: BlogPostInput
): Promise<{ id: string; slug: string }> {
  const caller = await requireRole(['admin', 'super_admin']);

  const title = clean(input.title, 300);
  const excerpt = clean(input.excerpt, 600);
  const category = clean(input.category, 120) || 'General';
  const author = clean(input.author, 160) || 'JP Smart Solutions Ltd';
  const slug = slugify(clean(input.slug, 160) || title);
  const status = input.status === 'published' ? 'published' : 'draft';

  if (!title) throw new Error('Title is required.');
  if (!excerpt) throw new Error('Excerpt is required.');
  if (!slug) throw new Error('Slug is required.');
  if (!Array.isArray(input.blocks) || input.blocks.length === 0) {
    throw new Error('Article body is empty.');
  }
  const coverImage = clean(input.coverImage, 1000);
  if (coverImage && !/^https?:\/\//i.test(coverImage)) {
    throw new Error('Cover image must be an http(s) URL.');
  }

  const supabase = await createClient();
  const row = {
    title,
    slug,
    excerpt,
    body: encodeBlockNoteBody(input.blocks),
    cover_image: coverImage || null,
    category,
    author,
    status,
    seo_title: clean(input.seoTitle, 300) || null,
    seo_description: clean(input.seoDescription, 600) || null,
  };

  let id = input.id;
  if (id) {
    const { data: existing } = await supabase
      .from('blog_posts')
      .select('published_at')
      .eq('id', id)
      .single();
    const { data: updated, error } = await supabase
      .from('blog_posts')
      .update({
        ...row,
        published_at:
          status === 'published'
            ? (existing?.published_at ?? new Date().toISOString())
            : (existing?.published_at ?? null),
      })
      .eq('id', id)
      .select('id');
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) {
      throw new Error('Post not found. It may have been deleted.');
    }
  } else {
    const { data, error } = await supabase
      .from('blog_posts')
      .insert({
        ...row,
        published_at: status === 'published' ? new Date().toISOString() : null,
      })
      .select('id')
      .single();
    if (error) throw new Error(error.message);
    id = data.id as string;
  }

  await writeAuditLog(caller.userId, 'blog_post_saved', 'blog_posts', id, {
    slug,
    status,
  });
  revalidatePath('/admin/blog');
  return { id: id as string, slug };
}

export async function deleteBlogPost(id: string): Promise<void> {
  const caller = await requireRole(['admin', 'super_admin']);
  const supabase = await createClient();
  const { data: deleted, error } = await supabase
    .from('blog_posts')
    .delete()
    .eq('id', id)
    .select('id');
  if (error) throw new Error(error.message);
  if (!deleted || deleted.length === 0) {
    throw new Error('Post not found. It may have been deleted.');
  }
  await writeAuditLog(caller.userId, 'blog_post_deleted', 'blog_posts', id);
  revalidatePath('/admin/blog');
}


/**
 * Creates a short-lived signed preview link for one saved post.
 * Admin/super_admin + MFA are enforced by requireRole before signing.
 * The token is bound to this post id and slug and expires in 15 minutes.
 * The blog site cannot read drafts itself; it forwards the token to
 * /api/blog-preview, which verifies it before returning the draft.
 */
export async function createBlogPreviewUrl(id: string): Promise<string> {
  const caller = await requireRole(['admin', 'super_admin']);
  const cleanId = clean(id, 80);
  if (!cleanId) throw new Error('Post not found.');
  const supabase = await createClient();
  const { data: post, error } = await supabase
    .from('blog_posts')
    .select('id,slug,status')
    .eq('id', cleanId)
    .single();
  if (error || !post) throw new Error('Post not found. It may have been deleted.');
  const token = await createBlogPreviewToken(post.id as string, post.slug as string);
  await writeAuditLog(caller.userId, 'blog_preview_created', 'blog_posts', post.id as string, {
    slug: post.slug,
    status: post.status,
  });
  return `https://blog.jpsmartsolutions.com/preview/${encodeURIComponent(post.slug as string)}?token=${encodeURIComponent(token)}`;
}
