-- Batch 4 (12 Dec 2026): one in-progress assessment attempt per
-- student per assessment. startAttempt resumes an existing
-- submitted_at IS NULL row; this partial unique index makes that
-- race-proof (concurrent starts: one insert wins, the other gets
-- 23505 and the action resumes the winning row).
--
-- APPLY AFTER the Batch 4 code deploys (the 23505 handler ships with
-- it). WARNING: index creation FAILS if duplicate in-progress rows
-- already exist for the same (assessment_id, student_id). Check first:
--   SELECT assessment_id, student_id, count(*)
--   FROM public.assessment_attempts
--   WHERE submitted_at IS NULL
--   GROUP BY 1, 2 HAVING count(*) > 1;
-- Resolve any duplicates (finalize/close the extras) before applying.
CREATE UNIQUE INDEX IF NOT EXISTS assessment_attempts_one_in_progress
  ON public.assessment_attempts (assessment_id, student_id)
  WHERE submitted_at IS NULL;
