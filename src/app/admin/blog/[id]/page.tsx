import Link from 'next/link';
import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { BlogEditor } from '@/components/admin/BlogEditor';

export const dynamic = 'force-dynamic';

export default async function EditBlogPostPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: post, error } = await supabase
    .from('blog_posts')
    .select(
      'id,title,slug,excerpt,body,cover_image,category,author,status,seo_title,seo_description'
    )
    .eq('id', id)
    .single();

  if (error || !post) notFound();

  return (
    <div className="space-y-5">
      <div>
        <Link href="/admin/blog" className="text-sm font-bold text-jpblue hover:underline">
          &larr; Back to Blog
        </Link>
        <h1 className="mt-2 text-2xl font-extrabold text-jpdark">Edit post</h1>
      </div>
      <BlogEditor
        initial={{
          id: post.id,
          title: post.title ?? '',
          slug: post.slug ?? '',
          excerpt: post.excerpt ?? '',
          category: post.category ?? '',
          author: post.author ?? 'JP Smart Solutions Ltd',
          cover_image: post.cover_image ?? '',
          seo_title: post.seo_title ?? '',
          seo_description: post.seo_description ?? '',
          status: post.status === 'published' ? 'published' : 'draft',
          body: post.body ?? '',
        }}
      />
    </div>
  );
}
