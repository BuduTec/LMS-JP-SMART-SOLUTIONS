import React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { AnnouncementForm } from '@/components/admin/AnnouncementForm';
import { unpublishAnnouncement } from '@/actions/announcements';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Megaphone, Globe, BookOpen, Pencil, EyeOff } from 'lucide-react';

interface AdminAnnouncementsPageProps {
  searchParams: Promise<{ edit?: string }>;
}

export default async function AdminAnnouncementsPage({ searchParams }: AdminAnnouncementsPageProps) {
  const { edit } = await searchParams;
  const supabase = await createClient();

  const { data: coursesData } = await supabase
    .from('courses')
    .select('id, title')
    .order('title');
  const courses = (coursesData || []).map((c: any) => ({ id: c.id, title: c.title }));

  // Admins read every announcement (announcements_read allows admin).
  const { data: announcementsData } = await supabase
    .from('announcements')
    .select(`
      id, title, body, course_id, is_global, published_at, created_at,
      course:courses(title),
      author:profiles(full_name, email)
    `)
    .order('created_at', { ascending: false })
    .limit(100);
  const announcements = announcementsData || [];

  const editing = edit
    ? announcements.find((a: any) => a.id === edit) ?? null
    : null;

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Announcements</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Publish platform-wide notices (all students) or course announcements (enrolled students only).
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
              }
            : null
        }
      />
      {editing && (
        <p className="text-xs">
          <Link href="/admin/announcements" className="font-bold text-jpblue hover:underline">
            Cancel editing
          </Link>
        </p>
      )}

      {announcements.length === 0 ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-slate-200">
          <Megaphone className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">No announcements yet</h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto">
            Publish your first announcement above — global or for one course.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {announcements.map((a: any) => (
            <Card key={a.id} className="border border-slate-200 bg-white">
              <CardContent className="p-5 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <h2 className="font-bold text-sm text-jpdark leading-snug">{a.title}</h2>
                  <span className="flex items-center gap-1.5 shrink-0">
                    {a.published_at ? (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                        Published
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold">
                        Unpublished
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
                <p className="text-xs text-jpdark leading-relaxed whitespace-pre-wrap line-clamp-3">{a.body}</p>
                <p className="text-[11px] text-slate-400">
                  By {a.author?.full_name || a.author?.email || 'Admin'} ·{' '}
                  {a.published_at
                    ? `Published ${new Date(a.published_at).toLocaleString()}`
                    : `Created ${new Date(a.created_at).toLocaleString()}`}
                </p>
                <div className="pt-2 flex items-center gap-2">
                  <Link
                    href={`/admin/announcements?edit=${a.id}`}
                    className="text-[11px] font-bold text-jpblue hover:underline flex items-center gap-1"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>Edit</span>
                  </Link>
                  {a.published_at && (
                    <form action={unpublishAnnouncement.bind(null, a.id)}>
                      <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1">
                        <EyeOff className="h-3.5 w-3.5" />
                        <span>Unpublish</span>
                      </Button>
                    </form>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
