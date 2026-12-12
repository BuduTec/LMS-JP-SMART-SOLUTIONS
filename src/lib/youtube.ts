/**
 * YouTube helpers for lesson videos (YouTube hosting decision, 9 Dec 2026).
 *
 * Lesson videos are Unlisted YouTube videos, uploaded by the course owner in
 * YouTube Studio and attached to lessons from the admin dashboard. Only the
 * 11-character video ID is stored (lessons.video_youtube_id) — never a full
 * URL, and never a Stream UID.
 *
 * Nothing here talks to the YouTube Data API: uploads are manual, and the
 * resolve check below uses YouTube's public oEmbed endpoint, which needs no
 * API key. Do not add API-key or OAuth handling to this file.
 */

/** YouTube video IDs are 11 characters from A-Z, a-z, 0-9, _ and -. */
const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function isValidYouTubeVideoId(value: string): boolean {
  return YOUTUBE_ID_PATTERN.test(value);
}

/**
 * Extract a YouTube video ID from a bare ID or a YouTube link.
 *
 * Accepts a bare 11-character ID, and watch, youtu.be, embed, shorts and
 * live links (with any extra query parameters). Returns null for anything
 * else — including playlists, channels and non-YouTube URLs — so a wrong
 * paste can never be stored as a video ID.
 */
export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (isValidYouTubeVideoId(trimmed)) return trimmed;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const isYouTubeHost =
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtu.be' ||
    host === 'www.youtu.be';
  if (!isYouTubeHost) return null;

  // youtu.be/<id>
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0] ?? '';
    return isValidYouTubeVideoId(id) ? id : null;
  }

  // youtube.com/watch?v=<id>
  if (url.pathname === '/watch') {
    const id = url.searchParams.get('v') ?? '';
    return isValidYouTubeVideoId(id) ? id : null;
  }

  // youtube.com/embed/<id>, /shorts/<id>, /live/<id>
  const segments = url.pathname.split('/').filter(Boolean);
  if (
    segments.length >= 2 &&
    (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live')
  ) {
    return isValidYouTubeVideoId(segments[1]) ? segments[1] : null;
  }

  return null;
}

/** Privacy-enhanced embed base URL. No `modestbranding`: the parameter is deprecated and has no effect (YouTube IFrame Player API reference, checked 9 Dec 2026). `rel=0` keeps related videos to the same channel. */
export function buildYouTubeEmbedUrl(videoId: string): string {
  return `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&enablejsapi=1`;
}

export type YouTubeResolveResult =
  | { ok: true }
  | { ok: false; reason: 'not-found' | 'embedding-disabled' | 'unreachable' };

/**
 * Check that a YouTube video ID resolves to a playable, embeddable video,
 * via YouTube's public oEmbed endpoint (no key required).
 *
 * - 200: the video exists and can be embedded.
 * - 401: the video exists but embedding is disabled for it.
 * - 400/404: no video with that ID (deleted, private, or never existed).
 * - anything else (including the request itself failing): unverifiable.
 *
 * Unlisted videos resolve here exactly like public ones, as long as
 * embedding is allowed for them — which lesson uploads require.
 */
export async function verifyYouTubeVideoResolves(
  videoId: string
): Promise<YouTubeResolveResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${videoId}`
      )}&format=json`,
      { signal: controller.signal }
    );
    if (res.ok) return { ok: true };
    if (res.status === 401) return { ok: false, reason: 'embedding-disabled' };
    if (res.status === 400 || res.status === 404) return { ok: false, reason: 'not-found' };
    return { ok: false, reason: 'unreachable' };
  } catch {
    return { ok: false, reason: 'unreachable' };
  } finally {
    clearTimeout(timeout);
  }
}

/** Human-readable reason for a failed resolve check, for the admin form. */
export function youtubeResolveErrorMessage(reason: Exclude<YouTubeResolveResult, { ok: true }>['reason']): string {
  switch (reason) {
    case 'embedding-disabled':
      return 'This video exists, but embedding is disabled for it. In YouTube Studio, open the video, go to Details, Show more, tick "Allow embedding", save, then try again.';
    case 'not-found':
      return 'No YouTube video was found with that ID. Check the ID or link and try again.';
    case 'unreachable':
      return 'YouTube could not be reached to verify this video. Check the connection and try again.';
  }
}
