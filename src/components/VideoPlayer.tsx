'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Captions,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Settings,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { isValidYouTubeVideoId } from '@/lib/youtube';

// Lesson videos are hosted on YouTube (Unlisted) — decision 9 Dec 2026.
// The player fetches the video ID and embed URL from /api/video/token,
// which only releases them to authorised users (active enrolment, free
// preview, or admin/instructor). Playback progress is synced periodically
// via YouTube's postMessage API (`enablejsapi=1`) to /api/video/progress.
//
// Custom-controls player (14 Dec 2026): students kept tapping through to
// YouTube (title bar, logo, end screen). The iframe now runs with
// controls=0 / fs=0 / disablekb=1, is pointer-events-none, and sits under
// a transparent shield covering the WHOLE video area, so no tap, click,
// right-click or long-press ever reaches YouTube. All interaction goes
// through our own external control bar below the video, which drives the
// player via postMessage commands. Fullscreen is requested on our wrapper
// (never the iframe), so shield + controls stay mounted; where wrapper
// fullscreen is unsupported (iPhone Safari) a CSS pseudo-fullscreen is
// used instead of YouTube's native fullscreen.
//
// Honest limits: this stops in-page navigation to YouTube. It cannot stop
// a student extracting the Unlisted video ID from the page/network and
// opening it elsewhere — only private hosting (e.g. Bunny Stream with
// signed URLs) closes that. YouTube branding may still be visible on the
// paused/ended frame behind the shield; it is simply not tappable.
interface VideoPlayerProps {
  lessonId: string;
  initialPosition?: number;
  initialCoveragePercent?: number;
  initialCompleted?: boolean;
  watermarkText?: string;
  courseId?: string;
}

interface TokenResponse {
  videoId: string;
  embedUrl: string;
}

const YOUTUBE_EMBED_ORIGIN = 'https://www.youtube-nocookie.com';
// The embed is created on youtube-nocookie, but YouTube may serve/redirect
// the player document from www.youtube.com in some regions/previews. Accept
// postMessage only from these two exact origins AND only from our iframe
// (source check below); commands are posted to both exact origins and the
// browser delivers only to the document whose origin matches, so no '*'
// targetOrigin is ever used. CSP frame-src mirrors these two hosts.
const YOUTUBE_PLAYER_ORIGINS = [
  YOUTUBE_EMBED_ORIGIN,
  'https://www.youtube.com',
] as const;
const PROGRESS_INTERVAL_MS = 10_000;
const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
// Video quality: YouTube deprecated setPlaybackQuality /
// getAvailableQualityLevels in Oct 2019 and states calls are no-ops;
// final quality is chosen by YouTube from connection + player size.
// This selector is therefore best-effort only: it sends the legacy
// command (some embeds still honour it) and is labelled as such in
// the UI. Reliable quality control requires private hosting (Bunny).
const QUALITY_LEVELS = [
  { value: 'auto', label: 'Auto' },
  { value: 'tiny', label: '144p' },
  { value: 'small', label: '240p' },
  { value: 'medium', label: '360p' },
  { value: 'large', label: '480p' },
  { value: 'hd720', label: '720p' },
  { value: 'hd1080', label: '1080p' },
] as const;
type QualityValue = (typeof QUALITY_LEVELS)[number]['value'];
const QUALITY_STORAGE_KEY = 'jp-video-quality';

interface FullscreenDocument extends Document {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenDivElement extends HTMLDivElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function VideoPlayer({
  lessonId,
  initialPosition = 0,
  initialCoveragePercent = 0,
  initialCompleted = false,
  watermarkText = 'JP SMART SOLUTIONS',
  courseId,
}: VideoPlayerProps) {
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);

  // Playback state mirrored from the YouTube player.
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [ended, setEnded] = useState(false);
  const [currentTime, setCurrentTime] = useState(() =>
    Math.max(0, Math.floor(initialPosition))
  );
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [captionsOn, setCaptionsOn] = useState(false);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [quality, setQuality] = useState<QualityValue>('auto');
  const qualityRef = useRef<QualityValue>('auto');
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [coveragePercent, setCoveragePercent] = useState(initialCoveragePercent);
  const [lessonCompleted, setLessonCompleted] = useState(initialCompleted);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const handshakeReceivedRef = useRef(false);
  const currentPositionRef = useRef<number>(Math.max(0, Math.floor(initialPosition)));
  const lastSavedPositionRef = useRef<number>(-1);
  const watchSecondsRef = useRef<number>(0);
  const lastSavedWatchRef = useRef<number>(0);
  const playSegmentStartRef = useRef<number | null>(null);
  const isPlayingRef = useRef<boolean>(false);
  const scrubbingRef = useRef(false);
  const scrubTimeRef = useRef<number | null>(null);
  const pendingPlayRef = useRef(false);
  // Hydrogen debug: guard resume position + rapid toggles.
  const hasStartedRef = useRef(false);
  const lastToggleAtRef = useRef(0);
  const desiredPlayingRef = useRef<boolean | null>(null);
  const segmentStartRef = useRef<number | null>(null);
  const rateRef = useRef(1);
  const durationRef = useRef(0);
  // Serializes progress beats so interval/pause/seek flushes cannot
  // arrive out of order or duplicate the same segment.
  const sendQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lastSentKeyRef = useRef<string>('');
  const lastSentAtRef = useRef(0);
  const currentLessonRef = useRef(lessonId);
  currentLessonRef.current = lessonId;

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(QUALITY_STORAGE_KEY);
      if (stored && QUALITY_LEVELS.some((q) => q.value === stored)) {
        setQuality(stored as QualityValue);
        qualityRef.current = stored as QualityValue;
      }
    } catch { /* storage unavailable */ }
  }, []);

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
      const pos = Math.max(0, currentPositionRef.current);
      const segStart = segmentStartRef.current;
      const segEnd = pos;
      // Capture + advance synchronously so seeks/rate changes after this
      // call can never stretch the segment being sent.
      segmentStartRef.current = isPlayingRef.current ? segEnd : null;
      const hasSegment = segStart !== null && segEnd > segStart;
      if (!hasSegment && Math.round(pos) === lastSavedPositionRef.current) return;
      // Duplicate flush guard: pause + pagehide + unmount can all fire
      // for the same segment/position; send it once.
      const dedupeKey = `${lessonId}:${hasSegment ? segStart : ''}:${hasSegment ? segEnd : ''}:${Math.round(pos)}`;
      if (
        dedupeKey === lastSentKeyRef.current &&
        Date.now() - lastSentAtRef.current < 3000
      ) return;
      lastSentKeyRef.current = dedupeKey;
      lastSentAtRef.current = Date.now();
      const payload = {
        lessonId,
        courseId,
        positionSeconds: pos,
        durationSeconds: Math.round(watchSecondsRef.current),
        segmentStart: hasSegment ? segStart : null,
        segmentEnd: hasSegment ? segEnd : null,
        rate: rateRef.current,
        videoDurationSeconds: durationRef.current,
      };
      const doSend = async () => {
        try {
          const res = await fetch('/api/video/progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            keepalive,
            body: JSON.stringify(payload),
          });
          if (res.ok) {
            lastSavedPositionRef.current = Math.round(pos);
            const data = await res.json().catch(() => null);
            // Ignore a late response from the previous lesson.
            if (payload.lessonId === currentLessonRef.current) {
              if (data && typeof data.coveragePercent === 'number') {
                setCoveragePercent((prev) => Math.max(prev, data.coveragePercent));
              }
              if (data?.completed === true) setLessonCompleted(true);
            }
          } else {
            lastSentKeyRef.current = '';
            if (hasSegment && segmentStartRef.current === segEnd) {
              segmentStartRef.current = segStart; // retry segment next beat
            }
          }
        } catch {
          lastSentKeyRef.current = '';
          if (hasSegment && segmentStartRef.current === segEnd) {
            segmentStartRef.current = segStart;
          }
        }
      };
      // Always queue (keepalive is on the fetch itself) so an unload
      // flush can never overtake an in-flight beat and lose coverage.
      sendQueueRef.current = sendQueueRef.current.then(doSend, doSend);
      await sendQueueRef.current;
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
    segmentStartRef.current = null;
    isPlayingRef.current = false;
    // Cross-video reset: never carry coverage/completion/duration/rate
    // or a half-open segment from the previous lesson into this one.
    durationRef.current = 0;
    rateRef.current = 1;
    hasStartedRef.current = false;
    desiredPlayingRef.current = null;
    pendingPlayRef.current = false;
    lastSentKeyRef.current = '';
    setCoveragePercent(initialCoveragePercent);
    setLessonCompleted(initialCompleted);
    setRate(1);
    setReady(false);
    setPlaying(false);
    setBuffering(false);
    setEnded(false);
    setDuration(0);
    setCurrentTime(Math.max(0, Math.floor(initialPosition)));

    async function fetchVideo() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/video/token?lessonId=${encodeURIComponent(lessonId)}`);
        const data: Partial<TokenResponse> & { error?: string } = await res.json();

        if (!res.ok) {
          throw new Error(data.error || 'Failed to authorize video playback');
        }

        // Client-side validation (defence in depth with the server check):
        // never trust an arbitrary embedUrl. The video ID must be a valid
        // 11-character YouTube ID and the URL must be exactly the
        // youtube-nocookie embed for that same ID; the embed URL is then
        // rebuilt canonically so no extra host/path/query can be smuggled in.
        if (
          !data.videoId ||
          typeof data.videoId !== 'string' ||
          !isValidYouTubeVideoId(data.videoId) ||
          !data.embedUrl ||
          typeof data.embedUrl !== 'string'
        ) {
          throw new Error('Video is not available for this lesson');
        }
        let parsedEmbed: URL;
        try {
          parsedEmbed = new URL(data.embedUrl);
        } catch {
          throw new Error('Video is not available for this lesson');
        }
        if (
          parsedEmbed.origin !== YOUTUBE_EMBED_ORIGIN ||
          parsedEmbed.pathname !== `/embed/${data.videoId}`
        ) {
          throw new Error('Video is not available for this lesson');
        }

        if (isMounted) {
          const url = new URL(
            `${YOUTUBE_EMBED_ORIGIN}/embed/${data.videoId}`
          );
          url.searchParams.set('rel', '0');
          url.searchParams.set('enablejsapi', '1');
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
  }, [initialPosition, initialCoveragePercent, initialCompleted, lessonId]);

  const sendListeningHandshake = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      for (const origin of YOUTUBE_PLAYER_ORIGINS) {
        win.postMessage(
          JSON.stringify({ event: 'listening', id: lessonId, channel: 'widget' }),
          origin
        );
      }
    } catch {
      // Ignore cross-origin timing errors while iframe is loading.
    }
  }, [lessonId]);

  // Drive the YouTube player through its postMessage command channel.
  // The iframe itself never receives pointer input (shield + pointer-events-none).
  const command = useCallback((func: string, args: unknown[] = []) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      for (const origin of YOUTUBE_PLAYER_ORIGINS) {
        win.postMessage(
          JSON.stringify({ event: 'command', func, args }),
          origin
        );
      }
    } catch {
      // Player not loaded yet; state sync will catch up via infoDelivery.
    }
  }, []);

  const applyPlayerState = useCallback(
    (state: number) => {
      // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
      setBuffering(state === 3);
      setEnded(state === 0);
      if (state === 1) {
        hasStartedRef.current = true;
        desiredPlayingRef.current = true;
        setPlaying(true);
        // Best-effort quality hint (legacy API, may be ignored).
        if (qualityRef.current !== 'auto') {
          command('setPlaybackQuality', [qualityRef.current]);
        }
        if (!isPlayingRef.current) {
          isPlayingRef.current = true;
          playSegmentStartRef.current = Date.now();
          if (segmentStartRef.current === null) {
            segmentStartRef.current = currentPositionRef.current;
          }
        }
      } else {
        // Buffering (3) keeps the previous play/pause icon: flipping to
        // Play mid-buffer invites a tap that pauses a playing video.
        if (state !== 3) setPlaying(false);
        // Sync optimistic toggle state on a real pause/end, unless it
        // is the lagging echo of a toggle we just sent (<1s), which
        // would undo the student's tap.
        if (
          (state === 2 || state === 0) &&
          Date.now() - lastToggleAtRef.current > 1000
        ) {
          desiredPlayingRef.current = false;
        }
        if (isPlayingRef.current) {
          isPlayingRef.current = false;
          flushWatchAccumulator();
          if (state === 2 || state === 0) {
            void sendProgress(false);
          }
        }
      }
    },
    [command, flushWatchAccumulator, sendProgress]
  );

  // Listen to YouTube postMessage events + periodically flush progress.
  useEffect(() => {
    if (!embedUrl) return;

    const handleMessage = (event: MessageEvent) => {
      if (!(YOUTUBE_PLAYER_ORIGINS as readonly string[]).includes(event.origin)) return;
      // Fail closed: only OUR iframe may drive player state. If the ref
      // is gone (unmounting), ignore messages rather than accepting any
      // window that happens to share a YouTube origin.
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;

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
        info?:
          | number
          | {
              currentTime?: number;
              duration?: number;
              playerState?: number;
              volume?: number;
              muted?: boolean;
              playbackRate?: number;
            };
      };

      if (msg.event === 'infoDelivery' || msg.event === 'onReady') {
        handshakeReceivedRef.current = true;
        setReady(true);
        if (pendingPlayRef.current) {
          pendingPlayRef.current = false;
          command('playVideo');
        }
      }

      if (msg.event === 'onStateChange' && typeof msg.info === 'number') {
        applyPlayerState(msg.info);
        return;
      }

      if (msg.event === 'onPlaybackRateChange' && typeof msg.info === 'number') {
        if (PLAYBACK_RATES.includes(msg.info)) {
          if (msg.info !== rateRef.current) void sendProgress(false);
          rateRef.current = msg.info;
          setRate(msg.info);
        }
        return;
      }

      if (msg.event === 'infoDelivery' && msg.info && typeof msg.info === 'object') {
        const info = msg.info;
        if (
          typeof info.currentTime === 'number' &&
          Number.isFinite(info.currentTime) &&
          info.currentTime >= 0
        ) {
          // Resume guard: early infoDelivery reports 0 before the
          // start= offset applies; don't clobber a saved resume point.
          const resumeClobber =
            !hasStartedRef.current &&
            initialPosition > 5 &&
            info.currentTime < 1;
          if (!resumeClobber) {
            currentPositionRef.current = info.currentTime;
            if (!scrubbingRef.current) setCurrentTime(info.currentTime);
          }
        }
        if (
          typeof info.duration === 'number' &&
          Number.isFinite(info.duration) &&
          info.duration > 0
        ) {
          setDuration(info.duration);
          durationRef.current = info.duration;
        }
        if (typeof info.volume === 'number' && Number.isFinite(info.volume)) {
          setVolume(Math.min(100, Math.max(0, Math.round(info.volume))));
        }
        if (typeof info.muted === 'boolean') setMuted(info.muted);
        if (
          typeof info.playbackRate === 'number' &&
          PLAYBACK_RATES.includes(info.playbackRate)
        ) {
          rateRef.current = info.playbackRate;
          setRate(info.playbackRate);
        }
        if (typeof info.playerState === 'number') {
          applyPlayerState(info.playerState);
        }
      }
    };

    window.addEventListener('message', handleMessage);

    let handshakeAttempts = 0;
    const handshakeRetry = setInterval(() => {
      if (handshakeReceivedRef.current) return;
      handshakeAttempts += 1;
      if (handshakeAttempts > 20) {
        clearInterval(handshakeRetry);
        setError('Video player did not respond. Please reload the lesson.');
        return;
      }
      sendListeningHandshake();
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
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden' && isPlayingRef.current) {
        command('pauseVideo'); // no muted background-tab farming
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibility);
      clearInterval(handshakeRetry);
      clearInterval(progressTimer);
      if (isPlayingRef.current) {
        isPlayingRef.current = false;
      }
      void sendProgress(true);
    };
  }, [embedUrl, applyPlayerState, command, sendListeningHandshake, sendProgress, initialPosition]);

  // Track wrapper fullscreen state.
  useEffect(() => {
    if (!embedUrl) {
      setIsFullscreen(false);
      return;
    }
    const doc = document as FullscreenDocument;
    const handleFullscreenChange = () => {
      const currentFs =
        doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
      setIsFullscreen(Boolean(wrapperRef.current && currentFs === wrapperRef.current));
      setSpeedMenuOpen(false);
      setQualityMenuOpen(false);
    };
    handleFullscreenChange();
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
    };
  }, [embedUrl]);

  // Pseudo-fullscreen (iPhone Safari cannot fullscreen a div): lock scroll
  // and let Escape exit, mirroring native fullscreen behaviour.
  useEffect(() => {
    if (!pseudoFullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPseudoFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [pseudoFullscreen]);

  useEffect(() => {
    if (!speedMenuOpen && !qualityMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('[data-player-menu]')) {
        setSpeedMenuOpen(false);
        setQualityMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [speedMenuOpen, qualityMenuOpen]);

  const inFullscreen = isFullscreen || pseudoFullscreen;

  const toggleFullscreen = useCallback(async () => {
    const doc = document as FullscreenDocument;
    const el = wrapperRef.current as FullscreenDivElement | null;
    if (!el) return;

    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      return;
    }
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
      } else {
        // No wrapper fullscreen on this browser (iPhone Safari): use CSS
        // pseudo-fullscreen so the shield/controls stay in charge instead
        // of handing the student YouTube's native fullscreen player.
        setPseudoFullscreen(true);
      }
    } catch {
      // Only fall back to pseudo-fullscreen when ENTERING; a failed
      // exit must not trap the student in pseudo-fullscreen.
      if (currentFs !== el) setPseudoFullscreen(true);
    }
  }, [pseudoFullscreen]);

  const togglePlay = useCallback(() => {
    // Rapid-toggle guard: state lags postMessage, so double taps could
    // send play+play. Debounce + optimistic desired state.
    const now = Date.now();
    if (now - lastToggleAtRef.current < 300) return;
    lastToggleAtRef.current = now;
    if (ended) {
      hasStartedRef.current = true;
      desiredPlayingRef.current = true;
      setPlaying(true);
      command('seekTo', [0, true]);
      command('playVideo');
      setEnded(false);
      return;
    }
    if (!ready && !playing) {
      pendingPlayRef.current = !pendingPlayRef.current;
      return;
    }
    const current = desiredPlayingRef.current ?? playing;
    const next = !current;
    desiredPlayingRef.current = next;
    setPlaying(next);
    command(next ? 'playVideo' : 'pauseVideo');
  }, [command, ended, playing, ready]);

  const seekTo = useCallback(
    (seconds: number) => {
      if (!ready) return;
      const target = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
      hasStartedRef.current = true;
      void sendProgress(false); // close watched segment at pre-seek position
      command('seekTo', [target, true]);
      currentPositionRef.current = target;
      segmentStartRef.current = isPlayingRef.current ? target : null;
      setCurrentTime(target);
      setEnded(false);
    },
    [command, duration, ready, sendProgress]
  );

  const skip = useCallback(
    (delta: number) => seekTo(currentPositionRef.current + delta),
    [seekTo]
  );

  const commitScrub = useCallback(() => {
    // pointerup + touchend + blur can all fire for one scrub, and the
    // state closure still holds the old scrubTime after the first
    // commit — guard on the ref so the seek commits exactly once.
    if (scrubTimeRef.current === null) return;
    const target = scrubTimeRef.current;
    scrubTimeRef.current = null;
    scrubbingRef.current = false;
    setScrubTime(null);
    seekTo(target);
  }, [seekTo]);

  const changeVolume = useCallback(
    (value: number) => {
      const v = Math.min(100, Math.max(0, Math.round(value)));
      setVolume(v);
      command('setVolume', [v]);
      if (v > 0 && muted) {
        command('unMute');
        setMuted(false);
      }
      if (v === 0 && !muted) {
        command('mute');
        setMuted(true);
      }
    },
    [command, muted]
  );

  const toggleMute = useCallback(() => {
    command(muted ? 'unMute' : 'mute');
    setMuted(!muted);
  }, [command, muted]);

  const changeRate = useCallback(
    (value: number) => {
      void sendProgress(false); // close segment at old rate
      rateRef.current = value;
      setRate(value);
      setSpeedMenuOpen(false);
      command('setPlaybackRate', [value]);
    },
    [command, sendProgress]
  );

  const changeQuality = useCallback(
    (value: QualityValue) => {
      setQuality(value);
      qualityRef.current = value;
      setQualityMenuOpen(false);
      try {
        window.localStorage.setItem(QUALITY_STORAGE_KEY, value);
      } catch { /* storage unavailable */ }
      if (value !== 'auto') command('setPlaybackQuality', [value]);
    },
    [command]
  );

  const toggleCaptions = useCallback(() => {
    // Best-effort: only works when the video has a caption track. The
    // captions module is loaded/unloaded through the same command channel.
    command(captionsOn ? 'unloadModule' : 'loadModule', ['captions']);
    setCaptionsOn(!captionsOn);
  }, [captionsOn, command]);

  const onWrapperKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Space/key safety: never hijack keys from interactive or editable
    // elements (buttons activate on Space natively — handling it here too
    // would double-toggle), never act on modified/repeated keys, and only
    // handle shortcuts when focus is on the wrapper/shield itself.
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape' && (speedMenuOpen || qualityMenuOpen)) {
      e.stopPropagation();
      setSpeedMenuOpen(false);
      setQualityMenuOpen(false);
      return;
    }
    const target = e.target as HTMLElement;
    if (
      target !== e.currentTarget &&
      !target.hasAttribute('data-yt-shield')
    ) {
      return;
    }
    if (
      target.isContentEditable ||
      ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A'].includes(target.tagName)
    ) {
      return;
    }
    if (e.key === ' ' || e.key.toLowerCase() === 'k') {
      e.preventDefault();
      togglePlay();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      skip(10);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      skip(-10);
    } else if (e.key.toLowerCase() === 'f') {
      void toggleFullscreen();
    } else if (e.key.toLowerCase() === 'm') {
      toggleMute();
    }
  };

  if (loading) {
    return (
      <div className="flex w-full flex-col bg-slate-950">
        <div className="aspect-video w-full">
          <Skeleton className="h-full w-full bg-slate-900" />
        </div>
        {/* Reserve the control-bar height so layout does not jump when
            the player (video + external controls) replaces the skeleton. */}
        <div aria-hidden="true" className="h-28 shrink-0 sm:h-[84px]" />
      </div>
    );
  }

  if (error || !embedUrl) {
    return (
      <div className="flex w-full flex-col bg-slate-950">
        <div className="flex aspect-video w-full flex-col items-center justify-center space-y-3 p-6 text-center text-white">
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
        <div aria-hidden="true" className="h-28 shrink-0 sm:h-[84px]" />
      </div>
    );
  }

  const start = Math.floor(initialPosition);
  const srcUrl = new URL(embedUrl);
  if (start > 0) {
    srcUrl.searchParams.set('start', String(start));
  }
  // Our controls replace YouTube's entirely: no native control bar, no
  // native fullscreen button, no keyboard shortcuts into the iframe, no
  // annotations. Branding on the paused frame stays visible but the
  // shield makes it untappable.
  srcUrl.searchParams.set('controls', '0');
  srcUrl.searchParams.set('fs', '0');
  srcUrl.searchParams.set('disablekb', '1');
  srcUrl.searchParams.set('iv_load_policy', '3');
  srcUrl.searchParams.set('playsinline', '1');
  srcUrl.searchParams.set('rel', '0');

  const displayTime = scrubTime ?? currentTime;
  const controlButtonClass =
    'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white transition-colors hover:bg-white/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40';

  return (
    <div
      ref={wrapperRef}
      tabIndex={0}
      onKeyDown={onWrapperKeyDown}
      aria-label="Lesson video player"
      className={`flex w-full flex-col bg-black select-none focus:outline-none [&:fullscreen]:h-full [&:fullscreen]:w-full ${
        pseudoFullscreen
          ? 'fixed inset-0 z-[100] h-full'
          : isFullscreen
            ? 'h-full'
            : ''
      }`}
    >
      {/* Video area: iframe + full-coverage shield */}
      <div
        className={`relative w-full overflow-hidden bg-black ${
          inFullscreen ? 'min-h-0 flex-1' : 'aspect-video'
        }`}
      >
        <iframe
          ref={iframeRef}
          src={srcUrl.toString()}
          title="Lesson Video"
          tabIndex={-1}
          aria-hidden="true"
          onLoad={sendListeningHandshake}
          className="pointer-events-none absolute inset-0 h-full w-full border-0"
          allow="accelerometer; autoplay; encrypted-media; gyroscope"
        />

        {/* Transparent shield: covers the entire video so taps/clicks
            (title, channel, logo, end-screen cards, centre) never reach
            YouTube. A tap toggles play/pause through OUR handler. */}
        <div
          aria-hidden="true"
          data-testid="yt-shield"
          data-yt-shield="true"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            togglePlay();
          }}
          onDoubleClick={(e) => {
            e.preventDefault();
            void toggleFullscreen();
          }}
          onContextMenu={(e) => e.preventDefault()}
          onAuxClick={(e) => e.preventDefault()}
          className="absolute inset-0 z-20 cursor-pointer touch-manipulation bg-transparent"
          style={{ WebkitTapHighlightColor: 'transparent' }}
        />

        {/* Ended overlay: covers YouTube's end screen / related cards */}
        {ended && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/70">
            <button
              type="button"
              onClick={togglePlay}
              aria-label="Replay lesson"
              className="inline-flex h-16 w-16 items-center justify-center rounded-full bg-white text-black transition-transform hover:scale-105 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <RotateCcw className="h-7 w-7" />
            </button>
            <span className="text-sm font-semibold text-white">Replay lesson</span>
          </div>
        )}

        {/* Big centre play button while paused (our button, above shield) */}
        {!playing && !ended && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label={!ready || buffering ? 'Loading lesson' : 'Play lesson'}
            data-testid="custom-play-btn"
            className="absolute left-1/2 top-1/2 z-30 inline-flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white backdrop-blur-sm transition-transform hover:scale-105 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            {buffering || !ready ? (
              <Loader2 className="h-7 w-7 animate-spin" />
            ) : (
              <Play className="ml-1 h-7 w-7 fill-current" />
            )}
          </button>
        )}

        {buffering && !ended && (
          <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/60 p-3 text-white">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        )}

        {/* Dynamic Security Watermark Overlay */}
        <div className="pointer-events-none absolute right-4 top-4 z-30 opacity-40">
          <span className="rounded-md bg-black/60 px-2.5 py-1 font-mono text-[11px] font-bold tracking-wider text-white backdrop-blur-sm">
            {watermarkText} • JP SMART SOLUTIONS
          </span>
        </div>
        <div className="pointer-events-none absolute bottom-3 left-4 z-30 opacity-25">
          <span className="font-mono text-[10px] text-white">
            LICENSED TO: {watermarkText}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 bg-slate-950 px-3 py-2 text-xs font-semibold text-white">
        <span>{lessonCompleted ? 'Lesson completed' : 'Watch 90% to complete'}</span>
        <span aria-live="polite">{Math.floor(Math.min(100, coveragePercent))}% watched</span>
      </div>
      {/* External control bar — outside the video, always ours */}
      <div
        data-testid="custom-controls"
        className="shrink-0 space-y-1 bg-slate-950 px-2 pb-2 pt-1 text-white sm:px-3"
      >
        {/* Seek bar */}
        <div className="flex items-center gap-2">
          <span className="w-12 shrink-0 text-right font-mono text-[11px] tabular-nums text-slate-300">
            {formatTime(displayTime)}
          </span>
          <input
            type="range"
            aria-label="Seek"
            min={0}
            max={duration > 0 ? duration : 0}
            step={0.1}
            value={Math.min(displayTime, duration > 0 ? duration : displayTime)}
            disabled={duration <= 0}
            onChange={(e) => {
              scrubbingRef.current = true;
              scrubTimeRef.current = Number(e.target.value);
              setScrubTime(Number(e.target.value));
            }}
            onPointerUp={commitScrub}
            onTouchEnd={commitScrub}
            onKeyUp={commitScrub}
            onBlur={commitScrub}
            className="h-2 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-white/25 accent-red-600 disabled:opacity-40 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-red-600"
          />
          <span className="w-12 shrink-0 font-mono text-[11px] tabular-nums text-slate-300">
            {formatTime(duration)}
          </span>
        </div>

        {/* Buttons row (wraps on small phones) */}
        <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? 'Pause' : 'Play'}
            className={controlButtonClass}
          >
            {playing ? (
              <Pause className="h-5 w-5 fill-current" />
            ) : (
              <Play className="ml-0.5 h-5 w-5 fill-current" />
            )}
          </button>
          <button
            type="button"
            onClick={() => skip(-10)}
            aria-label="Back 10 seconds"
            className={controlButtonClass}
          >
            <RotateCcw className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => skip(10)}
            aria-label="Forward 10 seconds"
            className={controlButtonClass}
          >
            <RotateCw className="h-5 w-5" />
          </button>

          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? 'Unmute' : 'Mute'}
            className={controlButtonClass}
          >
            {muted || volume === 0 ? (
              <VolumeX className="h-5 w-5" />
            ) : (
              <Volume2 className="h-5 w-5" />
            )}
          </button>
          <input
            type="range"
            aria-label="Volume"
            min={0}
            max={100}
            step={1}
            value={muted ? 0 : volume}
            onChange={(e) => changeVolume(Number(e.target.value))}
            className="hidden h-1.5 w-20 cursor-pointer appearance-none rounded-full bg-white/25 accent-white min-[420px]:block [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
          />

          <div className="flex-1" />

          <button
            type="button"
            onClick={toggleCaptions}
            aria-label={captionsOn ? 'Turn captions off' : 'Turn captions on'}
            aria-pressed={captionsOn}
            title="Captions (when the video has them)"
            className={`${controlButtonClass} ${captionsOn ? 'bg-white/20' : ''}`}
          >
            <Captions className="h-5 w-5" />
          </button>

          {/* Custom speed menu rendered inside the wrapper: a native
              <select> popup is unreliable/exits in fullscreen on some
              browsers, this menu stays in our fullscreen element. */}
          <div className="relative shrink-0" data-player-menu="true">
            <button
              type="button"
              onClick={() => {
                setQualityMenuOpen(false);
                setSpeedMenuOpen((open) => !open);
              }}
              aria-haspopup="menu"
              aria-expanded={speedMenuOpen}
              aria-label="Playback speed"
              className="h-10 min-w-14 cursor-pointer rounded-lg bg-white/10 px-2 text-sm font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              {rate}×
            </button>
            {speedMenuOpen && (
              <div
                role="menu"
                aria-label="Playback speed"
                className="absolute bottom-12 right-0 z-40 min-w-24 overflow-hidden rounded-lg border border-white/15 bg-slate-900 py-1 shadow-xl"
              >
                {PLAYBACK_RATES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="menuitemradio"
                    aria-checked={rate === r}
                    onClick={() => changeRate(r)}
                    className={`block h-10 w-full px-3 text-left text-sm font-semibold text-white hover:bg-white/15 focus:outline-none focus-visible:bg-white/15 ${
                      rate === r ? 'bg-white/20' : ''
                    }`}
                  >
                    {r}×
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="relative shrink-0" data-player-menu="true">
            <button
              type="button"
              onClick={() => {
                setSpeedMenuOpen(false);
                setQualityMenuOpen((open) => !open);
              }}
              aria-haspopup="menu"
              aria-expanded={qualityMenuOpen}
              aria-label="Video quality"
              title="Video quality (YouTube may override)"
              className="inline-flex h-10 min-w-14 cursor-pointer items-center justify-center gap-1 rounded-lg bg-white/10 px-2 text-sm font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <Settings className="h-4 w-4" />
              {QUALITY_LEVELS.find((q) => q.value === quality)?.label}
            </button>
            {qualityMenuOpen && (
              <div
                role="menu"
                aria-label="Video quality"
                className="absolute bottom-12 right-0 z-40 min-w-36 overflow-hidden rounded-lg border border-white/15 bg-slate-900 py-1 shadow-xl"
              >
                {QUALITY_LEVELS.map((q) => (
                  <button
                    key={q.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={quality === q.value}
                    onClick={() => changeQuality(q.value)}
                    className={`block h-10 w-full px-3 text-left text-sm font-semibold text-white hover:bg-white/15 focus:outline-none focus-visible:bg-white/15 ${
                      quality === q.value ? 'bg-white/20' : ''
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
                <p className="px-3 py-2 text-[11px] leading-snug text-slate-400">
                  YouTube sets final quality from your connection and may
                  override this choice.
                </p>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            aria-label={inFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            title={inFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            data-testid="custom-fullscreen-btn"
            className={controlButtonClass}
          >
            {inFullscreen ? (
              <Minimize2 className="h-5 w-5" />
            ) : (
              <Maximize2 className="h-5 w-5" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
