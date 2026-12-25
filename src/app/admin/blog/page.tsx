import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { getCurrentAdmin } from '@/lib/current-admin';
import { BlogPreviewButton } from '@/components/admin/BlogPreviewButton';
import { BlogPostRowActions } from '@/components/admin/BlogPostRowActions';
import { promoteDueBlogPosts } from '@/actions/blog';
import { sanitizePostgrestSearch } from '@/lib/admin-ops-validation';
import {
  BLOG_STATUSES,
  BLOG_STATUS_BADGE,
  BLOG_STATUS_LABELS,
  blogCapability,
  isBlogStatus,
  isMissingBlogSchemaError,
  type BlogStatus,
} from '@/lib/blog-admin';

export const dynamic = 'force-dynamic';

const LIST_BASE_SELECT =
  'id,title,slug,category,author,status,published_at,created_at';
const LIST_EXTENDED_SELECT = `${LIST_BASE_SELECT},tags,series,views_count,updated_at,noindex`;

type BlogListRow = {
  id: string;
  title: string;
  slug: string;
  category: string | null;
  author: string | null;
  status: string;
  published_at: string | null;
  created_at: string | null;
  tags?: string[] | null;
  series?: string | null;
  views_count?: number | null;
  updated_at?: string | null;
  noindex?: boolean | null;
};

const SORTS = {
  newest: { label: 'Newest first', column: 'created_at', ascending: false },
  oldest: { label: 'Oldest first', column: 'created_at', ascending: true },
  updated: { label: 'Recently updated', column: 'updated_at', ascending: false },
  publish_date: { label: 'Publish date', column: 'published_at', ascending: false },
  title: { label: 'Title A-Z', column: 'title', ascending: true },
  views: { label: 'Most views', column: 'views_count', ascending: false },
} as const;

type SortKey = keyof typeof SORTS;

/**
 * Blog posts for blog.jpsmartsolutions.com, with search, workflow
 * status/category/tag filters, sorting, clone, transitions and export.
 * Reads blog_posts with the signed-in admin session; RLS gives
 * Editors/Publishers every status, the public only published and due.
 *
 * If the blog-admin migration is not applied yet, the list falls back to
 * the base columns and says so instead of breaking.
 */
export default async function AdminBlogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const param = (key: string) => {
    const value = params[key];
    return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
  };
  const query = param('q').slice(0, 120);
  const statusFilter: BlogStatus | '' = isBlogStatus(param('status'))
    ? (param('status') as BlogStatus)
    : '';
  const categoryFilter = param('category').slice(0, 120);
  const tagFilter = param('tag').slice(0, 60);
  const sortKey: SortKey =
    param('sort') in SORTS ? (param('sort') as SortKey) : 'newest';

  const { profile } = await getCurrentAdmin();
  const role = profile?.role ?? '';
  const capability = blogCapability(role);

  // Safety net for scheduling: promote anything due. The reliable paths
  // are pg_cron / an external scheduler; this makes a due post go live
  // the next time an admin opens this list. Never blocks the page.
  let promoted = 0;
  try {
    promoted = (await promoteDueBlogPosts()).promoted;
  } catch {
    promoted = 0;
  }

  const supabase = await createClient();

  async function fetchPosts(extended: boolean) {
    let builder = supabase
      .from('blog_posts')
      .select(extended ? LIST_EXTENDED_SELECT : LIST_BASE_SELECT);
    if (statusFilter) builder = builder.eq('status', statusFilter);
    if (categoryFilter) builder = builder.eq('category', categoryFilter);
    if (extended && tagFilter) builder = builder.contains('tags', [tagFilter]);
    if (query) {
      const term = sanitizePostgrestSearch(query);
      if (term) {
        builder = builder.or(
          `title.ilike.%${term}%,slug.ilike.%${term}%,excerpt.ilike.%${term}%,author.ilike.%${term}%,category.ilike.%${term}%`
        );
      }
    }
    const sort = SORTS[sortKey];
    const column =
      !extended && (sort.column === 'updated_at' || sort.column === 'views_count')
        ? 'created_at'
        : sort.column;
    return builder.order(column, { ascending: sort.ascending, nullsFirst: false }).limit(500);
  }

  let migrationPending = false;
  let result = await fetchPosts(true);
  if (result.error && isMissingBlogSchemaError(result.error)) {
    migrationPending = true;
    result = await fetchPosts(false);
  }
  const posts = (result.data ?? []) as unknown as BlogListRow[];
  const error = result.error;

  // Status counts + category list for the filter bar (unfiltered).
  const { data: allRows } = error
    ? { data: null }
    : await supabase.from('blog_posts').select('status,category').limit(2000);
  const statusCounts = new Map<string, number>();
  const categories = new Set<string>();
  for (const row of allRows ?? []) {
    statusCounts.set(row.status as string, (statusCounts.get(row.status as string) ?? 0) + 1);
    if (row.category) categories.add(row.category as string);
  }

  const exportParams = new URLSearchParams();
  if (query) exportParams.set('q', query);
  if (statusFilter) exportParams.set('status', statusFilter);
  if (categoryFilter) exportParams.set('category', categoryFilter);
  if (tagFilter) exportParams.set('tag', tagFilter);
  const exportQuery = exportParams.toString();

  const inputClass =
    'min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-jpblue focus:outline-none';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark">Blog</h1>
          <p className="text-sm text-slate-500">
            Posts publish to blog.jpsmartsolutions.com. Published, due posts are
            readable by the public blog; how soon they show there depends on the
            blog site itself. You are signed in as{' '}
            {capability === 'publisher'
              ? 'Publisher (super_admin): approve, schedule, publish, trash, export.'
              : 'Editor (admin): write, submit for review, archive. A Publisher approves and publishes.'}
          </p>
        </div>
        <span className="flex flex-wrap gap-3">
          {capability === 'publisher' && (
            <>
              <a
                href={`/api/admin/blog-export?format=csv${exportQuery ? `&${exportQuery}` : ''}`}
                className="inline-flex min-h-[44px] items-center rounded-full border border-slate-300 bg-white px-5 py-2.5 text-sm font-bold text-slate-700"
              >
                Export CSV
              </a>
              <a
                href={`/api/admin/blog-export?format=json${exportQuery ? `&${exportQuery}` : ''}`}
                className="inline-flex min-h-[44px] items-center rounded-full border border-slate-300 bg-white px-5 py-2.5 text-sm font-bold text-slate-700"
              >
                Export JSON
              </a>
            </>
          )}
          <Link
            href="/admin/blog/new"
            className="inline-flex min-h-[44px] items-center rounded-full bg-jpblue px-5 py-2.5 text-sm font-bold text-white"
          >
            New post
          </Link>
        </span>
      </div>

      {promoted > 0 && (
        <p className="rounded-2xl border border-green-300 bg-green-50 p-4 text-sm text-green-900">
          {promoted} scheduled post{promoted === 1 ? '' : 's'} reached the publish
          date and {promoted === 1 ? 'is' : 'are'} now published.
        </p>
      )}

      {migrationPending && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-bold">Blog-admin migration not applied yet.</p>
          <p className="mt-1">
            Showing base fields only. Workflow statuses beyond Draft/Published,
            scheduling, tags, views and version history need migration{' '}
            <code>20261225000001_blog_admin_workflow.sql</code> applied to this
            Supabase project.
          </p>
        </div>
      )}

      <form method="get" className="flex flex-wrap items-end gap-3">
        <div className="min-w-[220px] flex-1">
          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500" htmlFor="blog-search">
            Search title, slug, excerpt, author
          </label>
          <input
            id="blog-search"
            name="q"
            defaultValue={query}
            className={`${inputClass} w-full`}
            placeholder="Search posts"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500" htmlFor="blog-status-filter">
            Status
          </label>
          <select id="blog-status-filter" name="status" defaultValue={statusFilter} className={inputClass}>
            <option value="">All statuses</option>
            {BLOG_STATUSES.map((status) => (
              <option key={status} value={status}>
                {BLOG_STATUS_LABELS[status]}
                {statusCounts.has(status) ? ` (${statusCounts.get(status)})` : ''}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500" htmlFor="blog-category-filter">
            Category
          </label>
          <select id="blog-category-filter" name="category" defaultValue={categoryFilter} className={inputClass}>
            <option value="">All categories</option>
            {[...categories].sort().map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500" htmlFor="blog-tag-filter">
            Tag
          </label>
          <input
            id="blog-tag-filter"
            name="tag"
            defaultValue={tagFilter}
            className={inputClass}
            placeholder="Exact tag"
            disabled={migrationPending}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500" htmlFor="blog-sort">
            Sort
          </label>
          <select id="blog-sort" name="sort" defaultValue={sortKey} className={inputClass}>
            {(Object.keys(SORTS) as SortKey[]).map((key) => (
              <option key={key} value={key}>
                {SORTS[key].label}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          className="min-h-[44px] rounded-full bg-jpblue px-5 py-2.5 text-sm font-bold text-white"
        >
          Filter
        </button>
        {(query || statusFilter || categoryFilter || tagFilter) && (
          <Link
            href="/admin/blog"
            className="inline-flex min-h-[44px] items-center px-2 text-sm font-bold text-jpblue hover:underline"
          >
            Clear
          </Link>
        )}
      </form>

      {error ? (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-900">
          <p className="font-bold">Could not read blog_posts.</p>
          <p className="mt-1">{error.message}</p>
          <p className="mt-1">
            If the blog_posts migration has not been applied to this Supabase project
            yet, apply it first, then reload this page.
          </p>
        </div>
      ) : posts.length === 0 ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
          {query || statusFilter || categoryFilter || tagFilter
            ? 'No posts match these filters.'
            : 'No posts in blog_posts yet. The 11 launch articles on the blog are built into the blog site and keep showing. Write the first post here when ready.'}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Category / tags</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Publish date</th>
                <th className="px-4 py-3">Views</th>
                <th className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {posts.map((post) => {
                const status: BlogStatus = isBlogStatus(post.status)
                  ? post.status
                  : 'draft';
                return (
                  <tr key={post.id} className="border-b border-slate-100 align-top">
                    <td className="px-4 py-3 font-semibold text-jpdark">
                      {post.title}
                      <span className="block text-xs font-normal text-slate-500">
                        /blog/{post.slug}
                        {post.author ? ` · ${post.author}` : ''}
                        {post.series ? ` · Series: ${post.series}` : ''}
                        {post.noindex ? ' · Noindex' : ''}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {post.category ?? '-'}
                      {post.tags && post.tags.length > 0 && (
                        <span className="block text-xs text-slate-500">
                          {post.tags.join(', ')}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${BLOG_STATUS_BADGE[status]}`}
                      >
                        {BLOG_STATUS_LABELS[status]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-500">
                      {post.published_at
                        ? new Date(post.published_at).toLocaleString('en-GB', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })
                        : '-'}
                    </td>
                    <td className="px-4 py-3 text-slate-500">
                      {migrationPending
                        ? '-'
                        : (post.views_count ?? 0).toLocaleString('en-GB')}
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex flex-wrap items-center gap-x-3">
                        {status !== 'trash' && <BlogPreviewButton id={post.id} />}
                        <Link
                          href={`/admin/blog/${post.id}`}
                          className="inline-flex min-h-[44px] items-center px-1 font-bold text-jpblue hover:underline"
                        >
                          Edit
                        </Link>
                        <BlogPostRowActions
                          id={post.id}
                          title={post.title}
                          status={status}
                          role={role}
                        />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-xs text-slate-500">
        Views are raw increments recorded when the public blog calls the view counter
        for a published post. They are not unique visitors, and stay at zero until
        the blog calls it. See docs/blog-admin.md.
      </p>
    </div>
  );
}
