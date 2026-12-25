'use server';

import { revalidatePath } from 'next/cache';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/roles';
import { writeAuditLog } from '@/lib/audit';
import { encodeBlockNoteBody, slugify } from '@/lib/blog-body';
import { createBlogPreviewToken } from '@/lib/blog-preview';
import {
  BLOG_BASE_SELECT,
  BLOG_EXTENDED_SELECT,
  blogCapability,
  blogPermissionError,
  canSaveBlogPost,
  isBlogStatus,
  isValidBlogUrl,
  isMissingBlogSchemaError,
  parseFaq,
  parseReferences,
  parseTags,
  previewSaveStatus,
  validateBlogBlocks,
  validateBlogSnapshot,
  type BlogPostSnapshot,
  type BlogStatus,
} from '@/lib/blog-admin';

/**
 * Blog publishing for blog.jpsmartsolutions.com.
 *
 * Route: Academy admin (this section) -> Supabase `blog_posts` -> blog
 * site reads published, due rows. Workflow statuses: draft, in_review,
 * approved, scheduled (future published_at), published, archived, trash.
 *
 * Permissions (existing roles, see docs/blog-admin.md):
 *   admin = Editor, super_admin = Publisher. Enforced here, in RLS, and
 *   by the blog_posts_workflow_guard trigger from migration
 *   20261225000001_blog_admin_workflow.sql.
 *
 * Graceful degradation: if that migration has not been applied, saves
 * fall back to the base columns (draft/published only) and report
 * migrationPending + warnings instead of failing or silently dropping
 * the extended fields. Workflow statuses beyond draft/published refuse
 * with a clear "apply the migration" error rather than demoting the post.
 */

export type BlogPostInput = BlogPostSnapshot & {
  id?: string;
  /**
   * "preview" saves content for a preview link and must never change
   * workflow state: the server ignores the requested status and
   * publish date, keeps the saved status (Draft for a new post), and
   * refuses to save over a Published or Trashed post. Only an explicit
   * "save" (the default) may apply the selected status, so selecting
   * Published and clicking Preview can never publish.
   */
  intent?: 'save' | 'preview';
};

export type SaveBlogPostResult = {
  id: string;
  slug: string;
  status: BlogStatus;
  migrationPending: boolean;
  warnings: string[];
};

const MIGRATION_HINT =
  'Apply supabase/migrations/20261225000001_blog_admin_workflow.sql to this Supabase project, then retry.';

function clean(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max);
}

function cleanUrl(value: unknown, label: string): string {
  const url = clean(value, 1000);
  if (url && !isValidBlogUrl(url)) {
    throw new Error(
      `${label} must be an https:// URL or a site-relative path starting with a single slash.`
    );
  }
  return url;
}

/** 1 MiB, matching the database cap on blog_posts.body and snapshots. */
const MAX_BODY_BYTES = 1_048_576;

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Validate the BlockNote document before it is stored: allowed block
 * types and props, https/site-relative link and media URLs with no
 * credentials, bounded depth/count (validateBlogBlocks in
 * src/lib/blog-admin.ts), plus the serialized 1 MiB body cap. The
 * database triggers enforce the same rules for direct PostgREST
 * writes to blog_posts.body and version snapshots.
 */
function validateBlocks(blocks: unknown): string | null {
  const shapeError = validateBlogBlocks(blocks);
  if (shapeError) return shapeError;
  let serialized: string;
  try {
    serialized = encodeBlockNoteBody(blocks);
  } catch {
    return 'Article body could not be serialized.';
  }
  if (byteLength(serialized) > MAX_BODY_BYTES) {
    return 'Article body is too large (over 1 MiB). Shorten it or split the post.';
  }
  return null;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Fetch one post with extended columns, falling back to base columns. */
async function fetchPost(
  supabase: Supabase,
  id: string
): Promise<{ post: Record<string, unknown> | null; migrationPending: boolean }> {
  const extended = await supabase
    .from('blog_posts')
    .select(BLOG_EXTENDED_SELECT)
    .eq('id', id)
    .maybeSingle();
  if (!extended.error) {
    return {
      post: (extended.data as unknown as Record<string, unknown>) ?? null,
      migrationPending: false,
    };
  }
  if (!isMissingBlogSchemaError(extended.error)) {
    throw new Error(extended.error.message);
  }
  const base = await supabase
    .from('blog_posts')
    .select(BLOG_BASE_SELECT)
    .eq('id', id)
    .maybeSingle();
  if (base.error) throw new Error(base.error.message);
  return { post: (base.data as unknown as Record<string, unknown>) ?? null, migrationPending: true };
}

/**
 * Slug redirects are written only by the database trigger
 * blog_posts_record_slug_redirect (migration 20261225000001): a rename
 * records old -> new, flattens chains and clears a redirect starting
 * at the new slug, atomically with the post update. Authenticated
 * clients have no INSERT/UPDATE/DELETE grant on blog_slug_redirects,
 * so an Editor cannot fabricate a redirect through direct PostgREST
 * calls. The app only pre-checks slug claims and verifies the result.
 *
 * A slug that is the old_slug of another post's redirect is a live
 * redirect source: an Editor may not claim it for a new or renamed
 * post (that would shadow or destroy the redirect); a Publisher may,
 * and the trigger then removes the stale redirect. Renaming a post
 * back to its own former slug is always allowed.
 */
async function assertSlugNotRedirectClaim(
  supabase: Supabase,
  slug: string,
  postId: string | null,
  capability: string
): Promise<void> {
  const { data, error } = await supabase
    .from('blog_slug_redirects')
    .select('post_id')
    .eq('old_slug', slug)
    .maybeSingle();
  if (error) {
    // Migration not applied: no redirects table, nothing to claim.
    if (isMissingBlogSchemaError(error)) return;
    throw new Error(`Could not check slug redirects: ${error.message}`);
  }
  if (data && data.post_id !== postId && capability !== 'publisher') {
    throw new Error(
      `Slug "${slug}" was previously used by another post and redirects to it. Choose a different slug, or ask a Publisher (super_admin) to release it.`
    );
  }
}

/** Verify the database trigger recorded a rename redirect. */
async function verifySlugRedirect(
  supabase: Supabase,
  oldSlug: string,
  newSlug: string,
  warnings: string[]
): Promise<void> {
  const { data, error } = await supabase
    .from('blog_slug_redirects')
    .select('new_slug')
    .eq('old_slug', oldSlug)
    .maybeSingle();
  if (error) {
    warnings.push(
      isMissingBlogSchemaError(error)
        ? `Slug changed from "${oldSlug}" but no redirect was recorded because the blog-admin migration is not applied yet. ${MIGRATION_HINT}`
        : `Slug changed from "${oldSlug}", but checking the redirect failed: ${error.message}`
    );
    return;
  }
  if (!data || data.new_slug !== newSlug) {
    warnings.push(
      `Slug changed from "${oldSlug}", but no redirect to "${newSlug}" was recorded. Check blog_slug_redirects; the old URL may 404.`
    );
  }
}

/** Warn if a stale redirect still starts at a newly claimed slug. */
async function warnStaleRedirect(
  supabase: Supabase,
  slug: string,
  warnings: string[]
): Promise<void> {
  const { data, error } = await supabase
    .from('blog_slug_redirects')
    .select('id')
    .eq('old_slug', slug)
    .maybeSingle();
  if (!error && data) {
    warnings.push(
      `A redirect from "${slug}" still exists, so the live URL may be redirected away once published. This clears automatically once the blog-admin migration is applied; until then a Publisher must remove it from blog_slug_redirects.`
    );
  }
}

async function recordVersion(
  supabase: Supabase,
  postId: string,
  userId: string,
  source: 'autosave' | 'manual_save' | 'clone' | 'restore',
  snapshot: BlogPostSnapshot
): Promise<{ ok: boolean; migrationPending: boolean; message?: string }> {
  // Same strict shape the database guard enforces, checked here so a
  // malformed snapshot fails with a readable message, not a DB error.
  const snapshotError = validateBlogSnapshot(snapshot);
  if (snapshotError) {
    return { ok: false, migrationPending: false, message: snapshotError };
  }
  const { error } = await supabase.from('blog_post_versions').insert({
    post_id: postId,
    created_by: userId,
    source,
    title: clean(snapshot.title, 300) || null,
    status: snapshot.status,
    snapshot: snapshot as unknown as Record<string, unknown>,
  });
  if (error) {
    return {
      ok: false,
      migrationPending: isMissingBlogSchemaError(error),
      message: error.message,
    };
  }
  // Retention is owned by the database prune trigger (latest 50 by
  // insertion sequence, plus the latest 20 non-autosave versions).
  // The app deliberately does not prune: an app-side delete could
  // remove manual-save history the trigger is keeping, and ordering
  // by a client-visible timestamp would let a future-dated direct
  // insert poison the history. created_at and seq are server-only.
  return { ok: true, migrationPending: false };
}

export async function saveBlogPost(input: BlogPostInput): Promise<SaveBlogPostResult> {
  const caller = await requireRole(['admin', 'super_admin']);
  const capability = blogCapability(caller.role);
  const warnings: string[] = [];

  const title = clean(input.title, 300);
  const excerpt = clean(input.excerpt, 600);
  const category = clean(input.category, 120) || 'General';
  const author = clean(input.author, 160) || 'JP Smart Solutions Ltd';
  const slug = slugify(clean(input.slug, 160) || title);
  let status: BlogStatus = isBlogStatus(input.status) ? input.status : 'draft';
  const intent = input.intent === 'preview' ? 'preview' : 'save';

  if (!title) throw new Error('Title is required.');
  if (!excerpt) throw new Error('Excerpt is required.');
  if (!slug) throw new Error('Slug is required.');
  const blocksError = validateBlocks(input.blocks);
  if (blocksError) throw new Error(blocksError);

  const supabase = await createClient();

  let existing: Record<string, unknown> | null = null;
  let migrationPending = false;
  if (input.id) {
    const fetched = await fetchPost(supabase, input.id);
    existing = fetched.post;
    migrationPending = fetched.migrationPending;
    if (!existing) throw new Error('Post not found. It may have been deleted.');
  }
  const fromStatus: BlogStatus | null = existing
    ? isBlogStatus(existing.status)
      ? existing.status
      : 'draft'
    : null;

  if (intent === 'preview') {
    // Preview must never publish, schedule, archive, trash or
    // unpublish: ignore the selected status entirely and keep the
    // saved one (Draft for a new post). Published/Trashed posts are
    // previewed as stored, so saving over them is refused here even
    // if a client asks. Publishing stays an explicit Save action.
    const previewStatus = previewSaveStatus(fromStatus);
    if (previewStatus === null) {
      throw new Error(
        fromStatus === 'trash'
          ? 'Restore the post from Trash before previewing it.'
          : 'This post is Published. Preview shows the saved published version; unsaved edits are not saved or included.'
      );
    }
    status = previewStatus;
  }

  if (!canSaveBlogPost(capability, fromStatus, status)) {
    throw new Error(blogPermissionError(capability, fromStatus, status));
  }

  // Slug collision check (also covers projects without the unique index).
  const { data: slugOwner } = await supabase
    .from('blog_posts')
    .select('id')
    .eq('slug', slug)
    .maybeSingle();
  if (slugOwner && slugOwner.id !== input.id) {
    throw new Error(`Slug "${slug}" is already used by another post. Choose a different slug.`);
  }
  // An Editor cannot claim a slug another post's redirect starts from
  // (the database guard enforces the same rule for direct writes).
  if (!existing || existing.slug !== slug) {
    await assertSlugNotRedirectClaim(supabase, slug, input.id ?? null, capability);
  }

  // Publish date rules. Scheduling is published_at in the future with
  // status scheduled; publishing with a future date would hide the post
  // with no promotion path, so it is refused in favour of scheduling.
  const now = Date.now();
  const existingPublishedAt =
    typeof existing?.published_at === 'string' ? existing.published_at : null;
  let publishedAt: string | null = existingPublishedAt;
  // A preview save also keeps the stored publish date: changing the
  // date field and clicking Preview must not reschedule the post.
  const requestedAt =
    intent === 'preview' || !input.published_at ? null : new Date(input.published_at);
  if (requestedAt && Number.isNaN(requestedAt.getTime())) {
    throw new Error('Publish date is not a valid date.');
  }
  if (status === 'scheduled') {
    const when = requestedAt ?? (existingPublishedAt ? new Date(existingPublishedAt) : null);
    if (!when || when.getTime() <= now) {
      throw new Error(
        intent === 'preview'
          ? 'This scheduled post is due. Publish it or reschedule it with Save before previewing edits; Preview does not change its status or date.'
          : 'Scheduling needs a publish date in the future.'
      );
    }
    publishedAt = when.toISOString();
  } else if (status === 'published') {
    if (requestedAt && requestedAt.getTime() > now + 60_000) {
      throw new Error(
        'Publish date is in the future. Use Schedule instead so the post goes live automatically at that time.'
      );
    }
    publishedAt = requestedAt
      ? requestedAt.toISOString()
      : existingPublishedAt && new Date(existingPublishedAt).getTime() <= now
        ? existingPublishedAt
        : new Date(now).toISOString();
  } else if (capability === 'publisher' && requestedAt) {
    // A Publisher may set a planned date while the post is still in the
    // workflow. Editors keep whatever date was already stored (the DB
    // trigger enforces the same rule).
    publishedAt = requestedAt.toISOString();
  }

  const snapshot: BlogPostSnapshot = {
    title,
    slug,
    excerpt,
    category,
    author,
    cover_image: cleanUrl(input.cover_image, 'Cover image'),
    cover_alt: clean(input.cover_alt, 300),
    seo_title: clean(input.seo_title, 300),
    seo_description: clean(input.seo_description, 600),
    status,
    published_at: publishedAt,
    tags: parseTags(input.tags),
    series: clean(input.series, 160),
    series_order:
      input.series_order === null || input.series_order === undefined
        ? null
        : Math.min(100_000, Math.max(0, Math.floor(Number(input.series_order)) || 0)),
    faq: parseFaq(input.faq),
    reference_links: parseReferences(input.reference_links),
    cta_label: clean(input.cta_label, 120),
    cta_url: cleanUrl(input.cta_url, 'CTA link'),
    author_title: clean(input.author_title, 160),
    author_bio: clean(input.author_bio, 1000),
    author_avatar_url: cleanUrl(input.author_avatar_url, 'Author avatar'),
    author_url: cleanUrl(input.author_url, 'Author link'),
    focus_keyword: clean(input.focus_keyword, 120),
    canonical_url: cleanUrl(input.canonical_url, 'Canonical URL'),
    noindex: Boolean(input.noindex),
    og_title: clean(input.og_title, 300),
    og_description: clean(input.og_description, 600),
    og_image_url: cleanUrl(input.og_image_url, 'OG image'),
    blocks: input.blocks,
  };

  const baseRow = {
    title,
    slug,
    excerpt,
    body: encodeBlockNoteBody(input.blocks),
    cover_image: snapshot.cover_image || null,
    category,
    author,
    status,
    seo_title: snapshot.seo_title || null,
    seo_description: snapshot.seo_description || null,
    published_at: publishedAt,
  };
  const extendedRow = {
    ...baseRow,
    cover_alt: snapshot.cover_alt || null,
    tags: snapshot.tags,
    series: snapshot.series || null,
    series_order: snapshot.series_order,
    faq: snapshot.faq,
    reference_links: snapshot.reference_links,
    cta_label: snapshot.cta_label || null,
    cta_url: snapshot.cta_url || null,
    author_title: snapshot.author_title || null,
    author_bio: snapshot.author_bio || null,
    author_avatar_url: snapshot.author_avatar_url || null,
    author_url: snapshot.author_url || null,
    focus_keyword: snapshot.focus_keyword || null,
    canonical_url: snapshot.canonical_url || null,
    noindex: snapshot.noindex,
    og_title: snapshot.og_title || null,
    og_description: snapshot.og_description || null,
    og_image_url: snapshot.og_image_url || null,
    trashed_at: status === 'trash' ? new Date(now).toISOString() : null,
  };

  async function write(row: Record<string, unknown>) {
    if (input.id) {
      return supabase.from('blog_posts').update(row).eq('id', input.id).select('id');
    }
    return supabase.from('blog_posts').insert(row).select('id');
  }

  let result = await write(extendedRow);
  if (result.error && isMissingBlogSchemaError(result.error)) {
    migrationPending = true;
    if (status !== 'draft' && status !== 'published') {
      throw new Error(
        `Status "${status}" needs the blog-admin migration, which is not applied yet. The post was not changed. ${MIGRATION_HINT}`
      );
    }
    warnings.push(
      `Saved with base fields only: tags, series, FAQ, references, CTA, author profile, SEO extras, cover alt and version history need the blog-admin migration. ${MIGRATION_HINT}`
    );
    result = await write(baseRow);
  }
  if (result.error) {
    if (result.error.code === '23514' && status !== 'draft' && status !== 'published') {
      throw new Error(
        `The database rejected status "${status}", which means the blog-admin migration is not applied yet. ${MIGRATION_HINT}`
      );
    }
    throw new Error(result.error.message);
  }
  // A zero-row update (deleted meanwhile, or RLS refusing the row) is a
  // failure, not a save: do not record a redirect, version or audit row
  // for a change that never landed.
  const savedId = result.data?.[0]?.id as string | undefined;
  if (!savedId) {
    throw new Error(
      'Post not found. It may have been deleted, or you may no longer have permission to edit it. Nothing was saved.'
    );
  }

  if (!existing) {
    // A Publisher claiming a former redirect slug has the stale
    // redirect removed by the database trigger; warn if it is still
    // there (migration not applied yet).
    await warnStaleRedirect(supabase, slug, warnings);
  }
  if (existing && typeof existing.slug === 'string' && existing.slug !== slug) {
    // The rename redirect is recorded by the database trigger in the
    // same transaction as the slug update; verify it landed.
    await verifySlugRedirect(supabase, existing.slug, slug, warnings);
  }

  const version = await recordVersion(supabase, savedId, caller.userId, 'manual_save', snapshot);
  if (!version.ok && !migrationPending) {
    warnings.push(`Post saved, but the version snapshot failed: ${version.message}`);
  }

  await writeAuditLog(caller.userId, 'blog_post_saved', 'blog_posts', savedId, {
    slug,
    status,
    fromStatus,
    intent,
    migrationPending,
  });
  revalidatePath('/admin/blog');
  return { id: savedId, slug, status, migrationPending, warnings };
}

/**
 * Workflow transition without editing content (list row actions):
 * approve, schedule, publish, archive, trash, restore, send back.
 */
export async function transitionBlogPost(
  id: string,
  toStatus: BlogStatus,
  publishedAt?: string | null
): Promise<{ status: BlogStatus; migrationPending: boolean; warnings: string[] }> {
  const caller = await requireRole(['admin', 'super_admin']);
  const capability = blogCapability(caller.role);
  const warnings: string[] = [];
  if (!isBlogStatus(toStatus)) throw new Error('Unknown status.');

  const supabase = await createClient();
  const { post, migrationPending } = await fetchPost(supabase, clean(id, 80));
  if (!post) throw new Error('Post not found. It may have been deleted.');
  const fromStatus: BlogStatus = isBlogStatus(post.status) ? post.status : 'draft';

  if (!canSaveBlogPost(capability, fromStatus, toStatus)) {
    throw new Error(blogPermissionError(capability, fromStatus, toStatus));
  }
  if (migrationPending && toStatus !== 'draft' && toStatus !== 'published') {
    throw new Error(
      `Status "${toStatus}" needs the blog-admin migration, which is not applied yet. ${MIGRATION_HINT}`
    );
  }

  const now = Date.now();
  const existingPublishedAt =
    typeof post.published_at === 'string' ? post.published_at : null;
  let nextPublishedAt = existingPublishedAt;
  if (toStatus === 'scheduled') {
    const when = publishedAt
      ? new Date(publishedAt)
      : existingPublishedAt
        ? new Date(existingPublishedAt)
        : null;
    if (!when || Number.isNaN(when.getTime()) || when.getTime() <= now) {
      throw new Error('Scheduling needs a publish date in the future. Open the post and set one.');
    }
    nextPublishedAt = when.toISOString();
  } else if (toStatus === 'published') {
    nextPublishedAt =
      existingPublishedAt && new Date(existingPublishedAt).getTime() <= now
        ? existingPublishedAt
        : new Date(now).toISOString();
  }

  const update: Record<string, unknown> = {
    status: toStatus,
    published_at: nextPublishedAt,
  };
  if (!migrationPending) {
    update.trashed_at = toStatus === 'trash' ? new Date(now).toISOString() : null;
  }
  let result = await supabase
    .from('blog_posts')
    .update(update)
    .eq('id', post.id as string)
    .select('id');
  if (result.error && isMissingBlogSchemaError(result.error)) {
    result = await supabase
      .from('blog_posts')
      .update({ status: toStatus, published_at: nextPublishedAt })
      .eq('id', post.id as string)
      .select('id');
  }
  if (result.error) throw new Error(result.error.message);
  if (!result.data || result.data.length === 0) {
    throw new Error('Post not found. It may have been deleted.');
  }

  await writeAuditLog(
    caller.userId,
    toStatus === 'trash'
      ? 'blog_post_trashed'
      : fromStatus === 'trash'
        ? 'blog_post_restored'
        : 'blog_post_transitioned',
    'blog_posts',
    post.id as string,
    { slug: post.slug, fromStatus, toStatus, publishedAt: nextPublishedAt }
  );
  revalidatePath('/admin/blog');
  return { status: toStatus, migrationPending, warnings };
}

/**
 * Permanent delete. Publisher only, and only from Trash (restore first
 * if it was trashed by mistake). Before the migration there is no trash
 * status, so a Publisher may still delete directly, as before.
 */
export async function deleteBlogPost(id: string): Promise<void> {
  const caller = await requireRole(['admin', 'super_admin']);
  if (blogCapability(caller.role) !== 'publisher') {
    throw new Error(
      'Only a Publisher (super_admin) can permanently delete posts. Editors can archive instead.'
    );
  }
  const supabase = await createClient();
  const { post, migrationPending } = await fetchPost(supabase, clean(id, 80));
  if (!post) throw new Error('Post not found. It may have been deleted.');
  if (!migrationPending && post.status !== 'trash') {
    throw new Error('Move the post to Trash first, then delete it permanently from Trash.');
  }
  const { data: deleted, error } = await supabase
    .from('blog_posts')
    .delete()
    .eq('id', post.id as string)
    .select('id');
  if (error) throw new Error(error.message);
  if (!deleted || deleted.length === 0) {
    throw new Error('Post not found. It may have been deleted.');
  }
  await writeAuditLog(caller.userId, 'blog_post_deleted', 'blog_posts', post.id as string, {
    slug: post.slug,
  });
  revalidatePath('/admin/blog');
}

/** Clone a post as a new draft with a unique slug. Editor or Publisher. */
export async function cloneBlogPost(
  id: string
): Promise<{ id: string; slug: string; warnings: string[] }> {
  const caller = await requireRole(['admin', 'super_admin']);
  const warnings: string[] = [];
  const supabase = await createClient();
  const { post, migrationPending } = await fetchPost(supabase, clean(id, 80));
  if (!post) throw new Error('Post not found. It may have been deleted.');
  if (post.status === 'trash') {
    throw new Error('Restore the post from Trash before cloning it.');
  }

  const baseSlug = slugify(`${String(post.slug ?? 'post')}-copy`) || 'post-copy';
  const { data: siblings } = await supabase
    .from('blog_posts')
    .select('slug')
    .like('slug', `${baseSlug}%`);
  const taken = new Set((siblings ?? []).map((row) => row.slug as string));
  // A clone slug must not claim a slug another post's redirect starts
  // from either; Editors are refused that claim by the database guard.
  const { data: redirectSlugs } = await supabase
    .from('blog_slug_redirects')
    .select('old_slug')
    .like('old_slug', `${baseSlug}%`);
  for (const row of redirectSlugs ?? []) taken.add(row.old_slug as string);
  let slug = baseSlug;
  for (let n = 2; taken.has(slug); n += 1) {
    slug = `${baseSlug}-${n}`;
  }

  const baseRow: Record<string, unknown> = {
    title: `${clean(post.title, 280)} (copy)`,
    slug,
    excerpt: post.excerpt ?? null,
    body: post.body ?? null,
    cover_image: post.cover_image ?? null,
    category: post.category ?? 'General',
    author: post.author ?? 'JP Smart Solutions Ltd',
    status: 'draft',
    seo_title: post.seo_title ?? null,
    seo_description: post.seo_description ?? null,
    published_at: null,
  };
  const row = migrationPending
    ? baseRow
    : {
        ...baseRow,
        cover_alt: post.cover_alt ?? null,
        tags: post.tags ?? [],
        series: post.series ?? null,
        series_order: post.series_order ?? null,
        faq: post.faq ?? [],
        reference_links: post.reference_links ?? [],
        cta_label: post.cta_label ?? null,
        cta_url: post.cta_url ?? null,
        author_title: post.author_title ?? null,
        author_bio: post.author_bio ?? null,
        author_avatar_url: post.author_avatar_url ?? null,
        author_url: post.author_url ?? null,
        focus_keyword: post.focus_keyword ?? null,
        canonical_url: null, // A clone must not canonicalise to the original.
        noindex: Boolean(post.noindex),
        og_title: post.og_title ?? null,
        og_description: post.og_description ?? null,
        og_image_url: post.og_image_url ?? null,
        views_count: 0,
        trashed_at: null,
      };

  let result = await supabase.from('blog_posts').insert(row).select('id').single();
  if (result.error && isMissingBlogSchemaError(result.error) && !migrationPending) {
    result = await supabase.from('blog_posts').insert(baseRow).select('id').single();
  }
  if (result.error) throw new Error(result.error.message);

  await warnStaleRedirect(supabase, slug, warnings);

  await writeAuditLog(caller.userId, 'blog_post_cloned', 'blog_posts', result.data.id as string, {
    fromId: post.id,
    slug,
  });
  revalidatePath('/admin/blog');
  return { id: result.data.id as string, slug, warnings };
}

/**
 * Server autosave: stores a version snapshot only. It never updates the
 * post row, so autosaving a published post cannot change the live
 * article. New posts autosave to localStorage only until first saved.
 */
export async function saveBlogAutosave(
  postId: string,
  snapshot: BlogPostSnapshot
): Promise<{ ok: boolean; migrationPending: boolean; message?: string }> {
  const caller = await requireRole(['admin', 'super_admin']);
  const capability = blogCapability(caller.role);
  if (!snapshot || typeof snapshot !== 'object') {
    return { ok: false, migrationPending: false, message: 'Nothing to autosave.' };
  }
  let snapshotBytes = 0;
  try {
    snapshotBytes = byteLength(JSON.stringify(snapshot));
  } catch {
    return { ok: false, migrationPending: false, message: 'Autosave snapshot is invalid.' };
  }
  if (snapshotBytes > MAX_BODY_BYTES) {
    return { ok: false, migrationPending: false, message: 'Autosave snapshot is too large.' };
  }
  const blocksError = validateBlocks(snapshot.blocks);
  if (blocksError) {
    return { ok: false, migrationPending: false, message: blocksError };
  }
  const supabase = await createClient();
  const { post, migrationPending } = await fetchPost(supabase, clean(postId, 80));
  if (!post) return { ok: false, migrationPending, message: 'Post not found.' };
  const fromStatus: BlogStatus = isBlogStatus(post.status) ? post.status : 'draft';
  if (fromStatus === 'trash') {
    return { ok: false, migrationPending, message: 'Trashed posts cannot be autosaved.' };
  }
  if (
    capability === 'editor' &&
    fromStatus !== 'draft' &&
    fromStatus !== 'in_review' &&
    fromStatus !== 'archived'
  ) {
    return {
      ok: false,
      migrationPending,
      message: `Editors cannot edit a ${fromStatus} post.`,
    };
  }
  // Every snapshot field is rebuilt with the same caps and URL rule as
  // a manual save; nothing is spread through unchecked, so extra or
  // mistyped fields from a hostile client are never stored. The
  // database guard (blog_snapshot_is_valid) enforces the same shape
  // for direct PostgREST inserts.
  let safeSnapshot: BlogPostSnapshot;
  try {
    const requestedAt = snapshot.published_at ? new Date(snapshot.published_at) : null;
    safeSnapshot = {
      title: clean(snapshot.title, 300),
      slug: slugify(clean(snapshot.slug, 160)),
      excerpt: clean(snapshot.excerpt, 600),
      category: clean(snapshot.category, 120),
      author: clean(snapshot.author, 160),
      cover_image: cleanUrl(snapshot.cover_image, 'Cover image'),
      cover_alt: clean(snapshot.cover_alt, 300),
      seo_title: clean(snapshot.seo_title, 300),
      seo_description: clean(snapshot.seo_description, 600),
      status: isBlogStatus(snapshot.status) ? snapshot.status : fromStatus,
      published_at:
        requestedAt && !Number.isNaN(requestedAt.getTime())
          ? requestedAt.toISOString()
          : null,
      tags: parseTags(snapshot.tags),
      series: clean(snapshot.series, 160),
      series_order:
        snapshot.series_order === null || snapshot.series_order === undefined
          ? null
          : Math.min(
              100_000,
              Math.max(0, Math.floor(Number(snapshot.series_order)) || 0)
            ),
      faq: parseFaq(snapshot.faq),
      reference_links: parseReferences(snapshot.reference_links),
      cta_label: clean(snapshot.cta_label, 120),
      cta_url: cleanUrl(snapshot.cta_url, 'CTA link'),
      author_title: clean(snapshot.author_title, 160),
      author_bio: clean(snapshot.author_bio, 1000),
      author_avatar_url: cleanUrl(snapshot.author_avatar_url, 'Author avatar'),
      author_url: cleanUrl(snapshot.author_url, 'Author link'),
      focus_keyword: clean(snapshot.focus_keyword, 120),
      canonical_url: cleanUrl(snapshot.canonical_url, 'Canonical URL'),
      noindex: Boolean(snapshot.noindex),
      og_title: clean(snapshot.og_title, 300),
      og_description: clean(snapshot.og_description, 600),
      og_image_url: cleanUrl(snapshot.og_image_url, 'OG image'),
      blocks: snapshot.blocks,
    };
  } catch (err) {
    return {
      ok: false,
      migrationPending: false,
      message: err instanceof Error ? err.message : 'Autosave snapshot is invalid.',
    };
  }
  return recordVersion(supabase, post.id as string, caller.userId, 'autosave', safeSnapshot);
}

export type BlogVersionSummary = {
  id: string;
  source: string;
  title: string | null;
  status: string | null;
  created_at: string;
};

export async function listBlogVersions(
  postId: string
): Promise<{ versions: BlogVersionSummary[]; migrationPending: boolean }> {
  await requireRole(['admin', 'super_admin']);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('blog_post_versions')
    .select('id,source,title,status,created_at')
    .eq('post_id', clean(postId, 80))
    // Insertion order (database sequence), so same-transaction
    // timestamps cannot reorder the history.
    .order('seq', { ascending: false })
    .limit(50);
  if (error) {
    if (isMissingBlogSchemaError(error)) return { versions: [], migrationPending: true };
    throw new Error(error.message);
  }
  return { versions: (data ?? []) as BlogVersionSummary[], migrationPending: false };
}

export async function getBlogVersion(
  versionId: string
): Promise<{ snapshot: BlogPostSnapshot }> {
  await requireRole(['admin', 'super_admin']);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('blog_post_versions')
    .select('snapshot')
    .eq('id', clean(versionId, 80))
    .maybeSingle();
  if (error) {
    if (isMissingBlogSchemaError(error)) {
      throw new Error(`Version history needs the blog-admin migration. ${MIGRATION_HINT}`);
    }
    throw new Error(error.message);
  }
  if (!data) throw new Error('Version not found.');
  // Never hand the editor an unchecked snapshot: one written before a
  // validation rule tightened (or by a service-role writer) must fail
  // loudly here instead of loading unsafe fields into the form.
  const snapshotError = validateBlogSnapshot(data.snapshot);
  if (snapshotError) {
    throw new Error(`This version cannot be restored: ${snapshotError}`);
  }
  return { snapshot: data.snapshot as BlogPostSnapshot };
}

/**
 * Lazy scheduling promotion, called when an admin opens the blog list.
 * The reliable paths are pg_cron (if installed) or an external scheduler
 * hitting /api/blog-publish-due; this is the safety net so a due post
 * goes live the next time anyone opens the admin. Never throws: a
 * missing RPC (migration not applied) or missing service key just means
 * nothing was promoted.
 */
export async function promoteDueBlogPosts(): Promise<{
  promoted: number;
  migrationPending: boolean;
}> {
  const caller = await requireRole(['admin', 'super_admin']);
  try {
    const admin = await createAdminClient();
    const { data, error } = await admin.rpc('publish_due_blog_posts');
    if (error) {
      return { promoted: 0, migrationPending: isMissingBlogSchemaError(error) };
    }
    const promoted = typeof data === 'number' ? data : 0;
    if (promoted > 0) {
      await writeAuditLog(caller.userId, 'blog_posts_promoted', 'blog_posts', undefined, {
        promoted,
        via: 'admin_list_lazy',
      });
    }
    return { promoted, migrationPending: false };
  } catch {
    return { promoted: 0, migrationPending: false };
  }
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
  if (post.status === 'trash') {
    throw new Error('Restore the post from Trash before previewing it.');
  }
  const token = await createBlogPreviewToken(post.id as string, post.slug as string);
  await writeAuditLog(caller.userId, 'blog_preview_created', 'blog_posts', post.id as string, {
    slug: post.slug,
    status: post.status,
  });
  return `https://blog.jpsmartsolutions.com/preview/${encodeURIComponent(post.slug as string)}?token=${encodeURIComponent(token)}`;
}
