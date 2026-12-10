import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { MessageSquare, Megaphone, ArrowRight } from 'lucide-react';
import { notExpiredFilter } from '@/lib/enrolments';

/**
 * Communities index: the student's enrolled courses, each linking to
 * its own private community. A course with discussion off still links
 * through — its community page explains that announcements are the
 * channel instead. No community content is shown here, only course
 * names the student is already enrolled in.
 */
export default async function StudentCommunitiesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: settings } = await supabase
    .from('platform_settings')
    .select('communities_enabled')
    .eq('id', 1)
    .maybeSingle();

  if (!settings?.communities_enabled) {
    return (
      <div className="max-w-2xl mx-auto py-16 text-center space-y-3">
        <MessageSquare className="h-10 w-10 text-jpmuted mx-auto" />
        <h1 className="text-xl font-extrabold text-jpdark">Communities are currently disabled</h1>
        <p className="text-xs text-jpmuted">Course communities have been turned off by the administrator.</p>
        <Link href="/student/dashboard" className="btn-primary text-xs py-2.5 px-6 font-bold inline-flex">
          Back to Dashboard
        </Link>
      </div>
    );
  }

  // Enrolled course ids first (own enrolment rows, user-scoped), then
  // course titles via the admin client: courses RLS only lets students
  // SELECT published courses, and the live JP courses are drafts, so a
  // join through the user client would return null for them. Only
  // courses this student is enrolled in are ever fetched.
  const { data: enrolmentsData } = await supabase
    .from('enrolments')
    .select('course_id')
    .eq('student_id', user.id)
    .eq('is_active', true)
    .or(notExpiredFilter())
    .order('enrolled_at', { ascending: false });
  const courseIds = [...new Set((enrolmentsData || []).map((e: any) => e.course_id))];

  let enrolments: { course_id: string; course: { id: string; title: string; talk_enabled: boolean } | null }[] = [];
  if (courseIds.length > 0) {
    const adminSupabase = await createAdminClient();
    const { data: coursesData } = await adminSupabase
      .from('courses')
      .select('id, title, talk_enabled')
      .in('id', courseIds);
    const courseById = new Map((coursesData || []).map((c: any) => [c.id, c]));
    enrolments = courseIds.map((id) => ({ course_id: id, course: courseById.get(id) ?? null }));
  }

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">My Communities</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-1">
          Each enrolled course has its own private community — visible only to its students, instructor
          and moderators.
        </p>
      </div>

      {enrolments.length === 0 ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-[#D5E1ED]">
          <MessageSquare className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">No enrolled courses yet</h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto">
            Enrol in a course and its community will appear here.
          </p>
          <Link href="/courses" className="btn-primary text-xs py-2.5 px-6 font-bold inline-flex items-center gap-1.5">
            <span>Browse Courses</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          {enrolments.map((e: any) => {
            const course = e.course;
            if (!course) return null;
            return (
              <Link
                key={e.course_id}
                href={`/student/community/${course.id}`}
                className="block"
              >
                <div className="card-jp p-5 border border-[#D5E1ED] bg-white hover:border-jpblue/60 hover:shadow-sm transition-all flex items-center justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    {course.talk_enabled ? (
                      <MessageSquare className="h-5 w-5 text-jpblue shrink-0 mt-0.5" />
                    ) : (
                      <Megaphone className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <h2 className="font-bold text-sm text-jpdark truncate">{course.title}</h2>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {course.talk_enabled
                          ? 'Discussion open — ask questions and reply'
                          : 'Discussion off — announcements only'}
                      </p>
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 text-jpmuted shrink-0" />
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
