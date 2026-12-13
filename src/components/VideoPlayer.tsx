'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Maximize2, Minimize2, RefreshCw } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';

// Lesson videos are hosted on YouTube (Unlisted) — decision 9 Dec 2026.
// The player fetches the video ID and embed URL from /api/video/token,
// which only releases them to authorised users (active enrolment, free
// preview, or admin/instructor). Playback progress is synced periodically
// via YouTube's postMessage API (`enablejsapi=1`) to /api/video/progress.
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

const YOUTUBE_EMBED_ORIGIN = 'https://www.youtube-nocookie.com';
const PROGRESS_INTERVAL_MS = 15_000;

interface FullscreenDocument extends Document {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenDivElement extends HTMLDivElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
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
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenSupported, setFullscreenSupported] = useState(false);
  // iPhone Safari cannot fullscreen a div: keep YouTube native fullscreen
  // there instead of removing fullscreen entirely with fs=0.
  const [wrapperFullscreen] = useState<boolean>(() => {
    if (typeof document === 'undefined') return false;
    const doc = document as FullscreenDocument;
    const proto = HTMLDivElement.prototype as FullscreenDivElement;
    return Boolean(
      (doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? false) &&
        (typeof proto.requestFullscreen === 'function' ||
          typeof proto.webkitRequestFullscreen === 'function')
    );
  });

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const handshakeReceivedRef = useRef(false);
  const currentPositionRef = useRef<number>(Math.max(0, Math.floor(initialPosition)));
  const lastSavedPositionRef = useRef<number>(-1);
  const watchSecondsRef = useRef<number>(0);
  const lastSavedWatchRef = useRef<number>(0);
  const playSegmentStartRef = useRef<number | null>(null);
  const isPlayingRef = useRef<boolean>(false);

  const flushWatchAccumulator = useCallback(() => {
    if (playSegmentStartRef.current !== null) {
      const elapsed = Math.max(0, (Date.now() - playSegmentStartRef.current) / 1000);
      watchSecondsRef.current += elapsed;
      playSegmentStartRef.current = isPlayingRef.current ? Date.now() : null;
    }
  }, []);

  const sendProgress = useCallback(
    async (keepalive = false) => {
      flushWatchAccumulator();
      const pos = Math.max(0, Math.round(currentPositionRef.current));
      const watch = Math.max(0, Math.round(watchSecondsRef.current));

      if (
        pos === lastSavedPositionRef.current &&
        watch <= lastSavedWatchRef.current
      ) {
        return;
      }

      try {
        const res = await fetch('/api/video/progress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          keepalive,
          body: JSON.stringify({
            lessonId,
            courseId,
            positionSeconds: pos,
            durationSeconds: watch,
          }),
        });
        // Only mark saved on success, so a failed send retries on the
        // next interval/state change instead of being deduped away.
        if (res.ok) {
          lastSavedPositionRef.current = pos;
          lastSavedWatchRef.current = watch;
        }
      } catch {
        // Non-blocking telemetry: retry on next interval/state change.
      }
    },
    [courseId, flushWatchAccumulator, lessonId]
  );

  // Fetch video on mount
  useEffect(() => {
    let isMounted = true;
    handshakeReceivedRef.current = false;
    currentPositionRef.current = Math.max(0, Math.floor(initialPosition));
    lastSavedPositionRef.current = -1;
    watchSecondsRef.current = 0;
    lastSavedWatchRef.current = 0;
    playSegmentStartRef.current = null;
    isPlayingRef.current = false;

    async function fetchVideo() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/video/token?lessonId=${encodeURIComponent(lessonId)}`);
        const data: Partial<TokenResponse> & { error?: string } = await res.json();

        if (!res.ok) {
          throw new Error(data.error || 'Failed to authorize video playback');
        }

        if (!data.embedUrl || typeof data.embedUrl !== 'string') {
          throw new Error('Video is not available for this lesson');
        }

        if (isMounted) {
          const url = new URL(data.embedUrl);
          if (typeof window !== 'undefined') {
            url.searchParams.set('origin', window.location.origin);
          }
          setEmbedUrl(url.toString());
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
    };
  }, [initialPosition, lessonId]);

  const sendListeningHandshake = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(
        JSON.stringify({ event: 'listening', id: lessonId, channel: 'widget' }),
        YOUTUBE_EMBED_ORIGIN
      );
    } catch {
      // Ignore cross-origin timing errors while iframe is loading.
    }
  }, [lessonId]);

  // Listen to YouTube postMessage events + periodically flush progress.
  useEffect(() => {
    if (!embedUrl) return;

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== YOUTUBE_EMBED_ORIGIN) return;
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;

      let payload: unknown = event.data;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          return;
        }
      }
      if (!payload || typeof payload !== 'object') return;
      const msg = payload as {
        event?: string;
        info?: {
          currentTime?: number;
          playerState?: number;
        };
      };

      if (msg.event === 'infoDelivery' || msg.event === 'onReady') {
        handshakeReceivedRef.current = true;
      }

      if (msg.event === 'infoDelivery' && msg.info) {
        if (
          typeof msg.info.currentTime === 'number' &&
          Number.isFinite(msg.info.currentTime) &&
          msg.info.currentTime >= 0
        ) {
          currentPositionRef.current = msg.info.currentTime;
        }

        if (typeof msg.info.playerState === 'number') {
          const state = msg.info.playerState;
          if (state === 1) {
            // Playing
            if (!isPlayingRef.current) {
              isPlayingRef.current = true;
              playSegmentStartRef.current = Date.now();
            }
          } else {
            // Paused (2), Ended (0), Buffering (3), etc.
            if (isPlayingRef.current) {
              isPlayingRef.current = false;
              flushWatchAccumulator();
              if (state === 2 || state === 0) {
                void sendProgress(false);
              }
            }
          }
        }
      }
    };

    window.addEventListener('message', handleMessage);

    const handshakeRetry = setInterval(() => {
      if (!handshakeReceivedRef.current) {
        sendListeningHandshake();
      }
    }, 1000);

    const progressTimer = setInterval(() => {
      if (isPlayingRef.current) {
        void sendProgress(false);
      }
    }, PROGRESS_INTERVAL_MS);

    const handlePageHide = () => {
      if (isPlayingRef.current) {
        isPlayingRef.current = false;
      }
      void sendProgress(true);
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('pagehide', handlePageHide);
      clearInterval(handshakeRetry);
      clearInterval(progressTimer);
      if (isPlayingRef.current) {
        isPlayingRef.current = false;
      }
      void sendProgress(true);
    };
  }, [embedUrl, flushWatchAccumulator, sendListeningHandshake, sendProgress]);

  // Detect wrapper fullscreen support once mounted and track fullscreen state.
  useEffect(() => {
    if (!embedUrl) {
      setFullscreenSupported(false);
      setIsFullscreen(false);
      return;
    }

    const doc = document as FullscreenDocument;
    const el = wrapperRef.current as FullscreenDivElement | null;
    const docAllows = Boolean(
      doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? false
    );
    const elCanRequest = Boolean(
      el &&
        (typeof el.requestFullscreen === 'function' ||
          typeof el.webkitRequestFullscreen === 'function')
    );
    setFullscreenSupported(docAllows && elCanRequest);

    const handleFullscreenChange = () => {
      const currentFs =
        doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
      setIsFullscreen(Boolean(wrapperRef.current && currentFs === wrapperRef.current));
    };

    handleFullscreenChange();
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
    };
  }, [embedUrl]);

  const toggleFullscreen = useCallback(async () => {
    const doc = document as FullscreenDocument;
    const el = wrapperRef.current as FullscreenDivElement | null;
    if (!el) return;

    const currentFs = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
    try {
      if (currentFs === el) {
        if (typeof doc.exitFullscreen === 'function') {
          await doc.exitFullscreen();
        } else if (typeof doc.webkitExitFullscreen === 'function') {
          await doc.webkitExitFullscreen();
        }
      } else if (typeof el.requestFullscreen === 'function') {
        await el.requestFullscreen();
      } else if (typeof el.webkitRequestFullscreen === 'function') {
        await el.webkitRequestFullscreen();
      }
    } catch {
      // Browser denied fullscreen (e.g. policy or lost user activation).
    }
  }, []);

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
  const srcUrl = new URL(embedUrl);
  if (start > 0) {
    srcUrl.searchParams.set('start', String(start));
  }
  // Disable YouTube's native iframe fullscreen so entering fullscreen always
  // goes through the wrapper container where click-guards stay mounted.
  // Where wrapper fullscreen is unsupported, keep native fullscreen.
  if (wrapperFullscreen) {
    srcUrl.searchParams.set('fs', '0');
  }

  const blockYouTubeNavigation = (
    e: React.MouseEvent<HTMLDivElement>
  ) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={wrapperRef}
      className={`relative bg-black group overflow-hidden select-none ${
        isFullscreen ? 'w-full h-full' : 'aspect-video w-full'
      }`}
    >
      {/* YouTube IFrame Player (privacy-enhanced mode, iframe fullscreen disabled) */}
      <iframe
        ref={iframeRef}
        src={srcUrl.toString()}
        title="Lesson Video"
        onLoad={sendListeningHandshake}
        className="w-full h-full border-0 absolute inset-0"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowFullScreen={!wrapperFullscreen}
      />

      {/* Transparent click-guards (keep YouTube branding 100% visible per ToS,
          block outbound links on title/channel bar and bottom-right YouTube logo,
          while keeping center play/pause, bottom-left controls, and seek bar
          usable in both inline and wrapper-fullscreen modes). With fs=0, the
          YouTube logo sits at the bottom-right corner. */}
      <div
        aria-hidden="true"
        data-testid="yt-title-channel-guard"
        onClick={blockYouTubeNavigation}
        onMouseDown={blockYouTubeNavigation}
        onAuxClick={blockYouTubeNavigation}
        onContextMenu={blockYouTubeNavigation}
        className="absolute inset-x-0 top-0 z-20 h-14 sm:h-16 bg-transparent pointer-events-auto"
      />
      <div
        aria-hidden="true"
        data-testid="yt-logo-guard"
        onClick={blockYouTubeNavigation}
        onMouseDown={blockYouTubeNavigation}
        onAuxClick={blockYouTubeNavigation}
        onContextMenu={blockYouTubeNavigation}
        className={`absolute bottom-0 z-20 h-8 sm:h-9 bg-transparent pointer-events-auto ${
          wrapperFullscreen
            ? 'right-0 w-[76px] sm:w-[88px]'
            : 'right-[44px] sm:right-[52px] w-[60px] sm:w-[68px]'
        }`}
      />

      {/* Custom wrapper fullscreen button (hidden when browser lacks support) */}
      {fullscreenSupported && (
        <button
          type="button"
          data-testid="custom-fullscreen-btn"
          onClick={() => void toggleFullscreen()}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          className="absolute bottom-14 right-4 z-30 inline-flex items-center justify-center h-9 w-9 rounded-lg bg-black/70 hover:bg-black/90 text-white border border-white/15 backdrop-blur-sm transition-all opacity-80 group-hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          {isFullscreen ? (
            <Minimize2 className="h-4 w-4" />
          ) : (
            <Maximize2 className="h-4 w-4" />
          )}
        </button>
      )}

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
