-- ============================================================
-- Academy 2.0 — Add course pace (live vs self-paced)
-- File: supabase/migrations/20261209000002_add_courses_pace.sql
-- Decision 9 Dec 2026 (Emmanuel): when listing a course, the admin
-- must be able to select "self-paced" as the course format, not just
-- type a number of days into the Duration box. Duration stays an
-- optional free-text field.
--
-- Adds courses.pace (TEXT, NOT NULL, DEFAULT 'live'): how the course
-- is delivered. 'live' = scheduled live classes (the existing Google
-- Meet courses); 'self_paced' = the student works through recorded
-- lessons at their own pace (YouTube-hosted lessons, PR #18).
--
-- The existing courses.mode column is deliberately NOT reused: mode
-- means where the course happens ('Online'), not how it is paced.
-- A column must not change meaning.
--
-- No data is modified: the DEFAULT backfills 'live' for all existing
-- rows, so the 5 live courses (and every draft) behave exactly as
-- before.
-- ============================================================

ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS pace TEXT NOT NULL DEFAULT 'live'
  CHECK (pace IN ('live', 'self_paced'));
