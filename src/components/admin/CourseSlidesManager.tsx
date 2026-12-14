'use client';

import { useActionState, useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  addCourseSlide,
  moveCourseSlide,
  removeCourseSlide,
  type FormActionState,
} from '@/actions/admin';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';

/**
 * Slideshow manager (admin Edit Course, 14 Dec 2026).
 * Slide 1 is the course cover image above; slides added here follow it
 * in this order on the homepage card, catalogue card and course page,
 * auto-advancing every 10 seconds. Uploads are stored unmodified
 * (no resize / recompression) and rendered unoptimized.
 */
export function CourseSlidesManager({
  courseId,
  coverUrl,
  slides,
}: {
  courseId: string;
  coverUrl: string | null;
  slides: { id: string; image_url: string; sort_order: number; created_at?: string }[];
}) {
  const router = useRouter();
  const [addState, addAction, addPending] = useActionState(
    addCourseSlide.bind(null, courseId),
    {} as FormActionState
  );
  const [message, setMessage] = useState<FormActionState>({});
  const [isPending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (addState.success && fileRef.current) fileRef.current.value = '';
  }, [addState.success]);
  const ordered = [...slides].sort((a, b) => a.sort_order - b.sort_order || (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id));

  const run = (action: () => Promise<FormActionState>) => {
    startTransition(async () => {
      const result = await action();
      setMessage(result);
      router.refresh();
    });
  };

  return (
    <Card className="border border-slate-200 bg-white">
      <CardHeader>
        <CardTitle className="text-xl font-extrabold text-jpdark">
          Course Slideshow
        </CardTitle>
        <p className="text-xs text-jpmuted">
          The cover image is slide 1. Slides below follow it in order and
          auto-advance every 10 seconds on the homepage, catalogue and
          course page. Images are kept at full uploaded quality.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {(message.error || addState.error) && (
          <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-semibold text-rose-700">
            {message.error || addState.error}
          </p>
        )}
        {(message.success || addState.success) && (
          <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm font-semibold text-emerald-700">
            {message.success || addState.success}
          </p>
        )}

        <div className="space-y-2">
          {coverUrl && (
            <div className="flex items-center gap-3 rounded-xl border border-slate-200 p-2">
              {/* Plain <img>: admin-controlled URL, any HTTPS host. */}
              <img src={coverUrl} alt="Slide 1 (cover)" className="h-16 w-20 rounded-lg object-contain bg-slate-50" />
              <span className="text-sm font-semibold text-jpdark">
                Slide 1 — cover image
              </span>
            </div>
          )}
          {ordered.map((slide, i) => (
            <div key={slide.id} className="flex items-center gap-3 rounded-xl border border-slate-200 p-2">
              <img
                src={slide.image_url}
                alt={`Slide ${i + 2}`}
                className="h-16 w-20 rounded-lg object-contain bg-slate-50"
              />
              <span className="flex-1 text-sm font-semibold text-jpdark">
                Slide {i + 2}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isPending || i === 0}
                aria-label={`Move slide ${i + 2} up`}
                onClick={() => run(() => moveCourseSlide(courseId, slide.id, 'up'))}
              >
                <ArrowUp className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isPending || i === ordered.length - 1}
                aria-label={`Move slide ${i + 2} down`}
                onClick={() => run(() => moveCourseSlide(courseId, slide.id, 'down'))}
              >
                <ArrowDown className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isPending}
                aria-label={`Remove slide ${i + 2}`}
                onClick={() => run(() => removeCourseSlide(courseId, slide.id))}
              >
                <Trash2 className="h-4 w-4 text-rose-600" />
              </Button>
            </div>
          ))}
          {ordered.length === 0 && (
            <p className="text-sm text-jpmuted">
              No extra slides yet. Add one below and it will appear after
              the cover every 10 seconds.
            </p>
          )}
        </div>

        <form action={addAction} encType="multipart/form-data" className="space-y-2">
          <Label htmlFor="slideImage">Add a slide</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={fileRef}
              id="slideImage"
              name="slideImage"
              type="file"
              accept="image/*"
              required
              className="max-w-sm"
            />
            <Button type="submit" disabled={addPending}>
              {addPending ? 'Adding…' : 'Add Slide'}
            </Button>
          </div>
          <p className="text-xs text-jpmuted">
            PNG, JPG or WebP, up to 5 MB. Stored and shown at full quality,
            never resized or recompressed.
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
