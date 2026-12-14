import type { Course } from '@/types';

/**
 * Ordered slideshow images for a course: cover first, then the
 * admin-managed extra slides in sort_order. Falls back to the
 * placeholder when a course has no cover yet.
 */
export function courseSlideImages(
  course: Pick<Course, 'image_url' | 'course_images'>,
  fallback: string
): string[] {
  const extra = [...(course.course_images ?? [])]
    .sort((a, b) => a.sort_order - b.sort_order || (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id))
    .map((slide) => slide.image_url)
    .filter(Boolean);
  const cover = course.image_url || (extra.length === 0 ? fallback : null);
  return [cover, ...extra].filter((src): src is string => Boolean(src));
}
