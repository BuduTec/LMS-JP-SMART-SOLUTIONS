import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Megaphone, Globe, BookOpen } from 'lucide-react';

export default async function StudentAnnouncementsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  // Published announcements only, newest first: global ones plus
  // announcements for courses the student is enrolled in. RLS
  // (announcements_read) enforces the same scope at the database.
  const { data: announcementsData } = await supabase
    .from('announcements')
    .select(`
      id, title, body, course_id, is_global, published_at, created_at,
      course:courses(title)
    `)
    .not('published_at', 'is', null)
    .order('published_at', { ascending: false })
    .limit(100);
  const announcements = announcementsData || [];

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Announcements</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-1">
          Platform-wide notices and announcements from your enrolled courses. Students can read only —
          announcements are published by administrators and instructors.
        </p>
      </div>

      {announcements.length === 0 ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-[#D5E1ED]">
          <Megaphone className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">No announcements yet</h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto">
            New course releases, training updates and important notices will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {announcements.map((a: any) => (
            <div key={a.id} className="card-jp p-5 border border-[#D5E1ED] bg-white space-y-2">
              <div className="flex items-start justify-between gap-3">
                <h2 className="font-bold text-sm text-jpdark leading-snug">{a.title}</h2>
                {a.is_global ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-jpblue text-[10px] font-bold shrink-0">
                    <Globe className="h-3 w-3" /> Global
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold shrink-0">
                    <BookOpen className="h-3 w-3" /> {a.course?.title || 'Course'}
                  </span>
                )}
              </div>
              <p className="text-sm text-jpdark leading-relaxed whitespace-pre-wrap">{a.body}</p>
              <p className="text-[11px] text-slate-400">
                {new Date(a.published_at).toLocaleString()}
              </p>
            </div>
          ))}
        </div>
      )}

      <p className="text-[11px] text-jpmuted text-center">
        Looking for a course discussion? Open a course from{' '}
        <Link href="/student/courses" className="font-bold text-jpblue hover:underline">
          My Courses
        </Link>{' '}
        and visit its community.
      </p>
    </div>
  );
}
