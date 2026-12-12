/**
 * Safe basic formatting for community + announcement bodies (spec §7.1).
 *
 * No new dependency. The input is HTML-escaped FIRST, then a small
 * subset of markdown is applied: **bold**, *italic*, `code`, bulleted
 * and numbered lists, links, and > quotes. Raw HTML (including
 * <script>) can never survive, because escaping happens before any
 * markup is generated. Only http(s) links are linkified.
 */

export function escapeHtml(text: string): string {
  return (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Allow only safe same-origin relative paths (single leading `/`, no `//` or `\`)
 * or explicit `http:` / `https:` URLs. Returns `null` for `javascript:`, `data:`,
 * `vbscript:`, control chars, or malformed URLs.
 */
export function sanitizeHref(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.includes('\\')) return null;
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatInline(escaped: string): string {
  let out = escaped;
  // Inline code first so * / _ inside code are not treated as emphasis.
  out = out.replace(
    /`([^`\n]+)`/g,
    (_m, code: string) =>
      `<code style="background:#F1F5F9;border-radius:0.25rem;padding:0.125rem 0.25rem;font-size:0.85em;">${code}</code>`
  );
  // Markdown links [text](https://...) — http(s) only.
  out = out.replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_m, text: string, url: string) =>
      `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow" style="color:#0B5FFF;text-decoration:underline;">${text}</a>`
  );
  // Bare URLs (not already inside an href="...").
  out = out.replace(
    /(?<!href=")(https?:\/\/[^\s<]+)/g,
    (url: string) =>
      `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow" style="color:#0B5FFF;text-decoration:underline;">${url}</a>`
  );
  out = out.replace(/\*\*([^\n*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*\w])\*([^\n*]+)\*/g, '$1<em>$2</em>');
  return out;
}

/** Render plain text as safe HTML. Use only via dangerouslySetInnerHTML. */
export function formatBody(text: string): string {
  const lines = (text || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    // Bulleted list: consecutive "- " / "* " lines.
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(`<li>${formatInline(escapeHtml(lines[i].replace(/^[-*]\s+/, '')))}</li>`);
        i += 1;
      }
      blocks.push(`<ul style="margin:0 0 0.5rem;padding-left:1.25rem;list-style:disc;">${items.join('')}</ul>`);
      continue;
    }
    // Numbered list: consecutive "1. " lines.
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${formatInline(escapeHtml(lines[i].replace(/^\d+\.\s+/, '')))}</li>`);
        i += 1;
      }
      blocks.push(`<ol style="margin:0 0 0.5rem;padding-left:1.25rem;list-style:decimal;">${items.join('')}</ol>`);
      continue;
    }
    // Quote: consecutive "> " lines.
    if (/^&gt;\s?/.test(escapeHtml(line)) || line.startsWith('> ')) {
      const quoted: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        quoted.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(`<blockquote style="margin:0 0 0.5rem;padding-left:0.75rem;border-left:3px solid #D5E1ED;color:#475569;">${formatInline(escapeHtml(quoted.join('\n')))}</blockquote>`);
      continue;
    }
    blocks.push(`<p style="margin:0 0 0.5rem;">${formatInline(escapeHtml(line))}</p>`);
    i += 1;
  }
  return blocks.join('');
}
