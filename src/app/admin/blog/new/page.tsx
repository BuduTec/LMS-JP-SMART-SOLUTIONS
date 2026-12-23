import Link from 'next/link';
import { BlogEditor } from '@/components/admin/BlogEditor';

export default function NewBlogPostPage() {
  return (
    <div className="space-y-5">
      <div>
        <Link href="/admin/blog" className="text-sm font-bold text-jpblue hover:underline">
          &larr; Back to Blog
        </Link>
        <h1 className="mt-2 text-2xl font-extrabold text-jpdark">New post</h1>
      </div>
      <BlogEditor
        initial={{
          title: '',
          slug: '',
          excerpt: '',
          category: '',
          author: 'JP Smart Solutions Ltd',
          cover_image: '',
          seo_title: '',
          seo_description: '',
          status: 'draft',
          body: '',
        }}
      />
    </div>
  );
}
