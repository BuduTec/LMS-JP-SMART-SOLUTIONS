'use client';

import { useActionState } from 'react';
import { updateCourse, type FormActionState } from '@/actions/admin';
import type { Course } from '@/types';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Save } from 'lucide-react';

/**
 * Edit-course form (admin). Client component so the form can use
 * useActionState: a failed save is shown inline, and a successful save
 * shows a confirmation, instead of silently re-rendering the page.
 * The courseId is bound first, so the action signature matches
 * useActionState's (prevState, formData).
 */
export function EditCourseForm({
  course,
  categories,
  instructors = [],
}: {
  course: Course;
  categories: { id: string; name: string }[];
  instructors?: { id: string; full_name: string | null; email: string; role: string }[];
}) {
  const [state, formAction, isPending] = useActionState(
    updateCourse.bind(null, course.id),
    {} as FormActionState
  );

  // Per-currency prices (migration 20261210000001): prefer the
  // course_prices rows; fall back to the legacy single price when it is
  // in that currency (courses created before per-currency pricing).
  const usdRow = course.course_prices?.find((p) => p.currency === 'USD');
  const ngnRow = course.course_prices?.find((p) => p.currency === 'NGN');
  const priceUSD =
    usdRow?.amount ??
    (course.currency === 'USD' ? course.price : null);
  const priceNGN =
    ngnRow?.amount ??
    (course.currency === 'NGN' ? course.price : null);
  const compareAtUSD = usdRow?.compare_at_amount ?? null;
  const compareAtNGN = ngnRow?.compare_at_amount ?? null;

  return (
    <Card className="border border-slate-200 bg-white">
      <CardHeader>
        <CardTitle className="text-xl font-extrabold text-jpdark">Edit Course Details</CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} encType="multipart/form-data" className="space-y-4">
          {state?.error && (
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-semibold text-rose-700">
              {state.error}
            </p>
          )}
          {state?.success && (
            <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm font-semibold text-emerald-700">
              {state.success}
            </p>
          )}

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

          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
            <div>
              <h3 className="text-sm font-bold text-jpdark">Per-Currency Pricing</h3>
              <p className="text-xs text-jpmuted mt-0.5">
                Optional. Set one or both currencies — students choose their currency at checkout.
                When an original (compare-at) price is higher than the sale price, students see the
                strikethrough savings while being charged (and applying coupons to) the sale price.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="priceUSD">Sale Price (USD)</Label>
                <Input
                  id="priceUSD"
                  name="priceUSD"
                  type="number"
                  min="0"
                  step="any"
                  defaultValue={priceUSD ?? ''}
                  placeholder="e.g. 150"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="compareAtUSD">Original / Compare-at (USD)</Label>
                <Input
                  id="compareAtUSD"
                  name="compareAtUSD"
                  type="number"
                  min="0"
                  step="any"
                  defaultValue={compareAtUSD ?? ''}
                  placeholder="e.g. 220"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="priceNGN">Sale Price (NGN)</Label>
                <Input
                  id="priceNGN"
                  name="priceNGN"
                  type="number"
                  min="0"
                  step="any"
                  defaultValue={priceNGN ?? ''}
                  placeholder="e.g. 250000"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="compareAtNGN">Original / Compare-at (NGN)</Label>
                <Input
                  id="compareAtNGN"
                  name="compareAtNGN"
                  type="number"
                  min="0"
                  step="any"
                  defaultValue={compareAtNGN ?? ''}
                  placeholder="e.g. 350000"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="durationText">Duration</Label>
              <Input
                id="durationText"
                name="durationText"
                defaultValue={course.duration_text || ''}
                placeholder="e.g. 12 days"
              />
              <p className="text-xs text-jpmuted">Optional.</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="pace">Course Format</Label>
              <select
                id="pace"
                name="pace"
                defaultValue={course.pace || 'live'}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white font-semibold"
              >
                <option value="live">Live classes (scheduled)</option>
                <option value="self_paced">Self-paced (learn at your own pace)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="instructorName">Instructor Display Name</Label>
              <Input
                id="instructorName"
                name="instructorName"
                defaultValue={course.instructor_name || ''}
                placeholder="e.g. JP Smart Solutions"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="instructorId">Assigned Instructor Account</Label>
              <select
                id="instructorId"
                name="instructorId"
                defaultValue={course.instructor_id || ''}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
              >
                <option value="">Unassigned</option>
                {instructors.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.full_name || inst.email} ({inst.role})
                  </option>
                ))}
              </select>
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
                defaultChecked={course.talk_enabled ?? false}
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
            <Button
              type="submit"
              disabled={isPending}
              className="btn-primary text-xs py-2 px-6 font-bold flex items-center gap-1.5"
            >
              <Save className="h-4 w-4" />
              <span>{isPending ? 'Saving...' : 'Save Changes'}</span>
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
