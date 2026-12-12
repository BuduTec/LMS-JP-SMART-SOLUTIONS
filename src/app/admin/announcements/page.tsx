import React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { AnnouncementForm } from '@/components/admin/AnnouncementForm';
import { AnnouncementActions } from '@/components/admin/AnnouncementActions';
import { getAnnouncementReadCounts } from '@/lib/announcements';
import { formatBody } from '@/lib/format';
import { Card, CardContent } from '@/components/ui/card';
import { Megaphone, Globe, BookOpen, Pencil, Pin } from 'lucide-react';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 20;

interface AdminAnnouncementsPageProps {
  searchParams: Promise<{ edit?: string; page?: string }>;
}

function announcementStatus(a: { published_at: string | null; is_archived: boolean }): {
  label: string;
  tone: string;
} {
  if (a.is_archived) return { label: 'Archived', tone: 'bg-slate-100 text-slate-600' };
  if (!a.published_at) return { label: 'Draft', tone: 'bg-slate-100 text-slate-600' };
  if (new Date(a.published_at).getTime() > Date.now()) {
    return { label: 'Scheduled', tone: 'bg-amber-50 text-amber-700' };
  }
  return { label: 'Published', tone: 'bg-emerald-50 text-emerald-700' };
}

export default async function AdminAnnouncementsPage({ searchParams }: AdminAnnouncementsPageProps) {
  const { edit, page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();

  const [{ data: coursesData }, { data: announcementsData, count }] = await Promise.all([
    supabase.from('courses').select('id, title').order('title'),
    supabase
      .from('announcements')
      .select(
        `
        id, title, body, course_id, is_global, is_pinned, is_archived, published_at, created_at,
        course:courses(title),
        author:profiles(full_name, email)
      `,
        { count: 'exact' }
      )
      .order('created_at', { ascending: false })
      .range(from, from + PAGE_SIZE - 1),
  ]);

  const courses = (coursesData || []).map((c: any) => ({ id: c.id, title: c.title }));
  const announcements = announcementsData || [];
  const totalCount = count ?? announcements.length;

  const readCounts = await getAnnouncementReadCounts(announcements.map((a: any) => a.id));

  let editing = edit ? announcements.find((a: any) => a.id === edit) ?? null : null;
  if (edit && !editing) {
    const { data: editRow } = await supabase
      .from('announcements')
      .select('id, title, body, is_global, course_id, is_pinned, published_at')
      .eq('id', edit)
      .maybeSingle();
    editing = editRow as any;
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Announcements</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Publish platform-wide notices (eligible students only) or course announcements (enrolled
          students only). Global announcements are admin-only; course announcements may also be
          published by an authorised manager of that course. Instructors cannot publish.
          Publishing notifies students in-app immediately.
        </p>
      </div>

      <AnnouncementForm
        courses={courses}
        editing={
          editing
            ? {
                id: editing.id,
                title: editing.title,
                body: editing.body,
                is_global: editing.is_global,
                course_id: editing.course_id,
                is_pinned: editing.is_pinned,
                published_at: editing.published_at,
              }
            : null
        }
      />
      {editing && (
        <p className="text-xs">
          <Link
            href={pageNum > 1 ? `/admin/announcements?page=${pageNum}` : '/admin/announcements'}
            className="font-bold text-jpblue hover:underline"
          >
            Cancel editing
          </Link>
        </p>
      )}

      {announcements.length === 0 ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-slate-200">
          <Megaphone className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">
            {pageNum > 1 ? 'No announcements on this page' : 'No announcements yet'}
          </h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto">
            {pageNum > 1
              ? 'Return to an earlier page.'
              : 'Publish your first announcement above — global or for one course.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {announcements.map((a: any) => {
            const status = announcementStatus(a);
            return (
              <Card key={a.id} className="border border-slate-200 bg-white">
                <CardContent className="p-5 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="font-bold text-sm text-jpdark leading-snug">{a.title}</h2>
                    <span className="flex items-center gap-1.5 shrink-0">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${status.tone}`}>
                        {status.label}
                      </span>
                      {a.is_pinned && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 text-[10px] font-bold">
                          <Pin className="h-3 w-3" /> Pinned
                        </span>
                      )}
                      {a.is_global ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-jpblue text-[10px] font-bold">
                          <Globe className="h-3 w-3" /> Global
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                          <BookOpen className="h-3 w-3" /> {a.course?.title || 'Course'}
                        </span>
                      )}
                    </span>
                  </div>
                  <div
                    className="text-xs text-jpdark leading-relaxed line-clamp-3"
                    dangerouslySetInnerHTML={{ __html: formatBody(a.body) }}
                  />
                  <p className="text-[11px] text-slate-400">
                    By {a.author?.full_name || a.author?.email || 'Admin'} ·{' '}
                    {a.published_at
                      ? `Published ${new Date(a.published_at).toLocaleString()}`
                      : `Created ${new Date(a.created_at).toLocaleString()}`}
                    {' · '}
                    {readCounts[a.id] ?? 0} {(readCounts[a.id] ?? 0) === 1 ? 'read' : 'reads'}
                  </p>
                  <div className="pt-2 flex flex-wrap items-center gap-2">
                    <Link
                      href={
                        pageNum > 1
                          ? `/admin/announcements?edit=${a.id}&page=${pageNum}`
                          : `/admin/announcements?edit=${a.id}`
                      }
                      className="text-[11px] font-bold text-jpblue hover:underline flex items-center gap-1"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Edit</span>
                    </Link>
                    <AnnouncementActions
                      id={a.id}
                      isPinned={a.is_pinned}
                      isArchived={a.is_archived}
                      published={Boolean(a.published_at && new Date(a.published_at).getTime() <= Date.now())}
                    />
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/admin/announcements"
        extraParams={{ edit }}
      />
    </div>
  );
}
