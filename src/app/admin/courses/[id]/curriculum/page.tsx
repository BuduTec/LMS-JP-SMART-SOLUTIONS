import React from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Plus,
  Save,
  Trash2,
  Copy,
  Video,
  FileText,
  HelpCircle,
  Presentation,
  BookOpen,
} from 'lucide-react';
import {
  createModule,
  updateModule,
  deleteModule,
  moveModule,
  createLesson,
  updateLesson,
  deleteLesson,
  moveLesson,
  duplicateCourse,
} from '@/actions/curriculum';
import { Course, Module } from '@/types';

interface CurriculumPageProps {
  params: Promise<{ id: string }>;
}

const LESSON_TYPE_OPTIONS = [
  { value: 'video', label: 'Video' },
  { value: 'text', label: 'Reading / Text' },
  { value: 'pdf', label: 'PDF' },
  { value: 'resource', label: 'Resource' },
  { value: 'live_class', label: 'Live Class' },
  { value: 'quiz', label: 'Quiz' },
];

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
          duration_minutes,
          is_preview,
          is_published,
          video_provider,
          video_status,
          video_cf_uid,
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

  const duplicateAction = async () => { await duplicateCourse(course.id); };
  const addModuleAction = async (formData: FormData) => { await createModule(course.id, formData); };

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href={`/admin/courses/${course.id}`} className="text-xs font-bold text-jpblue flex items-center gap-1 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Course Details</span>
        </Link>
        <form action={duplicateAction}>
          <button type="submit" className="btn-outline text-xs py-2 px-3 font-semibold inline-flex items-center gap-1.5">
            <Copy className="h-3.5 w-3.5" />
            <span>Duplicate as Template</span>
          </button>
        </form>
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
          <form action={addModuleAction} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="module-title">Module Title</Label>
              <Input id="module-title" name="title" required placeholder="e.g. Power Flow Analysis" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="module-description">Description</Label>
              <Textarea id="module-description" name="description" rows={2} placeholder="What this module covers" />
            </div>
            <Button type="submit" className="btn-primary text-xs py-2 px-5 font-bold flex items-center gap-1.5">
              <Plus className="h-4 w-4" />
              <span>Add Module</span>
            </Button>
          </form>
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
          const updateModuleAction = async (formData: FormData) => { await updateModule(mod.id, formData); };
          const deleteModuleAction = async () => { await deleteModule(mod.id); };
          const moveModuleUp = async () => { await moveModule(mod.id, 'up'); };
          const moveModuleDown = async () => { await moveModule(mod.id, 'down'); };
          const addLessonAction = async (formData: FormData) => { await createLesson(mod.id, formData); };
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
                  <form action={moveModuleUp} className="inline-block">
                    <button type="submit" title="Move up" className="p-1.5 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100">
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                  </form>
                  <form action={moveModuleDown} className="inline-block">
                    <button type="submit" title="Move down" className="p-1.5 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100">
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                  </form>
                  <form action={deleteModuleAction} className="inline-block">
                    <button type="submit" title="Delete module and its lessons" className="p-1.5 rounded-md bg-rose-50 border border-rose-100 text-rose-700 hover:bg-rose-100">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </form>
                </span>
              </div>
              <CardContent className="p-4 space-y-4">
                {/* Edit module */}
                <form action={updateModuleAction} className="space-y-3 border-b border-slate-100 pb-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor={`mod-title-${mod.id}`}>Title</Label>
                      <Input id={`mod-title-${mod.id}`} name="title" defaultValue={mod.title} required />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`mod-desc-${mod.id}`}>Description</Label>
                      <Input id={`mod-desc-${mod.id}`} name="description" defaultValue={mod.description || ''} />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-medium text-jpdark">
                    <input type="checkbox" name="isPublished" defaultChecked={mod.is_published} className="h-4 w-4" />
                    Published (visible to students when the course is published)
                  </label>
                  <Button type="submit" className="btn-outline text-[11px] py-1.5 px-4 font-bold inline-flex items-center gap-1">
                    <Save className="h-3.5 w-3.5" />
                    <span>Save Module</span>
                  </Button>
                </form>

                {/* Lessons */}
                <div className="space-y-3">
                  {lessons.map((lesson: any) => {
                    const updateLessonAction = async (formData: FormData) => { await updateLesson(lesson.id, formData); };
                    const deleteLessonAction = async () => { await deleteLesson(lesson.id); };
                    const moveLessonUp = async () => { await moveLesson(lesson.id, 'up'); };
                    const moveLessonDown = async () => { await moveLesson(lesson.id, 'down'); };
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
                                {lesson.video_cf_uid ? `Video: ${lesson.video_cf_uid.substring(0, 8)}... (${lesson.video_status})` : 'No video attached'}
                              </span>
                            )}
                          </span>
                          <span className="flex items-center gap-1.5">
                            <form action={moveLessonUp} className="inline-block">
                              <button type="submit" title="Move up" className="p-1.5 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100">
                                <ArrowUp className="h-3.5 w-3.5" />
                              </button>
                            </form>
                            <form action={moveLessonDown} className="inline-block">
                              <button type="submit" title="Move down" className="p-1.5 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100">
                                <ArrowDown className="h-3.5 w-3.5" />
                              </button>
                            </form>
                            <form action={deleteLessonAction} className="inline-block">
                              <button type="submit" title="Delete lesson" className="p-1.5 rounded-md bg-rose-50 border border-rose-100 text-rose-700 hover:bg-rose-100">
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </form>
                          </span>
                        </div>
                        <form action={updateLessonAction} className="space-y-3">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div className="space-y-1.5">
                              <Label htmlFor={`les-title-${lesson.id}`}>Title</Label>
                              <Input id={`les-title-${lesson.id}`} name="title" defaultValue={lesson.title} required />
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor={`les-type-${lesson.id}`}>Type</Label>
                              <select id={`les-type-${lesson.id}`} name="type" defaultValue={lesson.type} className="w-full h-10 px-3 rounded-xl border border-slate-200 text-sm bg-white">
                                {LESSON_TYPE_OPTIONS.map((o) => (
                                  <option key={o.value} value={o.value}>{o.label}</option>
                                ))}
                              </select>
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor={`les-duration-${lesson.id}`}>Duration (minutes)</Label>
                              <Input id={`les-duration-${lesson.id}`} name="durationMinutes" type="number" defaultValue={lesson.duration_minutes || ''} />
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`les-desc-${lesson.id}`}>Description</Label>
                            <Textarea id={`les-desc-${lesson.id}`} name="description" rows={2} defaultValue={lesson.description || ''} />
                          </div>
                          <div className="flex flex-wrap items-center gap-4">
                            <label className="flex items-center gap-2 text-xs font-medium text-jpdark">
                              <input type="checkbox" name="isPreview" defaultChecked={lesson.is_preview} className="h-4 w-4" />
                              Free preview
                            </label>
                            <label className="flex items-center gap-2 text-xs font-medium text-jpdark">
                              <input type="checkbox" name="isPublished" defaultChecked={lesson.is_published} className="h-4 w-4" />
                              Published
                            </label>
                            <Button type="submit" className="btn-outline text-[11px] py-1.5 px-4 font-bold inline-flex items-center gap-1">
                              <Save className="h-3.5 w-3.5" />
                              <span>Save Lesson</span>
                            </Button>
                          </div>
                        </form>
                      </div>
                    );
                  })}
                </div>

                {/* Add lesson */}
                <form action={addLessonAction} className="space-y-3 border-t border-slate-100 pt-4">
                  <p className="text-xs font-bold text-jpdark">Add Lesson</p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor={`new-les-title-${mod.id}`}>Title</Label>
                      <Input id={`new-les-title-${mod.id}`} name="title" required placeholder="e.g. Introduction to Load Flow" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`new-les-type-${mod.id}`}>Type</Label>
                      <select id={`new-les-type-${mod.id}`} name="type" defaultValue="video" className="w-full h-10 px-3 rounded-xl border border-slate-200 text-sm bg-white">
                        {LESSON_TYPE_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`new-les-duration-${mod.id}`}>Duration (minutes)</Label>
                      <Input id={`new-les-duration-${mod.id}`} name="durationMinutes" type="number" placeholder="e.g. 45" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`new-les-desc-${mod.id}`}>Description</Label>
                    <Textarea id={`new-les-desc-${mod.id}`} name="description" rows={2} placeholder="What this lesson teaches" />
                  </div>
                  <label className="flex items-center gap-2 text-xs font-medium text-jpdark">
                    <input type="checkbox" name="isPreview" className="h-4 w-4" />
                    Free preview (visible without enrolment once published)
                  </label>
                  <Button type="submit" className="btn-primary text-xs py-2 px-5 font-bold flex items-center gap-1.5">
                    <Plus className="h-4 w-4" />
                    <span>Add Lesson</span>
                  </Button>
                </form>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
