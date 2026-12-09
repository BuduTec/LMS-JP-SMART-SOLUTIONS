-- ============================================================
-- Academy 2.0 — Add YouTube video ID to lessons
-- File: supabase/migrations/20261209000001_add_lessons_video_youtube_id.sql
-- Decision 9 Dec 2026 (Emmanuel): lesson videos move from Cloudflare
-- Stream to YouTube (Unlisted). See
-- workspace/budutech/jp-smart-solutions-academy-2.0/youtube-video-hosting-plan-2026-12-09.md
-- and the roadmap §2 decision entry.
--
-- Adds lessons.video_youtube_id (nullable TEXT): the 11-character
-- YouTube video ID of the lesson's Unlisted video, as uploaded by the
-- course owner in YouTube Studio and attached from the admin dashboard.
-- The CHECK constrains stored values to the YouTube ID alphabet
-- (A-Z, a-z, 0-9, _ and -) at exactly 11 characters, or NULL.
--
-- The existing lessons.video_cf_uid column is left in place, unused.
-- It is never reused for a YouTube ID: a column must not change meaning.
-- video_provider already accepts 'youtube'
-- (migration 20261204000001 CHECK constraint), so no change is needed there.
--
-- No data is modified: there are 0 lessons in the live database.
-- ============================================================

ALTER TABLE public.lessons
  ADD COLUMN IF NOT EXISTS video_youtube_id TEXT
  CHECK (video_youtube_id IS NULL OR video_youtube_id ~ '^[A-Za-z0-9_-]{11}$');
