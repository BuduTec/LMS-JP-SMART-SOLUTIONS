'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';

/**
 * Course image slideshow (14 Dec 2026).
 *
 * Slide 1 is the course cover (courses.image_url); the rest are the
 * admin-managed course_images rows in sort_order. With more than one
 * slide it auto-advances every 10 seconds and loops. Dots let visitors
 * jump to a slide; choosing one restarts the 10-second timer.
 *
 * Quality: images render with `unoptimized`, so Next.js never resizes
 * or recompresses them — the browser receives the exact uploaded file
 * (admin uploads are stored unmodified in the course-images bucket).
 * object-contain keeps the whole 4:3 slide visible, never cropped.
 */
export function CourseSlideshow({
  images,
  alt,
  priority = false,
  className = 'object-contain p-2 sm:p-3',
}: {
  images: string[];
  alt: string;
  priority?: boolean;
  className?: string;
}) {
  const slides = images.filter(Boolean);
  const [index, setIndex] = useState(0);

  // Keep the index valid if the slide list shrinks (admin removed one).
  useEffect(() => {
    if (index >= slides.length) setIndex(0);
  }, [index, slides.length]);

  useEffect(() => {
    if (slides.length < 2) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      timer = setInterval(() => {
        setIndex((current) => (current + 1) % slides.length);
      }, 10_000);
    };
    const onVisibility = () => {
      if (timer) clearInterval(timer);
      timer = undefined;
      if (!document.hidden) start();
    };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // `index` is a dependency so a manual dot click restarts the timer.
  }, [slides.length, index]);

  if (slides.length === 0) return null;
  const active = Math.min(index, slides.length - 1);

  return (
    <>
      {slides.map((src, i) => (
        <Image
          key={`${src}-${i}`}
          src={src}
          alt={i === 0 ? alt : `${alt} — slide ${i + 1}`}
          fill
          unoptimized
          priority={priority && i === 0}
          loading={priority && i === 0 ? undefined : 'lazy'}
          referrerPolicy="no-referrer"
          sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
          aria-hidden={i !== active}
          className={`${className} transition-opacity duration-700 ${
            i === active ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        />
      ))}
      {slides.length > 1 && (
        <div className="absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 gap-1.5">
          {slides.map((src, i) => (
            <button
              key={`${src}-dot-${i}`}
              type="button"
              aria-label={`Show slide ${i + 1} of ${slides.length}`}
              aria-current={i === active}
              onClick={(event) => {
                event.preventDefault();
                setIndex(i);
              }}
              className={`h-6 min-w-6 px-1 rounded-full transition-all before:block before:h-2 before:rounded-full before:bg-current ${
                i === active ? 'w-9 text-jpblue' : 'w-6 text-jpblue/30 hover:text-jpblue/60'
              }`}
            />
          ))}
        </div>
      )}
    </>
  );
}
