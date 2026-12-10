-- Per-currency course prices (one row per course + currency; independent
-- prices, never converted).
--
-- Admins set an optional Price (USD) and Price (NGN) per course; students
-- choose their currency at checkout. courses.price/currency remains the
-- single-price fallback (USD preferred) so existing checkout and catalogue
-- code keeps working until it reads course_prices.
--
-- Applied live 10 Dec 2026 during the "start afresh" course recreation
-- (table first, policies added with this migration).
CREATE TABLE IF NOT EXISTS course_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  currency text NOT NULL CHECK (currency IN ('USD', 'NGN')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (course_id, currency)
);
ALTER TABLE course_prices ENABLE ROW LEVEL SECURITY;

-- Anyone may read prices for courses on the public catalogue (published /
-- coming soon). Instructors may read prices for their own courses (to edit
-- them). Admins are covered by the admin policy below.
DROP POLICY IF EXISTS course_prices_public_catalogue ON course_prices;
CREATE POLICY course_prices_public_catalogue ON course_prices FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM courses c
      WHERE c.id = course_prices.course_id
        AND c.status IN ('published', 'coming_soon')
    )
    OR EXISTS (
      SELECT 1 FROM courses c
      WHERE c.id = course_prices.course_id
        AND c.instructor_id = auth.uid()
    )
  );

-- Admins may do everything with course prices.
DROP POLICY IF EXISTS course_prices_admin_all ON course_prices;
CREATE POLICY course_prices_admin_all ON course_prices FOR ALL USING (is_admin());
