'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';

// Lesson videos are hosted on YouTube (Unlisted) — decision 9 Dec 2026.
// The player fetches the video ID and embed URL from /api/video/token,
// which only releases them to authorised users (active enrolment, free
// preview, or admin/instructor). The ID is never baked into the page
// markup. See the token route's comment for the honest limit: this gates
// delivery of the ID, not use of it — a student who has the ID can share
// or download the video.
interface VideoPlayerProps {
  lessonId: string;
  initialPosition?: number;
  watermarkText?: string;
  courseId?: string;
}

interface TokenResponse {
  videoId: string;
  embedUrl: string;
}

export function VideoPlayer({
  lessonId,
  initialPosition = 0,
  watermarkText = 'JP SMART SOLUTIONS',
  courseId,
}: VideoPlayerProps) {
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const progressTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Fetch video on mount
  useEffect(() => {
    let isMounted = true;

    async function fetchVideo() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/video/token?lessonId=${lessonId}`);
        const data: Partial<TokenResponse> & { error?: string } = await res.json();

        if (!res.ok) {
          throw new Error(data.error || 'Failed to authorize video playback');
        }

        if (!data.embedUrl || typeof data.embedUrl !== 'string') {
          throw new Error('Video is not available for this lesson');
        }

        if (isMounted) {
          setEmbedUrl(data.embedUrl);
          setLoading(false);
        }
      } catch (err: unknown) {
        if (isMounted) {
          setError(
            err instanceof Error ? err.message : 'Error loading video player'
          );
          setLoading(false);
        }
      }
    }

    fetchVideo();

    return () => {
      isMounted = false;
      if (progressTimerRef.current) {
        clearInterval(progressTimerRef.current);
      }
    };
  }, [lessonId]);

  if (loading) {
    return (
      <div className="w-full aspect-video bg-slate-950 flex flex-col items-center justify-center text-white space-y-3">
        <Skeleton className="w-full h-full bg-slate-900" />
      </div>
    );
  }

  if (error || !embedUrl) {
    return (
      <div className="w-full aspect-video bg-slate-950 flex flex-col items-center justify-center text-white p-6 text-center space-y-3">
        <AlertCircle className="h-10 w-10 text-amber-400" />
        <h3 className="text-base font-bold text-white">Video Unavailable</h3>
        <p className="text-xs text-slate-400 max-w-md leading-relaxed">
          {error ||
            'No video has been attached to this lesson yet. The lesson video will appear here once it is uploaded.'}
        </p>
        <button
          onClick={() => window.location.reload()}
          className="btn-pill bg-white/10 hover:bg-white/20 text-white text-xs py-2 px-4 inline-flex items-center gap-1.5"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Reload Video</span>
        </button>
      </div>
    );
  }

  const start = Math.floor(initialPosition);
  const src = start > 0 ? `${embedUrl}&start=${start}` : embedUrl;

  return (
    <div className="relative aspect-video w-full bg-black group overflow-hidden select-none">
      {/* YouTube IFrame Player (privacy-enhanced mode) */}
      <iframe
        src={src}
        title="Lesson Video"
        className="w-full h-full border-0 absolute inset-0"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowFullScreen
      />

      {/* Dynamic Security Watermark Overlay */}
      <div className="absolute top-4 right-4 pointer-events-none z-30 opacity-40 hover:opacity-20 transition-opacity">
        <span className="font-mono text-[11px] font-bold text-white bg-black/60 px-2.5 py-1 rounded-md backdrop-blur-sm tracking-wider">
          {watermarkText} • JP SMART SOLUTIONS
        </span>
      </div>

      <div className="absolute bottom-14 left-6 pointer-events-none z-30 opacity-25">
        <span className="font-mono text-[10px] text-white">
          LICENSED TO: {watermarkText}
        </span>
      </div>
    </div>
  );
}
