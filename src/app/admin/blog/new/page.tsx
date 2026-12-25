import Link from 'next/link';
import { BlogEditor, emptyBlogPostForm } from '@/components/admin/BlogEditor';
import { getCurrentAdmin } from '@/lib/current-admin';
import { createClient } from '@/lib/supabase/server';
import { isMissingBlogSchemaError } from '@/lib/blog-admin';

export const dynamic = 'force-dynamic';

export default async function NewBlogPostPage() {
  const { user, profile } = await getCurrentAdmin();
  // Probe for the extended columns so the editor can warn before the
  // first save if the blog-admin migration is not applied yet.
  const supabase = await createClient();
  const probe = await supabase.from('blog_posts').select('id,views_count').limit(1);
  const migrationPending = isMissingBlogSchemaError(probe.error);
  return (
    <div className="space-y-5">
      <div>
        <Link href="/admin/blog" className="text-sm font-bold text-jpblue hover:underline">
          &larr; Back to Blog
        </Link>
        <h1 className="mt-2 text-2xl font-extrabold text-jpdark">New post</h1>
      </div>
      <BlogEditor
        initial={emptyBlogPostForm()}
        role={profile?.role ?? ''}
        userId={user?.id}
        migrationPending={migrationPending}
      />
    </div>
  );
}
