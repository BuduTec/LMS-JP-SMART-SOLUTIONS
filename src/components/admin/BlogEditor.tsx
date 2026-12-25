'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import type { PartialBlock } from '@blocknote/core';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import {
  createBlogPreviewUrl,
  deleteBlogPost,
  getBlogVersion,
  listBlogVersions,
  saveBlogAutosave,
  saveBlogPost,
  transitionBlogPost,
  type BlogVersionSummary,
} from '@/actions/blog';
import { bodyToInitialBlocks, slugify } from '@/lib/blog-body';
import {
  BLOG_STATUS_LABELS,
  allowedBlogTargets,
  analyseBlogSeo,
  blogCapability,
  parseTags,
  previewSaveStatus,
  type BlogFaqItem,
  type BlogPostSnapshot,
  type BlogReference,
  type BlogStatus,
} from '@/lib/blog-admin';

export type BlogPostForm = {
  id?: string;
  title: string;
  slug: string;
  excerpt: string;
  category: string;
  author: string;
  cover_image: string;
  cover_alt: string;
  seo_title: string;
  seo_description: string;
  status: BlogStatus;
  /** ISO timestamp from the database, or null. */
  published_at: string | null;
  tags: string;
  series: string;
  series_order: string;
  faq: BlogFaqItem[];
  reference_links: BlogReference[];
  cta_label: string;
  cta_url: string;
  author_title: string;
  author_bio: string;
  author_avatar_url: string;
  author_url: string;
  focus_keyword: string;
  canonical_url: string;
  noindex: boolean;
  og_title: string;
  og_description: string;
  og_image_url: string;
  body: string;
};

export function emptyBlogPostForm(): BlogPostForm {
  return {
    title: '',
    slug: '',
    excerpt: '',
    category: '',
    author: 'JP Smart Solutions Ltd',
    cover_image: '',
    cover_alt: '',
    seo_title: '',
    seo_description: '',
    status: 'draft',
    published_at: null,
    tags: '',
    series: '',
    series_order: '',
    faq: [],
    reference_links: [],
    cta_label: '',
    cta_url: '',
    author_title: '',
    author_bio: '',
    author_avatar_url: '',
    author_url: '',
    focus_keyword: '',
    canonical_url: '',
    noindex: false,
    og_title: '',
    og_description: '',
    og_image_url: '',
    body: '',
  };
}

const inputClass =
  'w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:border-jpblue focus:outline-none disabled:bg-slate-100 disabled:text-slate-500';
const labelClass = 'mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500';
const sectionClass = 'rounded-2xl border border-slate-200 bg-white p-5';
const sectionTitleClass = 'mb-4 text-sm font-extrabold uppercase tracking-wide text-jpdark';

/** ISO timestamp -> value for <input type="datetime-local"> in local time. */
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

type LocalAutosave = {
  savedAt: string;
  form: BlogPostForm;
  blocks: unknown;
};

export function BlogEditor({
  initial,
  role,
  userId,
  migrationPending = false,
  viewsCount = null,
  updatedAt = null,
}: {
  initial: BlogPostForm;
  role: string;
  /** Signed-in user id; scopes the local autosave key to this user. */
  userId?: string;
  migrationPending?: boolean;
  viewsCount?: number | null;
  updatedAt?: string | null;
}) {
  const router = useRouter();
  const capability = blogCapability(role);
  const [form, setForm] = useState(initial);
  const [savedStatus, setSavedStatus] = useState<BlogStatus | null>(
    initial.id ? initial.status : null
  );
  const [publishLocal, setPublishLocal] = useState(toLocalInput(initial.published_at));
  const [saving, setSaving] = useState(false);
  const [blocksTick, setBlocksTick] = useState(0);
  const [autosaveNote, setAutosaveNote] = useState<string>(
    initial.id
      ? 'Autosave: local copy on every change, server version every 30 seconds while editing.'
      : 'Autosave: local copy on every change. Server versions start after the first save.'
  );
  const [localRestore, setLocalRestore] = useState<LocalAutosave | null>(null);
  const [versions, setVersions] = useState<BlogVersionSummary[]>([]);
  const [versionsPending, setVersionsPending] = useState(migrationPending);

  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const formRef = useRef(form);
  formRef.current = form;
  const publishLocalRef = useRef(publishLocal);
  publishLocalRef.current = publishLocal;

  const initialContent = useMemo(
    () => bodyToInitialBlocks(initial.body) as PartialBlock[],
    [initial.body]
  );
  const editor = useCreateBlockNote({ initialContent });

  const allowedTargets = allowedBlogTargets(capability, savedStatus);
  const locked = Boolean(initial.id) && allowedTargets.length === 0;
  // User-scoped so a second admin on the same browser never sees or
  // restores the first admin's unpublished local copy. Copies saved
  // under the old unscoped key are simply not read any more.
  const localKey = `jp-blog-autosave:${userId ?? 'unknown'}:${initial.id ?? 'new'}`;

  const snapshot = useCallback((): BlogPostSnapshot => {
    const current = formRef.current;
    return {
      title: current.title,
      slug: current.slug || slugify(current.title),
      excerpt: current.excerpt,
      category: current.category,
      author: current.author,
      cover_image: current.cover_image,
      cover_alt: current.cover_alt,
      seo_title: current.seo_title,
      seo_description: current.seo_description,
      status: current.status,
      published_at: publishLocalRef.current
        ? new Date(publishLocalRef.current).toISOString()
        : null,
      tags: parseTags(current.tags),
      series: current.series,
      series_order: current.series_order === '' ? null : Number(current.series_order),
      faq: current.faq,
      reference_links: current.reference_links,
      cta_label: current.cta_label,
      cta_url: current.cta_url,
      author_title: current.author_title,
      author_bio: current.author_bio,
      author_avatar_url: current.author_avatar_url,
      author_url: current.author_url,
      focus_keyword: current.focus_keyword,
      canonical_url: current.canonical_url,
      noindex: current.noindex,
      og_title: current.og_title,
      og_description: current.og_description,
      og_image_url: current.og_image_url,
      blocks: editor.document,
    };
  }, [editor]);

  const markDirty = useCallback(() => {
    dirtyRef.current = true;
  }, []);

  const set = (key: keyof BlogPostForm, value: string | boolean) => {
    markDirty();
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  /* Local autosave: debounced write of form + blocks to localStorage. */
  useEffect(() => {
    if (!dirtyRef.current || locked) return;
    const timer = window.setTimeout(() => {
      try {
        const payload: LocalAutosave = {
          savedAt: new Date().toISOString(),
          form: formRef.current,
          blocks: editor.document,
        };
        // Local copies expire after 7 days; see the restore check. The
        // timestamp is inside the payload so expiry survives renames.
        window.localStorage.setItem(localKey, JSON.stringify(payload));
        setAutosaveNote(
          `Autosaved locally at ${new Date(payload.savedAt).toLocaleTimeString('en-GB')}.`
        );
      } catch {
        // Storage full or blocked: server autosave still applies.
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [form, blocksTick, editor, localKey, locked]);

  /* Offer to restore a local autosave that is newer than the saved post. */
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(localKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as LocalAutosave;
      if (!parsed?.savedAt || !parsed.form) return;
      const ageMs = Date.now() - new Date(parsed.savedAt).getTime();
      if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > 7 * 24 * 60 * 60 * 1000) {
        window.localStorage.removeItem(localKey);
        return;
      }
      const newerThanSaved =
        !updatedAt || new Date(parsed.savedAt).getTime() > new Date(updatedAt).getTime();
      const hasContent = Boolean(parsed.form.title?.trim() || parsed.form.excerpt?.trim());
      if (newerThanSaved && hasContent) setLocalRestore(parsed);
    } catch {
      // Ignore a corrupt local copy.
    }
    // Run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Server autosave: version snapshot every 30s while dirty. */
  useEffect(() => {
    if (!initial.id || locked) return;
    const timer = window.setInterval(async () => {
      if (!dirtyRef.current || savingRef.current) return;
      const sent = snapshot();
      const result = await saveBlogAutosave(initial.id as string, sent).catch(
        (err: unknown) => ({
          ok: false,
          migrationPending: false,
          message: err instanceof Error ? err.message : 'Autosave failed.',
        })
      );
      if (result.ok) {
        // Only clear the dirty flag if nothing changed while the
        // autosave was in flight; newer edits still need saving.
        if (JSON.stringify(snapshot()) === JSON.stringify(sent)) {
          dirtyRef.current = false;
        }
        setAutosaveNote(
          `Server autosave version saved at ${new Date().toLocaleTimeString('en-GB')}.`
        );
        void refreshVersions();
      } else if (result.migrationPending) {
        setVersionsPending(true);
        setAutosaveNote(
          'Server autosave needs the blog-admin migration. Local autosave is still on.'
        );
      } else {
        setAutosaveNote(`Server autosave failed: ${result.message ?? 'unknown error'}`);
      }
    }, 30_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.id, locked, snapshot]);

  const refreshVersions = useCallback(async () => {
    if (!initial.id) return;
    try {
      const result = await listBlogVersions(initial.id);
      setVersions(result.versions);
      setVersionsPending(result.migrationPending);
    } catch {
      // Version list is informational; saving still works.
    }
  }, [initial.id]);

  useEffect(() => {
    void refreshVersions();
  }, [refreshVersions]);

  function applySnapshot(snap: BlogPostSnapshot) {
    setForm((prev) => ({
      ...prev,
      title: snap.title ?? prev.title,
      slug: snap.slug ?? prev.slug,
      excerpt: snap.excerpt ?? prev.excerpt,
      category: snap.category ?? prev.category,
      author: snap.author ?? prev.author,
      cover_image: snap.cover_image ?? '',
      cover_alt: snap.cover_alt ?? '',
      seo_title: snap.seo_title ?? '',
      seo_description: snap.seo_description ?? '',
      // Keep a status this user is allowed to save.
      status:
        snap.status && allowedTargets.includes(snap.status) ? snap.status : prev.status,
      published_at: snap.published_at ?? null,
      tags: Array.isArray(snap.tags) ? snap.tags.join(', ') : '',
      series: snap.series ?? '',
      series_order:
        snap.series_order === null || snap.series_order === undefined
          ? ''
          : String(snap.series_order),
      faq: Array.isArray(snap.faq) ? snap.faq : [],
      reference_links: Array.isArray(snap.reference_links) ? snap.reference_links : [],
      cta_label: snap.cta_label ?? '',
      cta_url: snap.cta_url ?? '',
      author_title: snap.author_title ?? '',
      author_bio: snap.author_bio ?? '',
      author_avatar_url: snap.author_avatar_url ?? '',
      author_url: snap.author_url ?? '',
      focus_keyword: snap.focus_keyword ?? '',
      canonical_url: snap.canonical_url ?? '',
      noindex: Boolean(snap.noindex),
      og_title: snap.og_title ?? '',
      og_description: snap.og_description ?? '',
      og_image_url: snap.og_image_url ?? '',
    }));
    setPublishLocal(toLocalInput(snap.published_at ?? null));
    if (Array.isArray(snap.blocks) && snap.blocks.length > 0) {
      editor.replaceBlocks(editor.document, snap.blocks as PartialBlock[]);
    }
    markDirty();
    setBlocksTick((tick) => tick + 1);
  }

  async function persist(status: BlogStatus, intent: 'save' | 'preview' = 'save') {
    const selectedStatus = formRef.current.status;
    const result = await saveBlogPost({
      ...snapshot(),
      id: formRef.current.id,
      status,
      intent,
    });
    result.warnings.forEach((warning) => toast(warning, { duration: 9000 }));
    dirtyRef.current = false;
    try {
      window.localStorage.removeItem(localKey);
    } catch {
      // Ignore.
    }
    // A preview save keeps the editor's selected status selected (it
    // was not applied); only an explicit Save applies it.
    setForm((prev) => ({
      ...prev,
      id: result.id,
      slug: result.slug,
      status: intent === 'preview' ? selectedStatus : result.status,
    }));
    setSavedStatus(result.status);
    return result;
  }

  async function save() {
    const status = form.status;
    setSaving(true);
    savingRef.current = true;
    try {
      const wasNew = !form.id;
      const result = await persist(status);
      toast.success(
        status === 'published'
          ? 'Published. The public blog can now read it; how soon it shows there depends on the blog site itself.'
          : status === 'scheduled'
            ? `Scheduled for ${publishLocal ? new Date(publishLocal).toLocaleString('en-GB') : 'the set date'}.`
            : `Saved as ${BLOG_STATUS_LABELS[status]}.`
      );
      if (wasNew) {
        // Stay in the editor so server autosave versions begin.
        router.replace(`/admin/blog/${result.id}`);
        router.refresh();
      } else if (status === 'draft' || status === 'in_review') {
        void refreshVersions();
        router.refresh();
      } else {
        router.push('/admin/blog');
        router.refresh();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
      savingRef.current = false;
    }
  }

  async function preview() {
    const win = window.open('', '_blank');
    if (win) win.opener = null;
    setSaving(true);
    savingRef.current = true;
    try {
      let id = form.id;
      if (locked) {
        if (!id) throw new Error('Save the post before previewing it.');
        toast('Preview shows the saved version.');
      } else if (savedStatus === 'published') {
        // Never demote or silently update a live post for a preview,
        // whatever status is currently selected in the editor.
        if (!id) throw new Error('Save the post before previewing it.');
        toast('Preview shows the saved published version. Unsaved edits are not included.');
      } else {
        // Preview saves content only, under the already-saved status
        // (Draft for a new post). Selecting Published/Scheduled and
        // clicking Preview must never publish or schedule: the server
        // enforces this too (intent "preview" in saveBlogPost), and
        // the selected status stays selected for an explicit Save.
        const status = previewSaveStatus(savedStatus);
        if (!status) throw new Error('Restore the post from Trash before previewing it.');
        const selectedStatus = form.status;
        const result = await persist(status, 'preview');
        id = result.id;
        toast.success(
          selectedStatus !== result.status
            ? `Saved as ${BLOG_STATUS_LABELS[result.status]} for preview. ${BLOG_STATUS_LABELS[selectedStatus]} was not applied; use Save to change the status.`
            : 'Saved. Opening preview.'
        );
      }
      const url = await createBlogPreviewUrl(id);
      if (win) win.location.href = url;
      else window.location.href = url;
    } catch (err) {
      win?.close();
      toast.error(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setSaving(false);
      savingRef.current = false;
    }
  }

  async function restoreFromTrash() {
    if (!form.id) return;
    setSaving(true);
    try {
      await transitionBlogPost(form.id, 'draft');
      toast.success('Restored to Draft.');
      router.push('/admin/blog');
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Restore failed.');
      setSaving(false);
    }
  }

  async function removePermanently() {
    if (!form.id) return;
    if (!window.confirm('Delete this post permanently? This cannot be undone.')) return;
    setSaving(true);
    try {
      await deleteBlogPost(form.id);
      toast.success('Post deleted permanently.');
      router.push('/admin/blog');
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed.');
      setSaving(false);
    }
  }

  async function restoreVersion(versionId: string) {
    try {
      const { snapshot: snap } = await getBlogVersion(versionId);
      applySnapshot(snap);
      toast.success('Version loaded into the editor. Save to apply it.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not load that version.');
    }
  }

  const seo = useMemo(
    () =>
      analyseBlogSeo({
        title: form.title,
        slug: form.slug || slugify(form.title),
        excerpt: form.excerpt,
        focusKeyword: form.focus_keyword,
        blocks: editor.document,
      }),
    // blocksTick forces recomputation as the article changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [form.title, form.slug, form.excerpt, form.focus_keyword, blocksTick, editor]
  );

  const serpTitle = form.seo_title || form.title || 'Article title';
  const serpDescription =
    form.seo_description || form.excerpt || 'Excerpt or SEO description will show here.';
  const serpUrl = `blog.jpsmartsolutions.com/blog/${form.slug || slugify(form.title) || 'article-url'}`;
  const ogTitle = form.og_title || serpTitle;
  const ogDescription = form.og_description || serpDescription;
  const ogImage = form.og_image_url || form.cover_image;

  const seoChecks: { label: string; ok: boolean }[] = [
    { label: `SEO title ${serpTitle.length}/60 characters`, ok: serpTitle.length >= 20 && serpTitle.length <= 60 },
    {
      label: `SEO description ${serpDescription.length}/160 characters`,
      ok: serpDescription.length >= 70 && serpDescription.length <= 160,
    },
    { label: `${seo.wordCount} words (aim 600+)`, ok: seo.wordCount >= 600 },
    { label: `${seo.headings} headings`, ok: seo.headings >= 2 },
    {
      label: form.cover_image
        ? form.cover_alt
          ? 'Cover image has alt text'
          : 'Cover image is missing alt text'
        : 'No cover image',
      ok: Boolean(form.cover_image && form.cover_alt),
    },
    {
      label:
        seo.images === 0
          ? 'No images in the article'
          : `${seo.images - seo.imagesMissingCaption}/${seo.images} article images have a caption`,
      ok: seo.images > 0 && seo.imagesMissingCaption === 0,
    },
    { label: `${seo.links} links in the article`, ok: seo.links >= 1 },
    ...(form.focus_keyword
      ? [
          { label: 'Focus keyword in title', ok: seo.keywordInTitle },
          { label: 'Focus keyword in slug', ok: seo.keywordInSlug },
          { label: 'Focus keyword in excerpt', ok: seo.keywordInExcerpt },
          {
            label: `Keyword density ${seo.keywordDensityPercent ?? 0}% (${seo.keywordOccurrences} uses)`,
            ok:
              seo.keywordDensityPercent !== null &&
              seo.keywordDensityPercent >= 0.5 &&
              seo.keywordDensityPercent <= 2.5,
          },
        ]
      : [{ label: 'No focus keyword set', ok: false }]),
  ];

  return (
    <div className="space-y-5">
      {migrationPending && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-bold">Blog-admin migration not applied yet.</p>
          <p className="mt-1">
            Draft and Published still work with the base fields. Workflow statuses,
            scheduling, tags, FAQ, references, CTA, author profile, SEO extras, cover
            alt, version history, slug redirects and views need migration{' '}
            <code>20261225000001_blog_admin_workflow.sql</code>. Extended fields typed
            here will be reported as not saved until it is applied.
          </p>
        </div>
      )}

      {locked && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-bold">
            This post is {BLOG_STATUS_LABELS[initial.status]} and is read-only for you.
          </p>
          <p className="mt-1">
            {initial.status === 'trash'
              ? 'A Publisher (super_admin) can restore it to Draft or delete it permanently.'
              : 'Editors (admin) can edit Draft, In review and Archived posts. A Publisher (super_admin) must send this post back to In review or Draft before you can edit it.'}
          </p>
          {capability === 'publisher' && initial.status === 'trash' && (
            <span className="mt-3 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={saving}
                onClick={restoreFromTrash}
                className="min-h-[44px] rounded-full bg-jpblue px-5 py-2 text-sm font-bold text-white disabled:opacity-50"
              >
                Restore to Draft
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={removePermanently}
                className="min-h-[44px] rounded-full px-4 py-2 text-sm font-bold text-red-600 disabled:opacity-50"
              >
                Delete permanently
              </button>
            </span>
          )}
        </div>
      )}

      {localRestore && !locked && (
        <div className="rounded-2xl border border-sky-300 bg-sky-50 p-4 text-sm text-sky-900">
          <p className="font-bold">Unsaved local autosave found.</p>
          <p className="mt-1">
            Saved in this browser at{' '}
            {new Date(localRestore.savedAt).toLocaleString('en-GB')}, after the last
            saved version. Restore it into the editor, or discard it.
          </p>
          <span className="mt-3 flex flex-wrap gap-3">
            <button
              type="button"
              className="min-h-[44px] rounded-full bg-jpblue px-5 py-2 text-sm font-bold text-white"
              onClick={() => {
                setForm((prev) => ({ ...localRestore.form, id: prev.id }));
                if (Array.isArray(localRestore.blocks) && localRestore.blocks.length > 0) {
                  editor.replaceBlocks(
                    editor.document,
                    localRestore.blocks as PartialBlock[]
                  );
                }
                markDirty();
                setBlocksTick((tick) => tick + 1);
                setLocalRestore(null);
                toast.success('Local autosave restored. Save to keep it.');
              }}
            >
              Restore local autosave
            </button>
            <button
              type="button"
              className="min-h-[44px] rounded-full border border-slate-300 px-5 py-2 text-sm font-bold text-slate-700"
              onClick={() => {
                try {
                  window.localStorage.removeItem(localKey);
                } catch {
                  // Ignore.
                }
                setLocalRestore(null);
              }}
            >
              Discard
            </button>
          </span>
        </div>
      )}

      <fieldset disabled={locked} className="space-y-5">
        <div className={sectionClass}>
          <h2 className={sectionTitleClass}>Article</h2>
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
                {initial.id && form.slug !== initial.slug
                  ? ' Changing the slug records a redirect from the old URL.'
                  : ''}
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
              <label className={labelClass} htmlFor="blog-cover-alt">Cover alt text</label>
              <input
                id="blog-cover-alt"
                className={inputClass}
                value={form.cover_alt}
                onChange={(e) => set('cover_alt', e.target.value)}
                placeholder="Describe the cover image for screen readers and search"
              />
            </div>
            {form.cover_image && (
              <div className="md:col-span-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={form.cover_image}
                  alt={form.cover_alt || ''}
                  className="max-h-48 rounded-xl border border-slate-200 object-cover"
                />
              </div>
            )}
            <div>
              <label className={labelClass} htmlFor="blog-tags">Tags (comma separated)</label>
              <input
                id="blog-tags"
                className={inputClass}
                value={form.tags}
                onChange={(e) => set('tags', e.target.value)}
                placeholder="ETAP, protection, relay coordination"
              />
            </div>
            <div className="grid grid-cols-[1fr_110px] gap-3">
              <div>
                <label className={labelClass} htmlFor="blog-series">Series</label>
                <input
                  id="blog-series"
                  className={inputClass}
                  value={form.series}
                  onChange={(e) => set('series', e.target.value)}
                  placeholder="Load flow basics"
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="blog-series-order">Part</label>
                <input
                  id="blog-series-order"
                  className={inputClass}
                  type="number"
                  min={0}
                  value={form.series_order}
                  onChange={(e) => set('series_order', e.target.value)}
                  placeholder="1"
                />
              </div>
            </div>
          </div>

          <div className="mt-5">
            <span className={labelClass}>Article body</span>
            <p className="mb-2 text-xs text-slate-500">
              Type / for headings, lists, tables, images and more. Select text for
              bold, links and formatting.
            </p>
            <div className="rounded-2xl border border-slate-300 bg-white py-4">
              <BlockNoteView
                editor={editor}
                theme="light"
                editable={!locked}
                onChange={() => {
                  markDirty();
                  setBlocksTick((tick) => tick + 1);
                }}
              />
            </div>
            <p className="mt-2 text-xs text-slate-500">{autosaveNote}</p>
          </div>
        </div>

        <div className={sectionClass}>
          <h2 className={sectionTitleClass}>Author profile</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="blog-author">Author name</label>
              <input
                id="blog-author"
                className={inputClass}
                value={form.author}
                onChange={(e) => set('author', e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="blog-author-title">Author title</label>
              <input
                id="blog-author-title"
                className={inputClass}
                value={form.author_title}
                onChange={(e) => set('author_title', e.target.value)}
                placeholder="Power Systems Engineer"
              />
            </div>
            <div className="md:col-span-2">
              <label className={labelClass} htmlFor="blog-author-bio">Author bio</label>
              <textarea
                id="blog-author-bio"
                className={inputClass}
                rows={2}
                value={form.author_bio}
                onChange={(e) => set('author_bio', e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="blog-author-avatar">Author avatar URL</label>
              <input
                id="blog-author-avatar"
                className={inputClass}
                value={form.author_avatar_url}
                onChange={(e) => set('author_avatar_url', e.target.value)}
                placeholder="https://..."
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="blog-author-url">Author link (profile)</label>
              <input
                id="blog-author-url"
                className={inputClass}
                value={form.author_url}
                onChange={(e) => set('author_url', e.target.value)}
                placeholder="https://..."
              />
            </div>
          </div>
        </div>

        <div className={sectionClass}>
          <h2 className={sectionTitleClass}>Call to action</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="blog-cta-label">CTA label</label>
              <input
                id="blog-cta-label"
                className={inputClass}
                value={form.cta_label}
                onChange={(e) => set('cta_label', e.target.value)}
                placeholder="Enrol in the ETAP course"
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="blog-cta-url">CTA link</label>
              <input
                id="blog-cta-url"
                className={inputClass}
                value={form.cta_url}
                onChange={(e) => set('cta_url', e.target.value)}
                placeholder="https://academy.jpsmartsolutions.com/..."
              />
            </div>
          </div>
        </div>

        <div className={sectionClass}>
          <h2 className={sectionTitleClass}>FAQ</h2>
          <div className="space-y-4">
            {form.faq.map((item, index) => (
              <div key={index} className="rounded-xl border border-slate-200 p-4">
                <label className={labelClass} htmlFor={`blog-faq-q-${index}`}>
                  Question {index + 1}
                </label>
                <input
                  id={`blog-faq-q-${index}`}
                  className={inputClass}
                  value={item.question}
                  onChange={(e) => {
                    markDirty();
                    setForm((prev) => ({
                      ...prev,
                      faq: prev.faq.map((row, i) =>
                        i === index ? { ...row, question: e.target.value } : row
                      ),
                    }));
                  }}
                />
                <label className={`${labelClass} mt-3`} htmlFor={`blog-faq-a-${index}`}>
                  Answer
                </label>
                <textarea
                  id={`blog-faq-a-${index}`}
                  className={inputClass}
                  rows={2}
                  value={item.answer}
                  onChange={(e) => {
                    markDirty();
                    setForm((prev) => ({
                      ...prev,
                      faq: prev.faq.map((row, i) =>
                        i === index ? { ...row, answer: e.target.value } : row
                      ),
                    }));
                  }}
                />
                <button
                  type="button"
                  className="mt-2 min-h-[44px] text-sm font-bold text-red-600"
                  onClick={() => {
                    markDirty();
                    setForm((prev) => ({
                      ...prev,
                      faq: prev.faq.filter((_, i) => i !== index),
                    }));
                  }}
                >
                  Remove question
                </button>
              </div>
            ))}
            <button
              type="button"
              className="min-h-[44px] rounded-full border border-slate-300 px-5 py-2 text-sm font-bold text-slate-700"
              onClick={() => {
                markDirty();
                setForm((prev) => ({
                  ...prev,
                  faq: [...prev.faq, { question: '', answer: '' }],
                }));
              }}
            >
              Add FAQ question
            </button>
            <p className="text-xs text-slate-500">
              Stored with the post. The blog site renders the FAQ section and FAQ
              structured data from these fields.
            </p>
          </div>
        </div>

        <div className={sectionClass}>
          <h2 className={sectionTitleClass}>References</h2>
          <div className="space-y-4">
            {form.reference_links.map((item, index) => (
              <div key={index} className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
                <div>
                  <label className={labelClass} htmlFor={`blog-ref-label-${index}`}>
                    Label
                  </label>
                  <input
                    id={`blog-ref-label-${index}`}
                    className={inputClass}
                    value={item.label}
                    onChange={(e) => {
                      markDirty();
                      setForm((prev) => ({
                        ...prev,
                        reference_links: prev.reference_links.map((row, i) =>
                          i === index ? { ...row, label: e.target.value } : row
                        ),
                      }));
                    }}
                    placeholder="IEEE Std 242"
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor={`blog-ref-url-${index}`}>
                    URL
                  </label>
                  <input
                    id={`blog-ref-url-${index}`}
                    className={inputClass}
                    value={item.url}
                    onChange={(e) => {
                      markDirty();
                      setForm((prev) => ({
                        ...prev,
                        reference_links: prev.reference_links.map((row, i) =>
                          i === index ? { ...row, url: e.target.value } : row
                        ),
                      }));
                    }}
                    placeholder="https://..."
                  />
                </div>
                <button
                  type="button"
                  className="min-h-[44px] self-end text-sm font-bold text-red-600"
                  onClick={() => {
                    markDirty();
                    setForm((prev) => ({
                      ...prev,
                      reference_links: prev.reference_links.filter((_, i) => i !== index),
                    }));
                  }}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className="min-h-[44px] rounded-full border border-slate-300 px-5 py-2 text-sm font-bold text-slate-700"
              onClick={() => {
                markDirty();
                setForm((prev) => ({
                  ...prev,
                  reference_links: [...prev.reference_links, { label: '', url: '' }],
                }));
              }}
            >
              Add reference
            </button>
          </div>
        </div>

        <div className={sectionClass}>
          <h2 className={sectionTitleClass}>SEO</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="blog-focus-keyword">Focus keyword</label>
              <input
                id="blog-focus-keyword"
                className={inputClass}
                value={form.focus_keyword}
                onChange={(e) => set('focus_keyword', e.target.value)}
                placeholder="relay coordination"
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="blog-canonical">Canonical URL (optional)</label>
              <input
                id="blog-canonical"
                className={inputClass}
                value={form.canonical_url}
                onChange={(e) => set('canonical_url', e.target.value)}
                placeholder="Leave empty to canonicalise to this post"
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
            <div>
              <label className={labelClass} htmlFor="blog-og-title">OG title (optional)</label>
              <input
                id="blog-og-title"
                className={inputClass}
                value={form.og_title}
                onChange={(e) => set('og_title', e.target.value)}
                placeholder="Defaults to the SEO title"
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="blog-og-desc">OG description (optional)</label>
              <input
                id="blog-og-desc"
                className={inputClass}
                value={form.og_description}
                onChange={(e) => set('og_description', e.target.value)}
                placeholder="Defaults to the SEO description"
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="blog-og-image">OG image URL (optional)</label>
              <input
                id="blog-og-image"
                className={inputClass}
                value={form.og_image_url}
                onChange={(e) => set('og_image_url', e.target.value)}
                placeholder="Defaults to the cover image"
              />
            </div>
            <label className="flex min-h-[44px] items-center gap-3 self-end text-sm font-semibold text-slate-700">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={form.noindex}
                onChange={(e) => set('noindex', e.target.checked)}
              />
              Noindex (ask search engines not to index this post)
            </label>
          </div>

          <div className="mt-5 grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 p-4">
              <p className={labelClass}>Search result preview</p>
              <p className="text-xs text-slate-500">{serpUrl}</p>
              <p className="mt-1 text-lg font-medium text-[#1a0dab]">{serpTitle}</p>
              <p className="mt-1 text-sm text-slate-600">{serpDescription}</p>
              {form.noindex && (
                <p className="mt-2 text-xs font-bold text-amber-700">
                  Noindex is on: this post asks search engines to exclude it.
                </p>
              )}
              {form.canonical_url && (
                <p className="mt-1 break-all text-xs text-slate-500">
                  Canonical: {form.canonical_url}
                </p>
              )}
            </div>
            <div className="overflow-hidden rounded-xl border border-slate-200">
              {ogImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={ogImage} alt="" className="h-36 w-full object-cover" />
              ) : (
                <div className="flex h-36 items-center justify-center bg-slate-100 text-xs text-slate-500">
                  No OG or cover image
                </div>
              )}
              <div className="p-4">
                <p className={labelClass}>Social share preview</p>
                <p className="font-bold text-jpdark">{ogTitle}</p>
                <p className="mt-1 text-sm text-slate-600">{ogDescription}</p>
                <p className="mt-1 text-xs uppercase text-slate-400">
                  blog.jpsmartsolutions.com
                </p>
              </div>
            </div>
          </div>

          <div className="mt-5 grid gap-4 md:grid-cols-3">
            <div className="rounded-xl bg-slate-50 p-4 text-sm">
              <p className={labelClass}>Length</p>
              <p className="font-bold text-jpdark">{seo.wordCount} words</p>
              <p className="text-slate-500">
                About {seo.readingTimeMinutes} min read, {seo.sentenceCount} sentences,
                average {seo.avgSentenceWords} words per sentence.
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-4 text-sm">
              <p className={labelClass}>Readability</p>
              <p className="font-bold text-jpdark">
                {seo.fleschReadingEase === null
                  ? 'Not scored yet'
                  : `Flesch ${seo.fleschReadingEase}/100, grade ${seo.fleschKincaidGrade}`}
              </p>
              <p className="text-slate-500">{seo.readabilityLabel}.</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-4 text-sm">
              <p className={labelClass}>Views</p>
              <p className="font-bold text-jpdark">
                {viewsCount === null ? 'Not recorded yet' : viewsCount.toLocaleString('en-GB')}
              </p>
              <p className="text-slate-500">
                {viewsCount === null
                  ? 'Needs the blog-admin migration, then the blog calling the view counter.'
                  : 'Raw view increments recorded by the blog. Not unique visitors.'}
              </p>
            </div>
          </div>

          <ul className="mt-5 space-y-1.5 text-sm">
            {seoChecks.map((check) => (
              <li key={check.label} className="flex items-start gap-2">
                <span
                  aria-hidden
                  className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    check.ok ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {check.ok ? '✓' : '!'}
                </span>
                <span className="text-slate-700">{check.label}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-slate-500">
            Canonical, noindex, OG tags, FAQ and author profile are stored here and
            rendered by blog.jpsmartsolutions.com. If the blog does not read a field
            yet, saving it here has no public effect until the blog is updated.
          </p>
        </div>
      </fieldset>

      {initial.id && (
        <div className={sectionClass}>
          <h2 className={sectionTitleClass}>Version history</h2>
          {versionsPending ? (
            <p className="text-sm text-slate-600">
              Version history needs the blog-admin migration. Local autosave in this
              browser still works.
            </p>
          ) : versions.length === 0 ? (
            <p className="text-sm text-slate-600">
              No versions yet. Autosave and every manual save add one here (latest 50
              kept, plus the latest 20 manual saves).
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {versions.map((version) => (
                <li key={version.id} className="flex flex-wrap items-center gap-3 py-2.5">
                  <span className="font-semibold text-jpdark">
                    {new Date(version.created_at).toLocaleString('en-GB')}
                  </span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-600">
                    {version.source.replace('_', ' ')}
                  </span>
                  {version.status && (
                    <span className="text-xs text-slate-500">{version.status}</span>
                  )}
                  <span className="min-w-0 flex-1 truncate text-slate-500">
                    {version.title ?? ''}
                  </span>
                  {!locked && (
                    <button
                      type="button"
                      className="min-h-[44px] font-bold text-jpblue hover:underline"
                      onClick={() => restoreVersion(version.id)}
                    >
                      Restore into editor
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!locked && (
        <div className={`${sectionClass} space-y-4`}>
          <h2 className={sectionTitleClass}>Workflow</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="blog-status">
                Save as ({capability === 'publisher' ? 'Publisher' : 'Editor'})
              </label>
              <select
                id="blog-status"
                className={inputClass}
                value={form.status}
                onChange={(e) => set('status', e.target.value)}
              >
                {allowedTargets.map((status) => (
                  <option key={status} value={status}>
                    {BLOG_STATUS_LABELS[status]}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-slate-500">
                {capability === 'publisher'
                  ? 'Publishers (super_admin) can approve, schedule, publish, archive and trash.'
                  : 'Editors (admin) can save drafts, submit for review and archive. A Publisher (super_admin) approves, schedules and publishes.'}
              </p>
            </div>
            <div>
              <label className={labelClass} htmlFor="blog-publish-at">
                Publish date and time (your local time)
              </label>
              <input
                id="blog-publish-at"
                className={inputClass}
                type="datetime-local"
                value={publishLocal}
                disabled={capability !== 'publisher'}
                onChange={(e) => {
                  markDirty();
                  setPublishLocal(e.target.value);
                }}
              />
              <p className="mt-1 text-xs text-slate-500">
                {form.status === 'scheduled'
                  ? 'Required for scheduling: a future date. The post goes live automatically then (see docs/blog-admin.md for the promotion paths).'
                  : form.status === 'published'
                    ? 'Leave empty to publish now, or set a past date to backdate.'
                    : capability === 'publisher'
                      ? 'Optional planned date while the post is in the workflow.'
                      : 'Only a Publisher can set the publish date.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={saving}
              onClick={save}
              className="min-h-[44px] rounded-full bg-jpblue px-6 py-2.5 text-sm font-bold text-white disabled:opacity-50"
            >
              {form.status === 'published'
                ? savedStatus === 'published'
                  ? 'Update published post'
                  : 'Publish now'
                : form.status === 'scheduled'
                  ? 'Schedule post'
                  : `Save as ${BLOG_STATUS_LABELS[form.status]}`}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={preview}
              className="min-h-[44px] rounded-full border border-jpblue px-6 py-2.5 text-sm font-bold text-jpblue disabled:opacity-50"
            >
              Preview
            </button>
            <span className="text-xs text-slate-500">
              Current saved status:{' '}
              {savedStatus ? BLOG_STATUS_LABELS[savedStatus] : 'not saved yet'}. Preview
              never changes the status; only Save applies the selected status.
            </span>
          </div>
        </div>
      )}

      {locked && initial.id && initial.status !== 'trash' && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={saving}
            onClick={preview}
            className="min-h-[44px] rounded-full border border-jpblue px-6 py-2.5 text-sm font-bold text-jpblue disabled:opacity-50"
          >
            Preview saved version
          </button>
        </div>
      )}
    </div>
  );
}
