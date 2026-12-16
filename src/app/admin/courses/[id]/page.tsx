import React from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Course, Module } from '@/types';
import { EditCourseForm } from '@/components/admin/EditCourseForm';
import { CourseSlidesManager } from '@/components/admin/CourseSlidesManager';
import { Card, CardContent } from '@/components/ui/card';
import { ArrowLeft, BookOpen } from 'lucide-react';

interface EditCoursePageProps {
  params: Promise<{
    id: string;
  }>;
}

export default async function AdminEditCoursePage({ params }: EditCoursePageProps) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: dbCourse } = await supabase
    .from('courses')
    .select(`
      *,
      course_prices(currency, amount, compare_at_amount),
        course_images(id, image_url, sort_order, created_at),
      modules(
        id,
        title,
        sort_order,
        lessons(
          id,
          title,
          type,
          video_youtube_id,
          sort_order
        )
      )
    `)
    .eq('id', id)
    .maybeSingle();

  if (!dbCourse) notFound();
  const course = dbCourse as unknown as Course;
  const modules = ((course.modules || []) as Module[]).sort((a, b) => a.sort_order - b.sort_order);
  const totalLessons = modules.reduce((n, m) => n + (m.lessons?.length || 0), 0);

  const [{ data: dbCategories }, { data: dbInstructors }] = await Promise.all([
    supabase.from('categories').select('*').order('sort_order'),
    supabase
      .from('profiles')
      .select('id, full_name, email, role')
      .in('role', ['instructor', 'admin', 'super_admin'])
      .eq('is_active', true)
      .order('full_name', { ascending: true }),
  ]);
  const categories = dbCategories || [];
  const instructors = dbInstructors || [];

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="flex items-center justify-between">
        <Link href="/admin/courses" className="text-xs font-bold text-jpblue flex items-center gap-1 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Courses</span>
        </Link>
        <Link
          href={`/courses/${course.slug}`}
          target="_blank"
          className="btn-outline text-xs py-1.5 px-3 font-semibold"
        >
          View Public Page
        </Link>
      </div>

      <EditCourseForm course={course} categories={categories} instructors={instructors} />
      <CourseSlidesManager
        courseId={course.id}
        coverUrl={course.image_url}
        slides={course.course_images ?? []}
      />

      {/* Curriculum Manager */}
      <Card className="border border-slate-200 bg-white">
        <CardContent className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <BookOpen className="h-5 w-5 text-jpblue mt-0.5" />
            <div>
              <h2 className="text-base font-bold text-jpdark">Course Curriculum</h2>
              <p className="text-xs text-jpmuted mt-0.5">
                {modules.length} modules · {totalLessons} lessons. Add, rename, reorder, publish and delete
                modules and lessons, or duplicate this course as a template.
              </p>
            </div>
          </div>
          <Link
            href={`/admin/courses/${course.id}/curriculum`}
            className="btn-primary text-xs py-2.5 px-5 font-bold whitespace-nowrap"
          >
            Manage Curriculum
          </Link>
        </CardContent>
      </Card>

      {/* Community Manager */}
      <Card className="border border-slate-200 bg-white">
        <CardContent className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <BookOpen className="h-5 w-5 text-jpblue mt-0.5" />
            <div>
              <h2 className="text-base font-bold text-jpdark">Course Community</h2>
              <p className="text-xs text-jpmuted mt-0.5">
                Every course has a community automatically. Moderate discussions, review reports and
                manage managers — discussion is currently {(course as any).talk_enabled ? 'on' : 'off'}.
              </p>
            </div>
          </div>
          <Link
            href={`/admin/communities/${course.id}`}
            className="btn-primary text-xs py-2.5 px-5 font-bold whitespace-nowrap"
          >
            Manage Community
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
