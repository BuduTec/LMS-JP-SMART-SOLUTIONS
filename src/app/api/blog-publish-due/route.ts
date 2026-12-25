import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { writeAuditLog } from '@/lib/audit';
import { isMissingBlogSchemaError } from '@/lib/blog-admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Scheduled-post promotion endpoint for an external scheduler
 * (Vercel Cron, cron-job.org, GitHub Actions, ...). Call every few
 * minutes:
 *   GET or POST /api/blog-publish-due
 *   Authorization: Bearer <CRON_SECRET>
 * (Vercel Cron sends exactly that header when CRON_SECRET is set.)
 *
 * Alternatives that need no scheduler: pg_cron inside Supabase (the
 * migration schedules it only if the extension is already installed),
 * and lazy promotion when an admin opens /admin/blog. A scheduled post
 * never appears early either way: public RLS requires status published.
 *
 * Fails closed: without CRON_SECRET set, the endpoint refuses everyone.
 */
function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get('authorization') ?? '';
  const presented = header.startsWith('Bearer ')
    ? header.slice('Bearer '.length)
    : (request.headers.get('x-cron-secret') ?? '');
  const expected = Buffer.from(secret);
  const actual = Buffer.from(presented);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function promote(request: Request) {
  // Generic refusal whether the secret is missing or wrong, so the
  // endpoint does not reveal its configuration to unauthenticated
  // callers. authorised() already returns false when CRON_SECRET is
  // unset, which keeps the endpoint fail-closed.
  if (!authorised(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const admin = await createAdminClient();
    const { data, error } = await admin.rpc('publish_due_blog_posts');
    if (error) {
      const migrationPending = isMissingBlogSchemaError(error);
      return NextResponse.json(
        {
          error: migrationPending
            ? 'publish_due_blog_posts() does not exist yet. Apply migration 20261225000001_blog_admin_workflow.sql.'
            : error.message,
          migrationPending,
        },
        { status: migrationPending ? 503 : 500 }
      );
    }
    const promoted = typeof data === 'number' ? data : 0;
    if (promoted > 0) {
      await writeAuditLog(null, 'blog_posts_promoted', 'blog_posts', undefined, {
        promoted,
        via: 'cron_endpoint',
      });
    }
    return NextResponse.json({ promoted });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Promotion failed.' },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  return promote(request);
}

export async function POST(request: Request) {
  return promote(request);
}
