import { signPayload, verifyPayload } from '@/lib/security';

export type BlogPreviewPayload = {
  purpose: 'blog_preview';
  id: string;
  slug: string;
  exp: number;
};

export const BLOG_PREVIEW_TTL_MS = 15 * 60_000;

export async function createBlogPreviewToken(id: string, slug: string): Promise<string> {
  return signPayload({
    purpose: 'blog_preview',
    id,
    slug,
    exp: Date.now() + BLOG_PREVIEW_TTL_MS,
  });
}

export async function verifyBlogPreviewToken(
  token: unknown
): Promise<BlogPreviewPayload | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 2048) return null;
  const payload = await verifyPayload<BlogPreviewPayload>(token);
  if (!payload) return null;
  if (payload.purpose !== 'blog_preview') return null;
  if (typeof payload.id !== 'string' || !payload.id) return null;
  if (typeof payload.slug !== 'string' || !payload.slug) return null;
  if (typeof payload.exp !== 'number' || payload.exp <= Date.now()) return null;
  if (payload.exp > Date.now() + BLOG_PREVIEW_TTL_MS + 60_000) return null;
  return payload;
}
