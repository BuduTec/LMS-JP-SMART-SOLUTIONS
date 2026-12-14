import { createClient } from '@/lib/supabase/server';

/**
 * Instructor Hub course scope. Admins/super_admins (e.g. Jesse Ekwe, the
 * Academy owner) manage every course; a plain instructor only their own
 * (courses.instructor_id = their id). The migration also assigns all
 * courses to Jesse, but this keeps the hub working for any admin even
 * before/without that data fix.
 */
export async function canManageAllCourses(userId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', userId)
    .maybeSingle();
  return (
    profile?.is_active !== false &&
    (profile?.role === 'admin' || profile?.role === 'super_admin')
  );
}
