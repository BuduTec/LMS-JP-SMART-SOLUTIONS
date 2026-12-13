import React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { Clock, BookOpen, ArrowRight } from 'lucide-react';
import { Course } from '@/types';
import { formatCurrency, formatDuration } from '@/lib/utils';
import { getCoursePriceDetails, type CoursePriceDetail } from '@/lib/course-prices';
import { Badge } from '@/components/ui/badge';

interface CourseCardProps {
  course: Course;
}

export function CourseCard({ course }: CourseCardProps) {
  const categoryName = course.category?.name || 'Engineering';
  // Self-paced is chosen by the admin (courses.pace), not inferred from
  // an empty Duration box: a self-paced course shows "Self-paced" even
  // if the admin also typed a duration note. Live courses keep their days.
  const duration =
    course.pace === 'self_paced'
      ? 'Self-paced'
      : course.total_duration_minutes
        ? formatDuration(course.total_duration_minutes)
        : course.duration_text || 'Self-paced';

  // Per-currency prices (migrations 20261210000001 + 20261213000001): show each
  // configured currency with optional strikethrough original price and % off.
  const priceDetails = getCoursePriceDetails(course);
  const priceEntries = (['USD', 'NGN'] as const)
    .map((currency) => priceDetails[currency])
    .filter((detail): detail is CoursePriceDetail => Boolean(detail));

  const defaultPlaceholder = 'https://images.unsplash.com/photo-1581092160607-ee22621dd758?auto=format&fit=crop&w=800&q=80';

  return (
    <div className="card-jp card-jp-hover flex flex-col h-full overflow-hidden group border border-[#E1EBF5]">
      {/* Course Image / Flyer */}
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#F4F8FC] border-b border-[#E1EBF5]">
        <Image
          src={course.image_url || defaultPlaceholder}
          alt={course.title}
          fill
          referrerPolicy="no-referrer"
          sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
          className="object-contain p-2 sm:p-3"
        />
      </div>

      {/* Content */}
      <div className="p-5 sm:p-6 flex-1 flex flex-col justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
            <Badge className="bg-jpblue text-white font-medium border-none text-[11px] px-2.5 py-0.5">
              {categoryName}
            </Badge>
            {course.difficulty_level && (
              <Badge
                variant="secondary"
                className="capitalize text-[11px] bg-jplight text-jpdark border border-[#E1EBF5]"
              >
                {course.difficulty_level}
              </Badge>
            )}
            {course.mode && (
              <span className="text-jpmuted text-[11px] font-semibold px-2 py-0.5 rounded-full bg-jplight border border-[#E1EBF5] flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {course.mode}
              </span>
            )}
          </div>
          <h3 className="text-lg font-bold text-jpdark group-hover:text-jpblue transition-colors line-clamp-2 leading-snug">
            <Link href={`/courses/${course.slug}`}>{course.title}</Link>
          </h3>
          <p className="mt-2 text-sm text-jpmuted line-clamp-2 leading-relaxed">
            {course.short_description || course.description || 'Comprehensive practical engineering training designed for working professionals and engineering students.'}
          </p>
        </div>

        {/* Metadata & Footer */}
        <div className="mt-6 pt-4 border-t border-[#EAF0F6]">
          <div className="flex items-center justify-between text-xs text-jpmuted mb-4">
            <div className="flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-jpblue" />
              <span>{duration}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <BookOpen className="h-3.5 w-3.5 text-jpblue" />
              <span>{course.total_lessons > 0 ? `${course.total_lessons} Lessons` : 'Practical Modules'}</span>
            </div>
          </div>

          <div className="flex items-end justify-between gap-3 pt-2">
            <div className="min-w-0">
              <span className="text-xs text-jpmuted block">Tuition Fee</span>
              {priceEntries.length === 0 ? (
                <span className="text-lg font-extrabold text-jpdark">Price TBC</span>
              ) : (
                <div className="mt-0.5 space-y-1">
                  {priceEntries.map((entry) => (
                    <div key={entry.currency} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span
                        className={`${
                          priceEntries.length > 1 ? 'text-base' : 'text-lg'
                        } font-extrabold text-jpdark`}
                      >
                        {formatCurrency(entry.amount, entry.currency)}
                      </span>
                      {entry.compareAtAmount !== null && entry.discountPercent !== null && (
                        <>
                          <span className="text-xs text-jpmuted line-through">
                            {formatCurrency(entry.compareAtAmount, entry.currency)}
                          </span>
                          <span className="rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 leading-none">
                            {entry.discountPercent}% off
                          </span>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <Link
              href={`/courses/${course.slug}`}
              className="btn-pill shrink-0 bg-jplight text-jpblue hover:bg-jpblue hover:text-white text-xs font-bold px-4 py-2 flex items-center gap-1.5 transition-colors"
            >
              <span>View Course</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
