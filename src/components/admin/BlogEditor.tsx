'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import type { PartialBlock } from '@blocknote/core';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import { saveBlogPost, deleteBlogPost, createBlogPreviewUrl } from '@/actions/blog';
import { bodyToInitialBlocks, slugify } from '@/lib/blog-body';

export type BlogPostForm = {
  id?: string;
  title: string;
  slug: string;
  excerpt: string;
  category: string;
  author: string;
  cover_image: string;
  seo_title: string;
  seo_description: string;
  status: 'draft' | 'published';
  body: string;
};

const inputClass =
  'w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:border-jpblue focus:outline-none';
const labelClass = 'mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500';

export function BlogEditor({ initial }: { initial: BlogPostForm }) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);

  const initialContent = useMemo(
    () => bodyToInitialBlocks(initial.body) as PartialBlock[],
    [initial.body]
  );
  const editor = useCreateBlockNote({ initialContent });

  const set = (key: keyof BlogPostForm, value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  async function persist(status: 'draft' | 'published') {
    return saveBlogPost({
      id: form.id,
      title: form.title,
      slug: form.slug || slugify(form.title),
      excerpt: form.excerpt,
      category: form.category,
      author: form.author,
      coverImage: form.cover_image,
      seoTitle: form.seo_title,
      seoDescription: form.seo_description,
      status,
      blocks: editor.document,
    });
  }

  async function save(status: 'draft' | 'published') {
    setSaving(true);
    try {
      await persist(status);
      toast.success(
        status === 'published'
          ? 'Published. It appears on the blog within 5 minutes.'
          : 'Draft saved.'
      );
      router.push('/admin/blog');
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  }

  async function preview() {
    const win = window.open('', '_blank');
    if (win) win.opener = null;
    setSaving(true);
    try {
      let id = form.id;
      if (form.status !== 'published') {
        // Preview exactly what is in the editor: save the draft first.
        // A published post is never demoted to draft for a preview.
        const result = await persist('draft');
        id = result.id;
        setForm((prev) => ({ ...prev, id: result.id, slug: result.slug, status: 'draft' }));
        toast.success('Draft saved. Opening preview.');
      } else if (!id) {
        throw new Error('Save the post before previewing it.');
      } else {
        toast('Preview shows the saved published version. Unsaved edits are not included.');
      }
      const url = await createBlogPreviewUrl(id);
      if (win) win.location.href = url;
      else window.location.href = url;
    } catch (err) {
      win?.close();
      toast.error(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!form.id) return;
    if (!window.confirm('Delete this post permanently?')) return;
    setSaving(true);
    try {
      await deleteBlogPost(form.id);
      toast.success('Post deleted.');
      router.push('/admin/blog');
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed.');
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2">
          <label className={labelClass} htmlFor="blog-title">Title</label>
          <input
            id="blog-title"
            className={inputClass}
            value={form.title}
            onChange={(e) => set('title', e.target.value)}
            placeholder="Article title"
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="blog-slug">Slug (URL)</label>
          <input
            id="blog-slug"
            className={inputClass}
            value={form.slug}
            onChange={(e) => set('slug', e.target.value)}
            placeholder={slugify(form.title) || 'article-url'}
          />
          <p className="mt-1 text-xs text-slate-500">
            blog.jpsmartsolutions.com/blog/{form.slug || slugify(form.title) || '...'}
          </p>
        </div>
        <div>
          <label className={labelClass} htmlFor="blog-category">Category</label>
          <input
            id="blog-category"
            className={inputClass}
            value={form.category}
            onChange={(e) => set('category', e.target.value)}
            placeholder="Power System Protection"
          />
        </div>
        <div className="md:col-span-2">
          <label className={labelClass} htmlFor="blog-excerpt">Excerpt</label>
          <textarea
            id="blog-excerpt"
            className={inputClass}
            rows={2}
            value={form.excerpt}
            onChange={(e) => set('excerpt', e.target.value)}
            placeholder="One or two sentences shown on the blog home page and in search results."
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="blog-author">Author</label>
          <input
            id="blog-author"
            className={inputClass}
            value={form.author}
            onChange={(e) => set('author', e.target.value)}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="blog-cover">Cover image URL</label>
          <input
            id="blog-cover"
            className={inputClass}
            value={form.cover_image}
            onChange={(e) => set('cover_image', e.target.value)}
            placeholder="https://..."
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="blog-seo-title">SEO title (optional)</label>
          <input
            id="blog-seo-title"
            className={inputClass}
            value={form.seo_title}
            onChange={(e) => set('seo_title', e.target.value)}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="blog-seo-desc">SEO description (optional)</label>
          <input
            id="blog-seo-desc"
            className={inputClass}
            value={form.seo_description}
            onChange={(e) => set('seo_description', e.target.value)}
          />
        </div>
      </div>

      <div>
        <span className={labelClass}>Article</span>
        <p className="mb-2 text-xs text-slate-500">
          Type / for headings, lists, tables, images and more. Select text
          for bold, links and formatting.
        </p>
        <div className="rounded-2xl border border-slate-300 bg-white py-4">
          <BlockNoteView editor={editor} theme="light" />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={saving}
          onClick={() => save('published')}
          className="min-h-[44px] rounded-full bg-jpblue px-6 py-2.5 text-sm font-bold text-white disabled:opacity-50"
        >
          {form.status === 'published' ? 'Update published post' : 'Publish'}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => save('draft')}
          className="min-h-[44px] rounded-full border border-slate-300 px-6 py-2.5 text-sm font-bold text-slate-700 disabled:opacity-50"
        >
          Save draft
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={preview}
          className="min-h-[44px] rounded-full border border-jpblue px-6 py-2.5 text-sm font-bold text-jpblue disabled:opacity-50"
        >
          Preview
        </button>
        {form.id && (
          <button
            type="button"
            disabled={saving}
            onClick={remove}
            className="min-h-[44px] rounded-full px-4 py-2.5 text-sm font-bold text-red-600 disabled:opacity-50"
          >
            Delete
          </button>
        )}
        <span className="text-xs text-slate-500">
          Status: {form.status}
        </span>
      </div>
    </div>
  );
}
