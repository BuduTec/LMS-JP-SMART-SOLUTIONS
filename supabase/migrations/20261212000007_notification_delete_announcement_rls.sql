DROP POLICY IF EXISTS notifications_own_delete ON public.notifications;
CREATE POLICY notifications_own_delete ON public.notifications FOR DELETE TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS announcements_eligible_read ON public.announcements;
CREATE POLICY announcements_eligible_read ON public.announcements FOR SELECT TO authenticated USING (
  published_at IS NOT NULL AND published_at <= now() AND (scheduled_at IS NULL OR scheduled_at <= now())
  AND ((is_global = true AND (is_instructor_or_admin() OR has_active_enrolment())) OR (course_id IS NOT NULL AND is_enrolled(course_id)) OR is_admin())
);
