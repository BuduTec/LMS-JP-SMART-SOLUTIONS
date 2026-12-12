import React from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Trash2,
  Copy,
  Video,
  FileText,
  HelpCircle,
  Presentation,
  BookOpen,
} from 'lucide-react';
import {
  deleteModule,
  moveModule,
  deleteLesson,
  moveLesson,
  duplicateCourse,
} from '@/actions/curriculum';
import { LessonForm } from '@/components/admin/LessonForm';
import { CreateModuleForm, UpdateModuleForm } from '@/components/admin/ModuleForms';
import { InlineActionButton } from '@/components/ui/ActionForm';
import { Course, Module } from '@/types';

interface CurriculumPageProps {
  params: Promise<{ id: string }>;
}

function lessonIcon(type: string) {
  switch (type) {
    case 'video':
      return <Video className="h-4 w-4 text-jpblue" />;
    case 'quiz':
      return <HelpCircle className="h-4 w-4 text-jpblue" />;
    case 'live_class':
      return <Presentation className="h-4 w-4 text-jpblue" />;
    case 'pdf':
      return <BookOpen className="h-4 w-4 text-jpmuted" />;
    default:
      return <FileText className="h-4 w-4 text-jpmuted" />;
  }
}

export default async function AdminCurriculumPage({ params }: CurriculumPageProps) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: dbCourse } = await supabase
    .from('courses')
    .select(`
      *,
      modules(
        id,
        title,
        description,
        sort_order,
        is_published,
        lessons(
          id,
          title,
          type,
          description,
          content,
          duration_minutes,
          is_preview,
          is_published,
          video_provider,
          video_status,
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

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href={`/admin/courses/${course.id}`} className="text-xs font-bold text-jpblue flex items-center gap-1 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Course Details</span>
        </Link>
        <InlineActionButton
          action={duplicateCourse.bind(null, course.id)}
          pendingText="Duplicating..."
          className="btn-outline text-xs py-2 px-3 font-semibold inline-flex items-center gap-1.5"
        >
          <Copy className="h-3.5 w-3.5" />
          <span>Duplicate as Template</span>
        </InlineActionButton>
      </div>

      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Curriculum: {course.title}</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          {modules.length} modules · {totalLessons} lessons · Status: {course.status}. New modules and lessons start
          unpublished — publish them when they are ready for students.
        </p>
      </div>

      {/* Add module */}
      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-base font-extrabold text-jpdark">Add Module</CardTitle>
        </CardHeader>
        <CardContent>
          <CreateModuleForm courseId={course.id} />
        </CardContent>
      </Card>

      {/* Modules */}
      <div className="space-y-4">
        {modules.length === 0 && (
          <div className="card-jp border border-slate-200 bg-white p-10 text-center">
            <p className="text-sm font-bold text-jpdark">No modules yet</p>
            <p className="text-xs text-jpmuted mt-1">Add the first module above, then add lessons to it.</p>
          </div>
        )}
        {modules.map((mod, modIdx) => {
          const lessons = (mod.lessons || []).sort((a, b) => a.sort_order - b.sort_order);
          return (
            <Card key={mod.id} className="border border-slate-200 bg-white">
              <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-sm text-jpdark">
                  Module {modIdx + 1}: {mod.title}
                </span>
                <span className="flex items-center gap-1.5">
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${mod.is_published ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                    {mod.is_published ? 'Published' : 'Draft'}
                  </span>
                  <InlineActionButton
                    action={moveModule.bind(null, mod.id, 'up')}
                    title="Move up"
                    className="p-1.5 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </InlineActionButton>
                  <InlineActionButton
                    action={moveModule.bind(null, mod.id, 'down')}
                    title="Move down"
                    className="p-1.5 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </InlineActionButton>
                  <InlineActionButton
                    action={deleteModule.bind(null, mod.id)}
                    title="Delete module and its lessons"
                    requireConfirm
                    confirmText="Delete module"
                    className="p-1.5 rounded-md bg-rose-50 border border-rose-100 text-rose-700 hover:bg-rose-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </InlineActionButton>
                </span>
              </div>
              <CardContent className="p-4 space-y-4">
                <UpdateModuleForm
                  moduleId={mod.id}
                  defaultTitle={mod.title}
                  defaultDescription={mod.description || ''}
                  defaultPublished={mod.is_published}
                />

                {/* Lessons */}
                <div className="space-y-3">
                  {lessons.map((lesson: any) => {
                    return (
                      <div key={lesson.id} className="border border-slate-200 rounded-xl p-3 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-2 text-xs font-bold text-jpdark">
                            {lessonIcon(lesson.type)}
                            <span>{lesson.title}</span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${lesson.is_published ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                              {lesson.is_published ? 'Published' : 'Draft'}
                            </span>
                            {lesson.is_preview && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-sky-50 text-sky-700">Free preview</span>
                            )}
                            {lesson.type === 'video' && (
                              <span className="text-jpmuted font-mono text-[10px] font-normal">
                                {lesson.video_youtube_id ? `YouTube: ${lesson.video_youtube_id} (${lesson.video_status})` : 'No video attached'}
                              </span>
                            )}
                          </span>
                          <span className="flex items-center gap-1.5">
                            <InlineActionButton
                              action={moveLesson.bind(null, lesson.id, 'up')}
                              title="Move up"
                              className="p-1.5 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </InlineActionButton>
                            <InlineActionButton
                              action={moveLesson.bind(null, lesson.id, 'down')}
                              title="Move down"
                              className="p-1.5 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </InlineActionButton>
                            <InlineActionButton
                              action={deleteLesson.bind(null, lesson.id)}
                              title="Delete lesson"
                              requireConfirm
                              confirmText="Delete lesson"
                              className="p-1.5 rounded-md bg-rose-50 border border-rose-100 text-rose-700 hover:bg-rose-100"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </InlineActionButton>
                          </span>
                        </div>
                        <LessonForm lesson={lesson} moduleId={mod.id} />
                      </div>
                    );
                  })}
                </div>

                {/* Add lesson */}
                <div className="space-y-3 border-t border-slate-100 pt-4">
                  <p className="text-xs font-bold text-jpdark">Add Lesson</p>
                  <LessonForm moduleId={mod.id} />
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
