-- Discount codes for admin-run discount sales.
-- Admins create percentage or fixed-amount codes (all courses or one course),
-- with optional usage limits and a validity window. Checkout validates a code
-- server-side only; students never read this table directly (see RLS below).

CREATE TABLE IF NOT EXISTS discount_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text UNIQUE NOT NULL,
  discount_type text NOT NULL CHECK (discount_type IN ('percentage', 'fixed')),
  value numeric NOT NULL CHECK (value > 0),
  applies_to text NOT NULL DEFAULT 'all' CHECK (applies_to IN ('all', 'course')),
  course_id uuid REFERENCES courses(id) ON DELETE SET NULL,
  max_uses integer NULL,
  used_count integer NOT NULL DEFAULT 0,
  valid_from timestamptz NULL,
  valid_until timestamptz NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- Record which discount (if any) was applied to a payment.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'payments' AND column_name = 'discount_code'
  ) THEN
    ALTER TABLE payments ADD COLUMN discount_code text NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'payments' AND column_name = 'discount_amount'
  ) THEN
    ALTER TABLE payments ADD COLUMN discount_amount numeric NULL;
  END IF;
END $$;

ALTER TABLE discount_codes ENABLE ROW LEVEL SECURITY;

-- Admins (admin / super_admin) have full access to manage discount codes.
DROP POLICY IF EXISTS "discount_codes_admin_all" ON discount_codes;
CREATE POLICY "discount_codes_admin_all" ON discount_codes
  FOR ALL USING (is_admin());

-- No public or student SELECT policy on purpose: code validation is done
-- server-side only (src/actions/discount.ts) through the service-role client,
-- so a code can never be enumerated or read directly by a student.
