import React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { createClient } from '@/lib/supabase/server';
import { Enrolment } from '@/types';
import { notExpiredFilter } from '@/lib/enrolments';
import { BookOpen, PlayCircle, ArrowRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

export default async function StudentCoursesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  const { data: enrolmentsData } = await supabase
    .from('enrolments')
    .select(`
      *,
      course:courses(
        id,
        title,
        slug,
        image_url,
        description,
        total_lessons,
        duration_text,
        category:categories(name)
      )
    `)
    .eq('student_id', user.id)
    .eq('is_active', true)
    .or(notExpiredFilter())
    .order('enrolled_at', { ascending: false });

  const enrolments: Enrolment[] = (enrolmentsData as unknown as Enrolment[]) || [];

  const defaultImage =
    'https://images.unsplash.com/photo-1581092160607-ee22621dd758?auto=format&fit=crop&w=800&q=80';

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">My Enrolled Courses</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-1">
          Access your courses, lesson video streams, and downloadable project templates.
        </p>
      </div>

      {enrolments.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {enrolments.map((enrolment) => {
            const course = enrolment.course;
            if (!course) return null;

            return (
              <div
                key={enrolment.id}
                className="card-jp card-jp-hover overflow-hidden border border-[#D5E1ED] flex flex-col justify-between"
              >
                <div>
                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#F4F8FC] border-b border-[#E1EBF5]">
                    <Image
                      src={course.image_url || defaultImage}
                      alt={course.title}
                      fill
                      sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                      referrerPolicy="no-referrer"
                      className="object-contain p-2 sm:p-3"
                    />
                  </div>

                  <div className="p-5">
                    <div className="mb-2">
                      <Badge className="bg-jpblue text-white text-[10px]">
                        {course.category?.name || 'Engineering'}
                      </Badge>
                    </div>
                    <h3 className="font-bold text-base text-jpdark line-clamp-2">
                      {course.title}
                    </h3>
                    <p className="mt-1.5 text-xs text-jpmuted line-clamp-2">
                      {course.description || 'Hands-on practical engineering modules.'}
                    </p>
                  </div>
                </div>

                <div className="p-5 pt-0 space-y-2">
                  <Link
                    href={`/student/courses/${course.id}`}
                    className="btn-primary w-full text-center text-xs py-2.5 font-bold flex items-center justify-center gap-1.5"
                  >
                    <PlayCircle className="h-4 w-4" />
                    <span>Open Course Syllabus</span>
                  </Link>
                  <Link
                    href={`/student/community/${course.id}`}
                    className="btn-outline w-full text-center text-xs py-2.5 font-bold flex items-center justify-center gap-1.5"
                  >
                    <BookOpen className="h-4 w-4" />
                    <span>Course Community</span>
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="card-jp p-12 text-center space-y-4 max-w-lg mx-auto border border-dashed border-[#D5E1ED]">
          <BookOpen className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">No active enrolments</h3>
          <p className="text-xs text-jpmuted leading-relaxed">
            You have not enrolled in any training masterclass yet. Browse our course catalogue to get started.
          </p>
          <div className="pt-2">
            <Link href="/courses" className="btn-primary text-xs py-2.5 px-6 font-bold inline-flex items-center gap-1.5">
              <span>Browse All Courses</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
