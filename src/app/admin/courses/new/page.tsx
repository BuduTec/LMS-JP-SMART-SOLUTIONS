import React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { createCourse } from '@/actions/admin';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft, Save } from 'lucide-react';

export default async function NewCoursePage() {
  const supabase = await createClient();
  const { data: dbCategories } = await supabase.from('categories').select('*').order('sort_order');
  const categories = dbCategories || [];

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-2 text-xs">
        <Link href="/admin/courses" className="text-jpblue font-bold flex items-center gap-1 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Courses</span>
        </Link>
      </div>

      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-xl font-extrabold text-jpdark">Create New Engineering Course</CardTitle>
        </CardHeader>
        <CardContent>
          <form action={createCourse as any} encType="multipart/form-data" className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="title">Course Title</Label>
              <Input
                id="title"
                name="title"
                required
                placeholder="e.g. Advanced ETAP Arc Flash & Short Circuit Studies"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="shortDescription">Short Description (for cards and previews)</Label>
              <Input
                id="shortDescription"
                name="shortDescription"
                placeholder="Hands-on training covering ETAP calculation methodologies..."
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="description">Full Description</Label>
              <Textarea
                id="description"
                name="description"
                rows={4}
                placeholder="Detailed curriculum overview, industrial applications, learning outcomes..."
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="image">Course Image</Label>
              <Input id="image" name="image" type="file" accept="image/*" />
              <p className="text-xs text-jpmuted">
                Optional. PNG, JPG or WebP, up to 5 MB. Shown on the course card.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="categoryId">Category</Label>
                <select
                  id="categoryId"
                  name="categoryId"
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
                  step="1000"
                  placeholder="e.g. 150"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="currency">Currency</Label>
                <select
                  id="currency"
                  name="currency"
                  defaultValue="USD"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white font-semibold"
                >
                  <option value="USD">USD ($)</option>
                  <option value="NGN">NGN (₦)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="durationText">Duration</Label>
                <Input id="durationText" name="durationText" placeholder="e.g. 12 days" />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="instructorName">Instructor Name</Label>
                <Input id="instructorName" name="instructorName" placeholder="e.g. JP Smart Solutions" />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="difficultyLevel">Difficulty Level</Label>
                <select
                  id="difficultyLevel"
                  name="difficultyLevel"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="beginner">Beginner</option>
                  <option value="intermediate">Intermediate</option>
                  <option value="advanced">Advanced</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="mode">Delivery Mode</Label>
                <Input id="mode" name="mode" defaultValue="Online" />
              </div>
            </div>

            <div className="pt-2 space-y-3">
              <label className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 cursor-pointer">
                <input
                  type="checkbox"
                  name="talkEnabled"
                  className="h-4 w-4 mt-0.5 accent-[#0B5FFF]"
                />
                <span>
                  <span className="block text-sm font-bold text-jpdark">
                    Allow student discussion for this course
                  </span>
                  <span className="block text-xs text-jpmuted mt-0.5 leading-relaxed">
                    Opens the course community so enrolled students can post and reply. Off by
                    default — the community still exists, but students see announcements only until
                    you turn discussion on (changeable later from Edit Course).
                  </span>
                </span>
              </label>
              <Button type="submit" className="btn-primary text-xs py-2.5 px-6 font-bold flex items-center gap-2">
                <Save className="h-4 w-4" />
                <span>Save Course as Draft</span>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
