-- Course slideshow images (14 Dec 2026).
--
-- courses.image_url stays the cover / first slide. Additional slides live
-- here in admin-controlled order; the public card (homepage + catalogue)
-- and course detail page auto-advance through cover + slides every
-- 10 seconds. Admins add / remove / reorder slides from Edit Course.
-- Image files themselves are stored unmodified in the public
-- "course-images" bucket (no server-side resize or recompression).
CREATE TABLE IF NOT EXISTS course_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  image_url text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS course_images_course_order_idx
  ON course_images (course_id, sort_order);
ALTER TABLE course_images ENABLE ROW LEVEL SECURITY;

-- Anyone may read slides for courses on the public catalogue
-- (published / coming soon). Instructors may read slides for their
-- own courses. Admins are covered by the admin policy below.
DROP POLICY IF EXISTS course_images_public_catalogue ON course_images;
CREATE POLICY course_images_public_catalogue ON course_images FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM courses c
      WHERE c.id = course_images.course_id
        AND c.status IN ('published', 'coming_soon')
    )
    OR EXISTS (
      SELECT 1 FROM courses c
      WHERE c.id = course_images.course_id
        AND c.instructor_id = auth.uid()
    )
  );

-- Admins may do everything with course slides. (Server actions also
-- check the caller's role before writing; RLS is the backstop.)
DROP POLICY IF EXISTS course_images_admin_all ON course_images;
CREATE POLICY course_images_admin_all ON course_images FOR ALL
  USING (is_admin()) WITH CHECK (is_admin());
