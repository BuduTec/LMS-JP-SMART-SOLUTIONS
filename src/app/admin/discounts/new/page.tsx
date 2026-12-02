import React from 'react';
import Link from 'next/link';
import { createClient, getSupabaseConfig } from '@/lib/supabase/server';
import { SEEDED_COURSES } from '@/lib/constants';
import { createDiscountCode } from '@/actions/discount';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ArrowLeft, Save } from 'lucide-react';

export default async function NewDiscountCodePage() {
  const { isConfigured } = getSupabaseConfig();
  let courses: { id: string; title: string }[] = SEEDED_COURSES.map((c) => ({
    id: c.id,
    title: c.title,
  }));

  if (isConfigured) {
    try {
      const supabase = await createClient();
      const { data: dbCourses } = await supabase
        .from('courses')
        .select('id, title')
        .order('title', { ascending: true });
      if (dbCourses && dbCourses.length > 0) {
        courses = dbCourses as { id: string; title: string }[];
      }
    } catch {
      // Fall back to the seeded course list.
    }
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-2 text-xs">
        <Link href="/admin/discounts" className="text-jpblue font-bold flex items-center gap-1 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Discounts</span>
        </Link>
      </div>

      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-xl font-extrabold text-jpdark">Create Discount Code</CardTitle>
          <p className="text-xs text-jpmuted mt-1">
            Run a discount sale with a code students enter at checkout. The discount is always
            calculated server-side, so the price a student sees can never override what is charged.
          </p>
        </CardHeader>
        <CardContent>
          <form action={createDiscountCode as any} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="code">Discount Code</Label>
              <Input
                id="code"
                name="code"
                required
                placeholder="e.g. BLACKFRIDAY50"
                className="uppercase"
              />
              <p className="text-[11px] text-jpmuted">Letters and numbers; saved in uppercase.</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="discount_type">Discount Type</Label>
                <select
                  id="discount_type"
                  name="discount_type"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
                  defaultValue="percentage"
                >
                  <option value="percentage">Percentage off</option>
                  <option value="fixed">Fixed amount off (NGN)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="value">Value</Label>
                <Input
                  id="value"
                  name="value"
                  type="number"
                  step="any"
                  min="0"
                  required
                  placeholder="e.g. 20 for 20% or 10000 for ₦10,000 off"
                />
                <p className="text-[11px] text-jpmuted">Percentage must be 1–100. Fixed amount is in NGN.</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="applies_to">Applies To</Label>
                <select
                  id="applies_to"
                  name="applies_to"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
                  defaultValue="all"
                >
                  <option value="all">All courses</option>
                  <option value="course">One course</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="course_id">Course (only when &quot;One course&quot;)</Label>
                <select
                  id="course_id"
                  name="course_id"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
                  defaultValue=""
                >
                  <option value="">Select a course</option>
                  {courses.map((course) => (
                    <option key={course.id} value={course.id}>
                      {course.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="max_uses">Max Uses (optional)</Label>
                <Input
                  id="max_uses"
                  name="max_uses"
                  type="number"
                  min="1"
                  step="1"
                  placeholder="Leave empty for unlimited"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="valid_from">Valid From (optional)</Label>
                <Input id="valid_from" name="valid_from" type="datetime-local" />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="valid_until">Valid Until (optional)</Label>
                <Input id="valid_until" name="valid_until" type="datetime-local" />
              </div>
            </div>

            <div className="pt-2 flex items-center gap-3">
              <Button type="submit" className="btn-primary text-xs py-2.5 px-6 font-bold flex items-center gap-2">
                <Save className="h-4 w-4" />
                <span>Create Discount Code</span>
              </Button>
              <Link href="/admin/discounts" className="btn-outline text-xs py-2.5 px-5 font-bold">
                Cancel
              </Link>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
