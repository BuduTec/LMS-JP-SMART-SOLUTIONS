'use client';

import { useActionState } from 'react';
import { createCourse, type FormActionState } from '@/actions/admin';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Save } from 'lucide-react';

/**
 * New-course form (admin). Client component so the form can use
 * useActionState: a failed save is shown inline instead of silently
 * re-rendering the page. On success createCourse redirects to the
 * course list.
 */
export function NewCourseForm({
  categories,
}: {
  categories: { id: string; name: string }[];
}) {
  const [state, formAction, isPending] = useActionState(
    createCourse,
    {} as FormActionState
  );

  return (
    <Card className="border border-slate-200 bg-white">
      <CardHeader>
        <CardTitle className="text-xl font-extrabold text-jpdark">Create New Engineering Course</CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} encType="multipart/form-data" className="space-y-4">
          {state?.error && (
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-semibold text-rose-700">
              {state.error}
            </p>
          )}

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
                  placeholder="e.g. 350000"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="durationText">Duration</Label>
              <Input id="durationText" name="durationText" placeholder="e.g. 12 days" />
              <p className="text-xs text-jpmuted">Optional.</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="pace">Course Format</Label>
              <select
                id="pace"
                name="pace"
                defaultValue="live"
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white font-semibold"
              >
                <option value="live">Live classes (scheduled)</option>
                <option value="self_paced">Self-paced (learn at your own pace)</option>
              </select>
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
            <Button
              type="submit"
              disabled={isPending}
              className="btn-primary text-xs py-2.5 px-6 font-bold flex items-center gap-2"
            >
              <Save className="h-4 w-4" />
              <span>{isPending ? 'Saving...' : 'Save Course as Draft'}</span>
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
