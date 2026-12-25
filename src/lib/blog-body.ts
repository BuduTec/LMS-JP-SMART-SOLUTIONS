/**
 * Shared blog body format between the Academy admin editor and
 * blog.jpsmartsolutions.com.
 *
 * BlockNote documents are stored in the existing `blog_posts.body` text
 * column with this prefix plus the JSON block array. No schema change.
 * Bodies without the prefix are legacy plain text and keep rendering as
 * paragraphs on the blog.
 */
export const BLOCKNOTE_PREFIX = "blocknote:v1\n";

export function encodeBlockNoteBody(blocks: unknown): string {
  return BLOCKNOTE_PREFIX + JSON.stringify(blocks);
}

/** Initial BlockNote blocks for a stored body (legacy text becomes paragraphs). */
export function bodyToInitialBlocks(body: string): unknown[] {
  if (body.startsWith(BLOCKNOTE_PREFIX)) {
    try {
      const parsed: unknown = JSON.parse(body.slice(BLOCKNOTE_PREFIX.length));
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      // Fall through to plain paragraphs.
    }
  }
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length === 0) return [{ type: "paragraph", content: "" }];
  return paragraphs.map((text) => ({
    type: "paragraph",
    content: [{ type: "text", text, styles: {} }],
  }));
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120)
    // Slicing can leave a trailing hyphen, which the database slug
    // check (^[a-z0-9]+(-[a-z0-9]+)*$) rejects.
    .replace(/-+$/g, "");
}
