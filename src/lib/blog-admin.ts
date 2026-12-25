/**
 * Blog admin workflow, permissions and SEO analysis.
 *
 * Pure/client-safe: imported by the editor UI and by server actions so the
 * permission matrix shown in the UI is the same one enforced on the server.
 * The database trigger in
 * supabase/migrations/20261225000001_blog_admin_workflow.sql is the final
 * backstop for direct PostgREST writes.
 *
 * Permission mapping (existing roles, no new role invented):
 *   admin       = Editor    (write, submit for review, archive, clone)
 *   super_admin = Publisher (everything an Editor can do, plus approve,
 *                            schedule, publish, trash, restore, permanently
 *                            delete and export)
 * See docs/blog-admin.md for the full matrix and the operational impact:
 * an admin who could publish before this change can no longer publish.
 */

export const BLOG_STATUSES = [
  'draft',
  'in_review',
  'approved',
  'scheduled',
  'published',
  'archived',
  'trash',
] as const;

export type BlogStatus = (typeof BLOG_STATUSES)[number];

export const BLOG_STATUS_LABELS: Record<BlogStatus, string> = {
  draft: 'Draft',
  in_review: 'In review',
  approved: 'Approved',
  scheduled: 'Scheduled',
  published: 'Published',
  archived: 'Archived',
  trash: 'Trash',
};

export const BLOG_STATUS_BADGE: Record<BlogStatus, string> = {
  draft: 'bg-slate-100 text-slate-700',
  in_review: 'bg-amber-100 text-amber-900',
  approved: 'bg-sky-100 text-sky-900',
  scheduled: 'bg-violet-100 text-violet-900',
  published: 'bg-green-100 text-green-800',
  archived: 'bg-zinc-200 text-zinc-700',
  trash: 'bg-red-100 text-red-800',
};

export function isBlogStatus(value: unknown): value is BlogStatus {
  return typeof value === 'string' && (BLOG_STATUSES as readonly string[]).includes(value);
}

export type BlogCapability = 'editor' | 'publisher' | 'none';

export function blogCapability(role: string | null | undefined): BlogCapability {
  if (role === 'super_admin') return 'publisher';
  if (role === 'admin') return 'editor';
  return 'none';
}

/**
 * Statuses a post may move TO, by capability and current status.
 * `from === null` means a brand-new post. Same-status saves (editing the
 * content without changing workflow state) are included where allowed.
 * A trashed post must be restored to draft before anything else; permanent
 * deletion is a separate publisher-only action, not a status.
 */
export function allowedBlogTargets(
  capability: BlogCapability,
  from: BlogStatus | null
): BlogStatus[] {
  if (capability === 'none') return [];
  if (capability === 'editor') {
    if (from === null) return ['draft', 'in_review'];
    if (from === 'draft' || from === 'in_review' || from === 'archived') {
      return ['draft', 'in_review', 'archived'];
    }
    // approved / scheduled / published / trash: an Editor cannot touch the
    // post at all. A Publisher must send it back to in_review/draft first.
    return [];
  }
  // Publisher.
  if (from === null) {
    return ['draft', 'in_review', 'approved', 'scheduled', 'published'];
  }
  if (from === 'trash') return ['draft'];
  return ['draft', 'in_review', 'approved', 'scheduled', 'published', 'archived', 'trash'];
}

export function canSaveBlogPost(
  capability: BlogCapability,
  from: BlogStatus | null,
  to: BlogStatus
): boolean {
  return allowedBlogTargets(capability, from).includes(to);
}

export function blogPermissionError(
  capability: BlogCapability,
  from: BlogStatus | null,
  to: BlogStatus
): string {
  if (capability === 'none') return 'You do not have permission to edit blog posts.';
  if (capability === 'editor' && from !== null && allowedBlogTargets(capability, from).length === 0) {
    return `This post is ${BLOG_STATUS_LABELS[from]}. Editors (admin) cannot edit it; a Publisher (super_admin) must send it back to In review or Draft first.`;
  }
  return `Editors (admin) cannot move a post to ${BLOG_STATUS_LABELS[to]}. A Publisher (super_admin) must approve, schedule, publish or trash posts.`;
}

/** Extended columns added by the blog-admin migration (absent before it). */
export const BLOG_EXTENDED_COLUMNS = [
  'cover_alt',
  'tags',
  'series',
  'series_order',
  'faq',
  'reference_links',
  'cta_label',
  'cta_url',
  'author_title',
  'author_bio',
  'author_avatar_url',
  'author_url',
  'focus_keyword',
  'canonical_url',
  'noindex',
  'og_title',
  'og_description',
  'og_image_url',
  'views_count',
  'trashed_at',
  'updated_at',
] as const;

export const BLOG_BASE_SELECT =
  'id,title,slug,excerpt,body,cover_image,category,author,status,seo_title,seo_description,published_at,created_at';

export const BLOG_EXTENDED_SELECT = `${BLOG_BASE_SELECT},${BLOG_EXTENDED_COLUMNS.join(',')}`;

/**
 * True when a Supabase/PostgREST error means the blog-admin migration has
 * not been applied yet (missing column/table), so callers can fall back to
 * the base columns instead of breaking.
 */
export function isMissingBlogSchemaError(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  if (error.code === '42703' || error.code === '42P01') return true;
  if (error.code === 'PGRST204' || error.code === 'PGRST205') return true;
  const message = (error.message ?? '').toLowerCase();
  return (
    message.includes('does not exist') ||
    message.includes('schema cache') ||
    message.includes('could not find')
  );
}

/**
 * URL rule for every stored blog link (cover, CTA, author, canonical,
 * OG, references). Mirrors blog_url_is_valid() in migration
 * 20261225000001_blog_admin_workflow.sql, whose trigger rejects anything
 * else even through direct PostgREST writes: an https:// URL with a
 * host, or a site-relative path with a single leading slash. Rejects
 * http:, javascript:, data:, protocol-relative //host, backslashes,
 * whitespace and control characters. Empty means "not set".
 */
export function isValidBlogUrl(value: string): boolean {
  if (!value) return true;
  if (value.length > 1000) return false;
  if (/[\s\u0000-\u001f\u007f\\]/.test(value)) return false;
  return /^https:\/\/[^/]+(\/.*)?$/.test(value) || /^\/([^/].*)?$/.test(value);
}

export type BlogFaqItem = { question: string; answer: string };
export type BlogReference = { label: string; url: string };

/**
 * Editor state stored in blog_post_versions.snapshot and sent to
 * saveBlogPost. Field names match blog_posts columns (plus `blocks`,
 * the BlockNote document, stored encoded in `body` on the post row).
 */
export type BlogPostSnapshot = {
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
  /** ISO timestamp or null. Future + status scheduled = scheduled post. */
  published_at: string | null;
  tags: string[];
  series: string;
  series_order: number | null;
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
  blocks: unknown;
};

export function parseTags(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.map((item) => String(item ?? ''))
    : String(value ?? '').split(',');
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    const tag = item.trim().replace(/\s+/g, ' ').slice(0, 60);
    const key = tag.toLowerCase();
    if (tag && !seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
    if (tags.length >= 20) break;
  }
  return tags;
}

export function parseFaq(value: unknown): BlogFaqItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 30)
    .map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      return {
        question: String(row.question ?? '').trim().slice(0, 300),
        answer: String(row.answer ?? '').trim().slice(0, 2000),
      };
    })
    .filter((item) => item.question && item.answer);
}

export function parseReferences(value: unknown): BlogReference[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 50)
    .map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      return {
        label: String(row.label ?? '').trim().slice(0, 300),
        url: String(row.url ?? '').trim().slice(0, 1000),
      };
    })
    .filter((item) => item.label && item.url && isValidBlogUrl(item.url));
}

/* ------------------------------------------------------------------ */
/* Body text extraction + SEO analysis (computed, never stored fake)   */
/* ------------------------------------------------------------------ */

type BlockLike = {
  type?: unknown;
  content?: unknown;
  props?: Record<string, unknown>;
  children?: unknown;
};

function inlineText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((node) => {
      const item = (node ?? {}) as Record<string, unknown>;
      if (typeof item.text === 'string') return item.text;
      // Links and other inline containers carry nested content.
      return inlineText(item.content);
    })
    .join(' ');
}

export type BlogBodyStats = {
  text: string;
  headings: number;
  images: number;
  imagesMissingCaption: number;
  links: number;
};

export function extractBlogBodyStats(blocks: unknown): BlogBodyStats {
  const parts: string[] = [];
  let headings = 0;
  let images = 0;
  let imagesMissingCaption = 0;
  let links = 0;

  const countLinks = (content: unknown) => {
    if (!Array.isArray(content)) return;
    for (const node of content) {
      const item = (node ?? {}) as Record<string, unknown>;
      if (item.type === 'link') links += 1;
      countLinks(item.content);
    }
  };

  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const block = (raw ?? {}) as BlockLike;
      const type = typeof block.type === 'string' ? block.type : '';
      if (type.startsWith('heading')) headings += 1;
      if (type === 'image') {
        images += 1;
        const caption = String(block.props?.caption ?? '').trim();
        const name = String(block.props?.name ?? '').trim();
        if (!caption && !name) imagesMissingCaption += 1;
        if (caption) parts.push(caption);
      }
      // Table cells etc. are objects, not inline arrays; inlineText
      // returns '' for them, which only undercounts table text.
      const text = inlineText(block.content).trim();
      if (text) parts.push(text);
      countLinks(block.content);
      walk(block.children);
    }
  };
  walk(blocks);
  return { text: parts.join('\n'), headings, images, imagesMissingCaption, links };
}

function countSyllables(word: string): number {
  const cleaned = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!cleaned) return 0;
  if (cleaned.length <= 3) return 1;
  const groups = cleaned
    .replace(/(?:[^laeiouy]e|ed|es)$/, '')
    .match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

export type BlogSeoAnalysis = {
  wordCount: number;
  readingTimeMinutes: number;
  sentenceCount: number;
  avgSentenceWords: number;
  /** Flesch Reading Ease, 0-100 (higher = easier). Null when no body. */
  fleschReadingEase: number | null;
  /** Flesch-Kincaid grade level. Null when no body. */
  fleschKincaidGrade: number | null;
  readabilityLabel: string;
  keywordOccurrences: number;
  keywordDensityPercent: number | null;
  keywordInTitle: boolean;
  keywordInSlug: boolean;
  keywordInExcerpt: boolean;
  headings: number;
  images: number;
  imagesMissingCaption: number;
  links: number;
};

export function analyseBlogSeo(input: {
  title: string;
  slug: string;
  excerpt: string;
  focusKeyword: string;
  blocks: unknown;
}): BlogSeoAnalysis {
  const stats = extractBlogBodyStats(input.blocks);
  const words = stats.text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const sentences = stats.text.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  const sentenceCount = sentences.length;
  const syllables = words.reduce((sum, word) => sum + countSyllables(word), 0);

  let fleschReadingEase: number | null = null;
  let fleschKincaidGrade: number | null = null;
  if (wordCount > 0 && sentenceCount > 0) {
    const wordsPerSentence = wordCount / sentenceCount;
    const syllablesPerWord = syllables / wordCount;
    fleschReadingEase = Math.round(
      Math.min(100, Math.max(0, 206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord))
    );
    fleschKincaidGrade =
      Math.round((0.39 * wordsPerSentence + 11.8 * syllablesPerWord - 15.59) * 10) / 10;
  }

  const readabilityLabel =
    fleschReadingEase === null
      ? 'No body text yet'
      : fleschReadingEase >= 70
        ? 'Easy to read'
        : fleschReadingEase >= 50
          ? 'Fairly difficult'
          : 'Difficult: shorten sentences';

  const keyword = input.focusKeyword.trim().toLowerCase();
  let keywordOccurrences = 0;
  if (keyword) {
    const haystack = ` ${stats.text.toLowerCase()} `;
    let index = haystack.indexOf(keyword);
    while (index !== -1) {
      keywordOccurrences += 1;
      index = haystack.indexOf(keyword, index + keyword.length);
    }
  }
  const keywordWords = keyword ? keyword.split(/\s+/).filter(Boolean).length : 0;

  return {
    wordCount,
    readingTimeMinutes: wordCount === 0 ? 0 : Math.max(1, Math.ceil(wordCount / 200)),
    sentenceCount,
    avgSentenceWords: sentenceCount === 0 ? 0 : Math.round((wordCount / sentenceCount) * 10) / 10,
    fleschReadingEase,
    fleschKincaidGrade,
    readabilityLabel,
    keywordOccurrences,
    keywordDensityPercent:
      keyword && wordCount > 0
        ? Math.round(((keywordOccurrences * keywordWords) / wordCount) * 1000) / 10
        : null,
    keywordInTitle: Boolean(keyword) && input.title.toLowerCase().includes(keyword),
    keywordInSlug:
      Boolean(keyword) &&
      input.slug.toLowerCase().includes(keyword.replace(/[^a-z0-9]+/g, '-')),
    keywordInExcerpt: Boolean(keyword) && input.excerpt.toLowerCase().includes(keyword),
    headings: stats.headings,
    images: stats.images,
    imagesMissingCaption: stats.imagesMissingCaption,
    links: stats.links,
  };
}
