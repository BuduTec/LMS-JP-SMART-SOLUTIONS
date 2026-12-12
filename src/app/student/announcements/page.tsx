import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { getAnnouncementEligibility, getUnreadAnnouncementCount } from '@/lib/announcements';
import { markAnnouncementRead } from '@/actions/announcements';
import { formatBody } from '@/lib/format';
import { Megaphone, Globe, BookOpen, Pin, CheckCircle2, Eye } from 'lucide-react';
import { InlineActionButton } from '@/components/ui/ActionForm';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 20;

interface StudentAnnouncementsPageProps {
  searchParams: Promise<{ showArchived?: string; page?: string }>;
}

export default async function StudentAnnouncementsPage({ searchParams }: StudentAnnouncementsPageProps) {
  const { showArchived, page } = await searchParams;
  const showArchivedFlag = showArchived === '1';
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const eligibility = await getAnnouncementEligibility();
  const unreadCount = await getUnreadAnnouncementCount();

  const now = new Date().toISOString();
  const adminSupabase = await createAdminClient();
  let query = adminSupabase
    .from('announcements')
    .select(
      `
      id, title, body, course_id, is_global, is_pinned, is_archived, published_at, created_at, updated_at
    `,
      { count: 'exact' }
    )
    .not('published_at', 'is', null)
    .lte('published_at', now);
  if (!showArchivedFlag) query = query.eq('is_archived', false);
  if (!eligibility?.isStaff) {
    const courseIds = eligibility?.enrolledCourseIds ?? [];
    query = courseIds.length ? query.or(`is_global.eq.true,course_id.in.(${courseIds.join(',')})`) : query.eq('is_global', true);
  }
  const { data: announcementsData, count, error: announcementsError } = await query
    .order('is_pinned', { ascending: false })
    .order('published_at', { ascending: false })
    .order('id', { ascending: true })
    .range(from, from + PAGE_SIZE - 1);

  if (announcementsError) console.error('Student announcements query failed', announcementsError);
  const announcements = announcementsData || [];
  const totalCount = count ?? announcements.length;

  const readIds = new Set<string>();
  if (announcements.length > 0) {
    const { data: reads } = await supabase
      .from('announcement_reads')
      .select('announcement_id')
      .eq('user_id', user.id)
      .in(
        'announcement_id',
        announcements.map((a: any) => a.id)
      );
    for (const r of reads || []) readIds.add(r.announcement_id);
  }

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Announcements</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-1">
          Platform-wide notices and announcements from your enrolled courses. Students can read only —
          announcements are published by administrators and authorised course managers.
          {unreadCount > 0 && (
            <span className="font-bold text-jpblue"> You have {unreadCount} unread {unreadCount === 1 ? 'announcement' : 'announcements'}.</span>
          )}
        </p>
        <p className="text-[11px] text-jpmuted mt-2">
          {showArchivedFlag ? (
            <Link href="/student/announcements" className="font-bold text-jpblue hover:underline">
              Hide archived announcements
            </Link>
          ) : (
            <Link href="/student/announcements?showArchived=1" className="font-bold text-jpblue hover:underline">
              Show archived announcements
            </Link>
          )}
        </p>
      </div>

      {!eligibility?.eligible ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-[#D5E1ED]">
          <Megaphone className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">Announcements are for enrolled students</h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto">
            Academy announcements are available once you hold at least one active course enrolment.
          </p>
          <Link href="/courses" className="btn-primary text-xs py-2 px-5 font-bold inline-flex">
            Browse Courses
          </Link>
        </div>
      ) : announcements.length === 0 ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-[#D5E1ED]">
          <Megaphone className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">
            {pageNum > 1 ? 'No announcements on this page' : 'No announcements yet'}
          </h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto">
            {pageNum > 1
              ? 'Return to an earlier page.'
              : 'New course releases, training updates and important notices will appear here.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {announcements.map((a: any) => {
            const isRead = readIds.has(a.id);
            return (
              <div
                key={a.id}
                className={`card-jp p-5 border space-y-2 ${isRead ? 'border-[#D5E1ED] bg-white' : 'border-blue-200 bg-blue-50/40'}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <h2 className="font-bold text-sm text-jpdark leading-snug">{a.title}</h2>
                  <span className="flex items-center gap-1.5 shrink-0">
                    {a.is_pinned && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 text-[10px] font-bold">
                        <Pin className="h-3 w-3" /> Pinned
                      </span>
                    )}
                    {a.is_archived && (
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold">
                        Archived
                      </span>
                    )}
                    {isRead ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold">
                        <CheckCircle2 className="h-3 w-3" /> Read
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-blue-600 text-white text-[10px] font-bold">
                        Unread
                      </span>
                    )}
                    {a.is_global ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-jpblue text-[10px] font-bold shrink-0">
                        <Globe className="h-3 w-3" /> Global
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold shrink-0">
                        <BookOpen className="h-3 w-3" /> Course
                      </span>
                    )}
                  </span>
                </div>
                <div
                  className="text-sm text-jpdark leading-relaxed formatted-body"
                  dangerouslySetInnerHTML={{ __html: formatBody(a.body) }}
                />
                <div className="flex items-center justify-between gap-3 pt-1">
                  <p className="text-[11px] text-slate-400">
                    {new Date(a.published_at).toLocaleString()}
                  </p>
                  {!isRead && (
                    <InlineActionButton
                      action={markAnnouncementRead.bind(null, a.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>Mark as read</span>
                    </InlineActionButton>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {eligibility?.eligible && (
        <Pagination
          currentPage={pageNum}
          totalItems={totalCount}
          pageSize={PAGE_SIZE}
          basePath="/student/announcements"
          extraParams={{ showArchived: showArchivedFlag ? '1' : undefined }}
        />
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
