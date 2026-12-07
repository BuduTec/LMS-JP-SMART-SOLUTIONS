import React from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Course, Module } from '@/types';
import { updateCourse } from '@/actions/admin';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft, Save, BookOpen } from 'lucide-react';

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
      modules(
        id,
        title,
        sort_order,
        lessons(
          id,
          title,
          type,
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

  const { data: dbCategories } = await supabase.from('categories').select('*').order('sort_order');
  const categories = dbCategories || [];

  const boundUpdate = updateCourse.bind(null, course.id);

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

      {/* Edit Form */}
      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-xl font-extrabold text-jpdark">Edit Course Details</CardTitle>
        </CardHeader>
        <CardContent>
          <form action={boundUpdate as any} encType="multipart/form-data" className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="title">Course Title</Label>
              <Input id="title" name="title" defaultValue={course.title} required />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="shortDescription">Short Description</Label>
              <Input
                id="shortDescription"
                name="shortDescription"
                defaultValue={course.short_description || ''}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="description">Full Description</Label>
              <Textarea
                id="description"
                name="description"
                rows={4}
                defaultValue={course.description || ''}
              />
            </div>

            {course.image_url ? (
              <div className="space-y-1.5">
                <Label>Current Course Image</Label>
                {/* Plain <img>: image_url is admin-controlled and can point at any
                    HTTPS host, while next/image only allows the remotePatterns
                    in next.config.ts. */}
                <img
                  src={course.image_url}
                  alt={course.title}
                  className="w-full max-w-sm aspect-[16/10] object-cover rounded-xl border border-slate-200"
                />
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="image">
                Course Image{course.image_url ? ' (replace)' : ''}
              </Label>
              <Input id="image" name="image" type="file" accept="image/*" />
              <p className="text-xs text-jpmuted">
                Optional. PNG, JPG or WebP, up to 5 MB.
                {course.image_url ? ' Leave empty to keep the current image.' : ''}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="categoryId">Category</Label>
                <select
                  id="categoryId"
                  name="categoryId"
                  defaultValue={course.category_id || ''}
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="">Select Category</option>
                  {(categories || []).map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="price">Tuition Fee</Label>
                <Input
                  id="price"
                  name="price"
                  type="number"
                  defaultValue={course.price || ''}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="currency">Currency</Label>
                <select
                  id="currency"
                  name="currency"
                  defaultValue={course.currency || 'USD'}
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white font-semibold"
                >
                  <option value="USD">USD ($)</option>
                  <option value="NGN">NGN (₦)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="durationText">Duration</Label>
                <Input
                  id="durationText"
                  name="durationText"
                  defaultValue={course.duration_text || ''}
                  placeholder="e.g. 12 days"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="instructorName">Instructor Name</Label>
                <Input
                  id="instructorName"
                  name="instructorName"
                  defaultValue={course.instructor_name || ''}
                  placeholder="e.g. JP Smart Solutions"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="status">Status</Label>
                <select
                  id="status"
                  name="status"
                  defaultValue={course.status}
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white font-semibold"
                >
                  <option value="draft">Draft</option>
                  <option value="coming_soon">Coming Soon</option>
                  <option value="published">Published</option>
                  <option value="archived">Archived</option>
                </select>
              </div>
            </div>

            <div className="pt-2 space-y-3">
              <label className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 cursor-pointer">
                <input
                  type="checkbox"
                  name="talkEnabled"
                  defaultChecked={(course as any).talk_enabled ?? false}
                  className="h-4 w-4 mt-0.5 accent-[#0B5FFF]"
                />
                <span>
                  <span className="block text-sm font-bold text-jpdark">
                    Allow student discussion for this course
                  </span>
                  <span className="block text-xs text-jpmuted mt-0.5 leading-relaxed">
                    Opens the course community so enrolled students can post and reply. When off,
                    students see announcements only. The community itself exists for every course
                    automatically.
                  </span>
                </span>
              </label>
              <Button type="submit" className="btn-primary text-xs py-2 px-6 font-bold flex items-center gap-1.5">
                <Save className="h-4 w-4" />
                <span>Save Changes</span>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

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
