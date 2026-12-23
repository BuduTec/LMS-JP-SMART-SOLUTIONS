import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { BlogPreviewButton } from '@/components/admin/BlogPreviewButton';

export const dynamic = 'force-dynamic';

/**
 * Blog posts for blog.jpsmartsolutions.com. Reads blog_posts with the
 * signed-in admin session; RLS gives admins drafts plus published.
 * If the table is not applied yet, the error is shown plainly instead
 * of pretending the list is empty.
 */
export default async function AdminBlogPage() {
  const supabase = await createClient();
  const { data: posts, error } = await supabase
    .from('blog_posts')
    .select('id,title,slug,category,author,status,published_at,created_at')
    .order('created_at', { ascending: false });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark">Blog</h1>
          <p className="text-sm text-slate-500">
            Posts publish to blog.jpsmartsolutions.com. New posts appear
            there within 5 minutes.
          </p>
        </div>
        <Link
          href="/admin/blog/new"
          className="inline-flex min-h-[44px] items-center rounded-full bg-jpblue px-5 py-2.5 text-sm font-bold text-white"
        >
          New post
        </Link>
      </div>

      {error ? (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-900">
          <p className="font-bold">Could not read blog_posts.</p>
          <p className="mt-1">{error.message}</p>
          <p className="mt-1">
            If the blog_posts migration has not been applied to this
            Supabase project yet, apply it first, then reload this page.
          </p>
        </div>
      ) : !posts || posts.length === 0 ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
          No posts in blog_posts yet. The 11 launch articles on the blog
          are built into the blog site and keep showing. Write the first
          post here when ready.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Published</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {posts.map((post) => (
                <tr key={post.id} className="border-b border-slate-100">
                  <td className="px-4 py-3 font-semibold text-jpdark">
                    {post.title}
                    <span className="block text-xs font-normal text-slate-500">
                      /blog/{post.slug}
                    </span>
                  </td>
                  <td className="px-4 py-3">{post.category}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                        post.status === 'published'
                          ? 'bg-green-100 text-green-800'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {post.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-slate-500">
                    {post.published_at
                      ? new Date(post.published_at).toLocaleDateString('en-GB')
                      : '-'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <span className="inline-flex items-center gap-4">
                      <BlogPreviewButton id={post.id} />
                      <Link
                        href={`/admin/blog/${post.id}`}
                        className="font-bold text-jpblue hover:underline"
                      >
                        Edit
                      </Link>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
