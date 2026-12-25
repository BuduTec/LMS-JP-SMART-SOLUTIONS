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
 * public host, or a site-relative path with a single leading slash.
 * Rejects http:, javascript:, data:, protocol-relative //host,
 * credentials (user:pass@host), backslashes, whitespace, control
 * characters, and private/reserved destinations (localhost, *.local /
 * *.internal and friends, single-label intranet names, and
 * private/loopback/link-local/reserved IP literals in dotted, short,
 * integer, hex or IPv6 form) so a stored cover/OG/canonical/media URL
 * can never point a reader, crawler or server-side fetcher at a
 * private network. A public hostname that resolves privately (DNS
 * rebinding) cannot be detected by a string rule; anything that
 * fetches these URLs server-side must still resolve and pin-check.
 * Empty means "not set". The same rule covers link hrefs and
 * image/video/audio/file URLs inside the article body.
 */
const BLOG_PRIVATE_HOST_SUFFIXES = [
  'localhost',
  'local',
  'internal',
  'intranet',
  'home',
  'lan',
  'corp',
  'onion',
] as const;

function isPublicIpv4(parts: number[]): boolean {
  const [a, b, c] = parts;
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  if (a === 0 || a === 10 || a === 127) return false; // this-host, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT shared space
  if (a === 169 && b === 254) return false; // link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF special, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay (deprecated)
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast + reserved + broadcast
  return true;
}

function isPublicBlogHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253) return false;

  if (host.startsWith('[')) {
    // IPv6 literal. Zone ids and anything non-hex/colon/dot is out.
    if (!host.endsWith(']')) return false;
    const inner = host.slice(1, -1);
    if (!/^[0-9a-f:.]+$/.test(inner) || !inner.includes(':')) return false;
    if (inner === '::' || inner === '::1') return false;
    const firstHextet = inner.startsWith('::') ? 0 : parseInt(inner.split(':')[0], 16);
    if (Number.isNaN(firstHextet)) return false;
    if ((firstHextet & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
    if ((firstHextet & 0xfe00) === 0xfc00) return false; // fc00::/7 unique-local
    if ((firstHextet & 0xff00) === 0xff00) return false; // multicast
    if (inner.startsWith('2001:db8:') || inner === '2001:db8::') return false;
    // IPv4-mapped / NAT64-embedded addresses inherit the IPv4 rule.
    const mapped = inner.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicIpv4(mapped[1].split('.').map(Number));
    const mappedHex = inner.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPublicIpv4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
    }
    if (inner.startsWith('::ffff:') || inner.startsWith('64:ff9b:')) return false;
    return true;
  }

  if (host.includes(':') || host.includes('@') || host.includes('_')) return false;
  const labels = host.split('.');
  // Numeric forms (127.1, 2130706433, 0x7f000001, 0177.0.0.1) are IP
  // encodings browsers resolve; only a canonical public dotted quad is
  // accepted, everything else numeric-looking is rejected outright.
  const numericLabel = /^(?:0x[0-9a-f]+|\d+)$/;
  if (labels.every((label) => numericLabel.test(label))) {
    if (labels.length !== 4) return false;
    if (labels.some((label) => label.startsWith('0x') || (label.length > 1 && label.startsWith('0')))) {
      return false;
    }
    return isPublicIpv4(labels.map(Number));
  }
  if (labels.length < 2) return false; // single-label intranet name
  if (labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return false;
  }
  const suffix = labels[labels.length - 1];
  if (/^\d+$/.test(suffix)) return false;
  if ((BLOG_PRIVATE_HOST_SUFFIXES as readonly string[]).includes(suffix)) return false;
  if (host === 'localhost') return false;
  return true;
}

export function isValidBlogUrl(value: string): boolean {
  if (!value) return true;
  if (value.length > 1000) return false;
  // No whitespace, controls, backslashes or markup delimiters. The https
  // authority below also rejects credentials (user:pass@host): the host
  // part may not contain "@", so a stored link can never carry a secret
  // or disguise its real destination.
  if (/[\s\u0000-\u001f\u007f\\<>"]/.test(value)) return false;
  if (/^\/([^/].*)?$/.test(value)) return true;
  const match = value.match(/^https:\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?(?:[/?#].*)?$/);
  if (!match) return false;
  if (match[2] !== undefined) {
    const port = Number(match[2]);
    if (port < 1 || port > 65535) return false;
  }
  return isPublicBlogHost(match[1]);
}

/**
 * Status a Preview save may write, or null when Preview must not save
 * at all. Preview never changes workflow state: a new post saves as
 * Draft, an existing post keeps its saved status, and a Published or
 * Trashed post is previewed exactly as stored (saving would either
 * silently change the live article or resurrect a trashed one). The
 * status selected in the editor is deliberately ignored here; only
 * the explicit Save action may apply it. The server action enforces
 * the same rule for intent "preview", so a buggy or hostile client
 * cannot publish by previewing.
 */
export function previewSaveStatus(saved: BlogStatus | null): BlogStatus | null {
  if (saved === null) return 'draft';
  if (saved === 'published' || saved === 'trash') return null;
  return saved;
}

/* ------------------------------------------------------------------ */
/* BlockNote document validation                                       */
/* ------------------------------------------------------------------ */

/**
 * The editor uses BlockNote's default schema (useCreateBlockNote with
 * no custom schema), so these are the only block types it can produce.
 * Anything else in a stored document came from a direct write and is
 * rejected rather than rendered. Mirrors the database backstop
 * blog_blocks_are_valid() in the blog-admin migration, which checks
 * the same types, props and URL fields for direct PostgREST writes.
 */
export const BLOG_BLOCK_TYPES = [
  'paragraph',
  'heading',
  'quote',
  'bulletListItem',
  'numberedListItem',
  'checkListItem',
  'toggleListItem',
  'codeBlock',
  'table',
  'image',
  'video',
  'audio',
  'file',
  'divider',
] as const;

const BLOG_BLOCK_COLORS = [
  'default',
  'gray',
  'brown',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
] as const;

const BLOG_TEXT_ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const;

/** Allowed props per block type, from the BlockNote default schema. */
const BLOG_BLOCK_PROPS: Record<string, readonly string[]> = {
  paragraph: ['backgroundColor', 'textColor', 'textAlignment'],
  heading: ['backgroundColor', 'textColor', 'textAlignment', 'level', 'isToggleable'],
  quote: ['backgroundColor', 'textColor'],
  bulletListItem: ['backgroundColor', 'textColor', 'textAlignment'],
  numberedListItem: ['backgroundColor', 'textColor', 'textAlignment', 'start'],
  checkListItem: ['backgroundColor', 'textColor', 'textAlignment', 'checked'],
  toggleListItem: ['backgroundColor', 'textColor', 'textAlignment'],
  codeBlock: ['language'],
  table: ['textColor'],
  image: ['textAlignment', 'backgroundColor', 'name', 'url', 'caption', 'previewWidth'],
  video: ['textAlignment', 'backgroundColor', 'name', 'url', 'caption', 'previewWidth'],
  audio: ['backgroundColor', 'name', 'url', 'caption'],
  file: ['backgroundColor', 'name', 'url', 'caption'],
  divider: [],
};

const BLOG_MEDIA_BLOCKS = ['image', 'video', 'audio', 'file'];
const BLOG_STYLE_KEYS = [
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
  'textColor',
  'backgroundColor',
] as const;

export const MAX_BLOG_BLOCKS = 2_000;
const MAX_BLOG_BLOCK_DEPTH = 10;
const MAX_BLOG_INLINE_NODES = 20_000;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

function isCleanShortString(value: unknown, max: number): boolean {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  );
}

function validateBlockProps(type: string, props: unknown): string | null {
  if (props === undefined) return null;
  if (!isPlainRecord(props)) return 'Article body contains a block with invalid properties.';
  if (!hasOnlyKeys(props, BLOG_BLOCK_PROPS[type])) {
    return `Article body contains a ${type} block with an unsupported property.`;
  }
  for (const [key, value] of Object.entries(props)) {
    if (key === 'backgroundColor' || key === 'textColor') {
      if (!(BLOG_BLOCK_COLORS as readonly unknown[]).includes(value)) {
        return 'Article body contains a block with an unsupported colour.';
      }
    } else if (key === 'textAlignment') {
      if (!(BLOG_TEXT_ALIGNMENTS as readonly unknown[]).includes(value)) {
        return 'Article body contains a block with an unsupported text alignment.';
      }
    } else if (key === 'level') {
      if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 6) {
        return 'Article body contains a heading with an invalid level.';
      }
    } else if (key === 'isToggleable' || key === 'checked') {
      if (typeof value !== 'boolean') {
        return 'Article body contains a block with an invalid toggle value.';
      }
    } else if (key === 'start') {
      if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 100_000) {
        return 'Article body contains a numbered list with an invalid start value.';
      }
    } else if (key === 'previewWidth') {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value <= 0 ||
        value > 10_000
      ) {
        return 'Article body contains a media block with an invalid preview width.';
      }
    } else if (key === 'language') {
      if (typeof value !== 'string' || !/^[A-Za-z0-9+#.-]{0,50}$/.test(value)) {
        return 'Article body contains a code block with an invalid language.';
      }
    } else if (key === 'url') {
      // Empty is a media placeholder the editor itself creates; a set
      // URL must be https or site-relative, with no credentials.
      if (typeof value !== 'string' || !isValidBlogUrl(value)) {
        return `Article body contains a ${type} block whose URL must be an https:// URL or a site-relative path starting with a single slash.`;
      }
    } else if (key === 'name' || key === 'caption') {
      if (!isCleanShortString(value, 1_000)) {
        return `Article body contains a ${type} block with an invalid name or caption.`;
      }
    }
  }
  return null;
}

function validateInlineStyles(styles: unknown): string | null {
  if (styles === undefined) return null;
  if (!isPlainRecord(styles) || !hasOnlyKeys(styles, BLOG_STYLE_KEYS)) {
    return 'Article body contains text with unsupported styling.';
  }
  for (const [key, value] of Object.entries(styles)) {
    if (key === 'textColor' || key === 'backgroundColor') {
      if (!(BLOG_BLOCK_COLORS as readonly unknown[]).includes(value)) {
        return 'Article body contains text with an unsupported colour.';
      }
    } else if (typeof value !== 'boolean') {
      return 'Article body contains text with invalid styling.';
    }
  }
  return null;
}

/**
 * Validate an inline content array (text and link nodes). Links are
 * the stored-URL risk inside article text, so href gets the same
 * https/site-relative, no-credentials rule as every other blog link.
 */
function validateInlineContent(
  content: unknown,
  counter: { nodes: number },
  insideLink: boolean
): string | null {
  if (typeof content === 'string') {
    return content.length <= 100_000 ? null : 'Article body contains text that is too long.';
  }
  if (!Array.isArray(content)) return 'Article body contains invalid inline content.';
  for (const raw of content) {
    counter.nodes += 1;
    if (counter.nodes > MAX_BLOG_INLINE_NODES) {
      return 'Article body has too much inline content.';
    }
    if (!isPlainRecord(raw)) return 'Article body contains invalid inline content.';
    if (raw.type === 'text') {
      if (!hasOnlyKeys(raw, ['type', 'text', 'styles'])) {
        return 'Article body contains a text node with unsupported fields.';
      }
      if (typeof raw.text !== 'string' || raw.text.length > 100_000) {
        return 'Article body contains invalid text.';
      }
      const styleError = validateInlineStyles(raw.styles);
      if (styleError) return styleError;
    } else if (raw.type === 'link') {
      if (insideLink) return 'Article body contains a link inside a link.';
      if (!hasOnlyKeys(raw, ['type', 'href', 'content'])) {
        return 'Article body contains a link with unsupported fields.';
      }
      if (typeof raw.href !== 'string' || !raw.href || !isValidBlogUrl(raw.href)) {
        return 'Article body contains a link whose URL must be an https:// URL or a site-relative path starting with a single slash.';
      }
      const nested = validateInlineContent(raw.content, counter, true);
      if (nested) return nested;
    } else {
      return 'Article body contains unsupported inline content.';
    }
  }
  return null;
}

function validateTableContent(
  content: unknown,
  counter: { nodes: number }
): string | null {
  if (!isPlainRecord(content) || content.type !== 'tableContent') {
    return 'Article body contains a table with invalid content.';
  }
  if (
    !hasOnlyKeys(content, ['type', 'columnWidths', 'headerRows', 'headerCols', 'rows'])
  ) {
    return 'Article body contains a table with unsupported fields.';
  }
  if (content.columnWidths !== undefined) {
    if (
      !Array.isArray(content.columnWidths) ||
      content.columnWidths.length > 50 ||
      content.columnWidths.some(
        (width) =>
          width !== null &&
          (typeof width !== 'number' || !Number.isFinite(width) || width < 0 || width > 10_000)
      )
    ) {
      return 'Article body contains a table with invalid column widths.';
    }
  }
  for (const key of ['headerRows', 'headerCols'] as const) {
    const value = content[key];
    if (
      value !== undefined &&
      (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 500)
    ) {
      return 'Article body contains a table with invalid header settings.';
    }
  }
  if (!Array.isArray(content.rows) || content.rows.length > 500) {
    return 'Article body contains a table with too many rows.';
  }
  for (const row of content.rows) {
    if (!isPlainRecord(row) || !hasOnlyKeys(row, ['cells']) || !Array.isArray(row.cells)) {
      return 'Article body contains a table with an invalid row.';
    }
    if (row.cells.length > 50) return 'Article body contains a table row with too many cells.';
    for (const cell of row.cells) {
      counter.nodes += 1;
      if (counter.nodes > MAX_BLOG_INLINE_NODES) {
        return 'Article body has too much table content.';
      }
      if (Array.isArray(cell) || typeof cell === 'string') {
        const error = validateInlineContent(cell, counter, false);
        if (error) return error;
      } else if (isPlainRecord(cell) && cell.type === 'tableCell') {
        if (!hasOnlyKeys(cell, ['type', 'props', 'content'])) {
          return 'Article body contains a table cell with unsupported fields.';
        }
        if (cell.props !== undefined) {
          if (
            !isPlainRecord(cell.props) ||
            !hasOnlyKeys(cell.props, [
              'colspan',
              'rowspan',
              'backgroundColor',
              'textColor',
              'textAlignment',
            ])
          ) {
            return 'Article body contains a table cell with unsupported properties.';
          }
          for (const [key, value] of Object.entries(cell.props)) {
            if (key === 'colspan' || key === 'rowspan') {
              if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 50) {
                return 'Article body contains a table cell with an invalid span.';
              }
            } else if (key === 'textAlignment') {
              if (!(BLOG_TEXT_ALIGNMENTS as readonly unknown[]).includes(value)) {
                return 'Article body contains a table cell with an unsupported alignment.';
              }
            } else if (!(BLOG_BLOCK_COLORS as readonly unknown[]).includes(value)) {
              return 'Article body contains a table cell with an unsupported colour.';
            }
          }
        }
        const error = validateInlineContent(cell.content, counter, false);
        if (error) return error;
      } else {
        return 'Article body contains a table with an invalid cell.';
      }
    }
  }
  return null;
}

/**
 * Validate a whole BlockNote document before it is stored: allowed
 * block types and props only, every link/media URL https or
 * site-relative with no credentials, bounded depth, block count and
 * inline nodes. Returns an error message, or null when valid. The
 * caller also caps the serialized size at 1 MiB.
 */
export function validateBlogBlocks(blocks: unknown): string | null {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return 'Article body is empty.';
  }
  const counter = { blocks: 0, nodes: 0 };
  const walk = (list: unknown[], depth: number): string | null => {
    if (depth > MAX_BLOG_BLOCK_DEPTH) return 'Article body is nested too deeply.';
    for (const raw of list) {
      counter.blocks += 1;
      if (counter.blocks > MAX_BLOG_BLOCKS) {
        return `Article body has too many blocks (over ${MAX_BLOG_BLOCKS}).`;
      }
      if (!isPlainRecord(raw)) return 'Article body contains an invalid block.';
      if (!hasOnlyKeys(raw, ['id', 'type', 'props', 'content', 'children'])) {
        return 'Article body contains a block with unsupported fields.';
      }
      if (
        raw.id !== undefined &&
        (typeof raw.id !== 'string' || !raw.id || raw.id.length > 100 ||
          /[\s\u0000-\u001f\u007f]/.test(raw.id))
      ) {
        return 'Article body contains a block with an invalid id.';
      }
      const type = raw.type;
      if (
        typeof type !== 'string' ||
        !(BLOG_BLOCK_TYPES as readonly string[]).includes(type)
      ) {
        return `Article body contains an unsupported block type${typeof type === 'string' && type ? ` "${type.slice(0, 50)}"` : ''}. Remove it and save again.`;
      }
      const propsError = validateBlockProps(type, raw.props);
      if (propsError) return propsError;
      if (type === 'table') {
        const tableError = validateTableContent(raw.content, counter);
        if (tableError) return tableError;
      } else if (BLOG_MEDIA_BLOCKS.includes(type) || type === 'divider') {
        if (raw.content !== undefined && raw.content !== null) {
          return `Article body contains a ${type} block with invalid content.`;
        }
      } else if (raw.content !== undefined) {
        const inlineError = validateInlineContent(raw.content, counter, false);
        if (inlineError) return inlineError;
      }
      if (raw.children !== undefined) {
        if (!Array.isArray(raw.children)) {
          return 'Article body contains a block with invalid children.';
        }
        const nested = walk(raw.children, depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  };
  return walk(blocks, 0);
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

/**
 * Strict shape check for a stored version snapshot, mirroring
 * blog_snapshot_is_valid() in the migration. The database guard rejects
 * anything else on insert (including direct PostgREST writes), and the
 * server action re-checks on restore, so a snapshot written before a
 * rule tightened, or by a service-role writer, is never handed to the
 * editor unchecked. Exact key set, per-field type and length caps
 * (the same caps saveBlogPost applies), URL rule on every link field,
 * strict tags/FAQ/references, and a fully validated BlockNote body.
 * Returns an error message, or null when valid.
 */
const BLOG_SNAPSHOT_STRING_CAPS: Record<string, number> = {
  title: 300,
  excerpt: 600,
  category: 120,
  author: 160,
  cover_alt: 300,
  seo_title: 300,
  seo_description: 600,
  series: 160,
  cta_label: 120,
  author_title: 160,
  author_bio: 1000,
  focus_keyword: 120,
  og_title: 300,
  og_description: 600,
};

const BLOG_SNAPSHOT_URL_FIELDS = [
  'cover_image',
  'cta_url',
  'author_avatar_url',
  'author_url',
  'canonical_url',
  'og_image_url',
] as const;

export const BLOG_SNAPSHOT_KEYS = [
  'title',
  'slug',
  'excerpt',
  'category',
  'author',
  'cover_image',
  'cover_alt',
  'seo_title',
  'seo_description',
  'status',
  'published_at',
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
  'blocks',
] as const;

export function validateBlogSnapshot(value: unknown): string | null {
  if (!isPlainRecord(value)) return 'Version snapshot is not an object.';
  const keys = Object.keys(value);
  if (
    keys.length !== BLOG_SNAPSHOT_KEYS.length ||
    !hasOnlyKeys(value, BLOG_SNAPSHOT_KEYS)
  ) {
    return 'Version snapshot has missing or unsupported fields.';
  }
  for (const [field, cap] of Object.entries(BLOG_SNAPSHOT_STRING_CAPS)) {
    if (!isCleanShortString(value[field], cap)) {
      return `Version snapshot field "${field}" is invalid.`;
    }
  }
  for (const field of BLOG_SNAPSHOT_URL_FIELDS) {
    const url = value[field];
    if (typeof url !== 'string' || url.length > 1000 || !isValidBlogUrl(url)) {
      return `Version snapshot field "${field}" must be empty, an https:// URL with a public host, or a site-relative path.`;
    }
  }
  const slug = value.slug;
  if (
    typeof slug !== 'string' ||
    (slug !== '' && (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 200))
  ) {
    return 'Version snapshot slug is invalid.';
  }
  if (!isBlogStatus(value.status)) return 'Version snapshot status is invalid.';
  const publishedAt = value.published_at;
  if (
    publishedAt !== null &&
    (typeof publishedAt !== 'string' ||
      publishedAt.length > 40 ||
      Number.isNaN(new Date(publishedAt).getTime()))
  ) {
    return 'Version snapshot publish date is invalid.';
  }
  if (typeof value.noindex !== 'boolean') return 'Version snapshot noindex is invalid.';
  const seriesOrder = value.series_order;
  if (
    seriesOrder !== null &&
    (!Number.isInteger(seriesOrder) ||
      (seriesOrder as number) < 0 ||
      (seriesOrder as number) > 100_000)
  ) {
    return 'Version snapshot series order is invalid.';
  }
  const tags = value.tags;
  if (
    !Array.isArray(tags) ||
    tags.length > 20 ||
    tags.some(
      (tag) =>
        typeof tag !== 'string' ||
        tag.length < 1 ||
        tag.length > 60 ||
        /[\u0000-\u001f\u007f]/.test(tag)
    )
  ) {
    return 'Version snapshot tags are invalid.';
  }
  const faq = value.faq;
  if (
    !Array.isArray(faq) ||
    faq.length > 30 ||
    faq.some(
      (item) =>
        !isPlainRecord(item) ||
        !hasOnlyKeys(item, ['question', 'answer']) ||
        typeof item.question !== 'string' ||
        item.question.trim().length < 1 ||
        item.question.trim().length > 300 ||
        typeof item.answer !== 'string' ||
        item.answer.trim().length < 1 ||
        item.answer.trim().length > 2000
    )
  ) {
    return 'Version snapshot FAQ is invalid.';
  }
  const references = value.reference_links;
  if (
    !Array.isArray(references) ||
    references.length > 50 ||
    references.some(
      (item) =>
        !isPlainRecord(item) ||
        !hasOnlyKeys(item, ['label', 'url']) ||
        typeof item.label !== 'string' ||
        item.label.trim().length < 1 ||
        item.label.trim().length > 300 ||
        typeof item.url !== 'string' ||
        !item.url ||
        !isValidBlogUrl(item.url)
    )
  ) {
    return 'Version snapshot references are invalid.';
  }
  return validateBlogBlocks(value.blocks);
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
