-- Optional per-currency original / compare-at price on course_prices.
-- When set, course_prices.amount remains the active sale / charged price
-- and compare_at_amount must strictly exceed amount (and stay within
-- positive bounds). Compare-at is display-only: checkout, coupons and
-- payment verification resolve amount only, never compare_at_amount.
--
-- DEPLOYMENT ORDER: apply this migration BEFORE deploying code that
-- selects compare_at_amount, otherwise catalogue/checkout queries that
-- embed the column will error until the column exists.

ALTER TABLE course_prices
  ADD COLUMN IF NOT EXISTS compare_at_amount numeric(12,2) NULL;

ALTER TABLE course_prices
  DROP CONSTRAINT IF EXISTS course_prices_amount_max;
ALTER TABLE course_prices
  ADD CONSTRAINT course_prices_amount_max
  CHECK (amount <= 1000000000);

ALTER TABLE course_prices
  DROP CONSTRAINT IF EXISTS course_prices_compare_at_positive;
ALTER TABLE course_prices
  ADD CONSTRAINT course_prices_compare_at_positive
  CHECK (compare_at_amount IS NULL OR compare_at_amount > 0);

ALTER TABLE course_prices
  DROP CONSTRAINT IF EXISTS course_prices_compare_at_gt_amount;
ALTER TABLE course_prices
  ADD CONSTRAINT course_prices_compare_at_gt_amount
  CHECK (compare_at_amount IS NULL OR compare_at_amount > amount);

ALTER TABLE course_prices
  DROP CONSTRAINT IF EXISTS course_prices_compare_at_max;
ALTER TABLE course_prices
  ADD CONSTRAINT course_prices_compare_at_max
  CHECK (compare_at_amount IS NULL OR compare_at_amount <= 1000000000);

-- Least-privilege RLS verification & hardening on course_prices:
--   - Public / authenticated users may SELECT prices only for published or
--     coming_soon courses, or courses they actively instruct.
--   - Admins / super_admins may read and write via explicit USING + WITH CHECK.
ALTER TABLE course_prices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS course_prices_public_catalogue ON course_prices;
CREATE POLICY course_prices_public_catalogue ON course_prices FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM courses c
      WHERE c.id = course_prices.course_id
        AND c.status IN ('published', 'coming_soon')
    )
    OR (
      is_instructor_or_admin()
      AND EXISTS (
        SELECT 1 FROM courses c
        WHERE c.id = course_prices.course_id
          AND c.instructor_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS course_prices_admin_all ON course_prices;
CREATE POLICY course_prices_admin_all ON course_prices
  FOR ALL
  TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());
