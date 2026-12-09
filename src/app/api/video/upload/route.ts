import { NextResponse } from 'next/server';

/**
 * Retired endpoint (YouTube hosting decision, 9 Dec 2026).
 *
 * Lesson videos are now uploaded to YouTube (Unlisted) by the course owner
 * in YouTube Studio and attached to lessons from the admin curriculum page
 * (YouTube video ID field). The old Cloudflare Stream direct-upload flow
 * is gone — including its mock-upload fallback, which returned a fake
 * 'sample_video_uid_' + timestamp when credentials were missing. No mock
 * video UID may survive in production code.
 *
 * This stub exists only so a stale client gets a clear answer instead of a
 * 404: no code in src/ calls this route. The file itself can be deleted
 * through the GitHub web UI once this change is merged.
 */
export async function POST() {
  return NextResponse.json(
    {
      error:
        'Video upload through this endpoint is retired. Attach lesson videos from the admin curriculum page using the YouTube video ID.',
    },
    { status: 410 }
  );
}
