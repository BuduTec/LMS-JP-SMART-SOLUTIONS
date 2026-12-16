import React from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { Metadata } from 'next';
import {
  Clock,
  BookOpen,
  ShieldCheck,
  CheckCircle,
  Lock,
  ArrowRight,
  Users,
  Compass,
  ListChecks,
  FileText,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { formatCurrency, formatDuration } from '@/lib/utils';
import { getCoursePriceDetails, type CoursePriceDetail } from '@/lib/course-prices';
import { headers } from 'next/headers';
import { Badge } from '@/components/ui/badge';
import { SITE_CONFIG } from '@/lib/constants';
import { Course, Module, Lesson, LessonType } from '@/types';
import { CourseSlideshow } from '@/components/CourseSlideshow';
import { AnalyticsEvent } from '@/components/analytics/AnalyticsEvent';
import { courseSlideImages } from '@/lib/course-slides';

export const dynamic = 'force-dynamic';

type StructuredBlock =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'unordered_list'; items: string[] }
  | { type: 'ordered_list'; items: string[] };

const BULLET_LINE_RE = /^(?:[-*+•‣◦▪–—])\s+(.+)$/;
const ORDERED_LINE_RE = /^\d+[.)]\s+(.+)$/;

function splitInlineBullets(line: string): { prefix?: string; bullets: string[] } | null {
  const trimmed = line.trim();
  if (trimmed.startsWith('•')) {
    const parts = trimmed
      .split(/\s*•\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length >= 1) {
      return { bullets: parts };
    }
  }
  const midMatches = trimmed.match(/\s+•\s+/g);
  if (midMatches && midMatches.length >= 2) {
    const firstBulletIdx = trimmed.indexOf('•');
    const prefix = trimmed.slice(0, firstBulletIdx).trim();
    const rest = trimmed.slice(firstBulletIdx);
    const parts = rest
      .split(/\s*•\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      return { prefix: prefix || undefined, bullets: parts };
    }
  }
  return null;
}

function isSubheadingLine(line: string, nextLine: string | undefined): boolean {
  if (line.length > 72 || /^https?:\/\//i.test(line)) return false;
  // Stored descriptions use known headings on their own line, often
  // followed by a blank line (e.g. "Course Aim\n\nThis course...").
  if (INLINE_HEADINGS.includes(line.replace(/:$/, ''))) return true;
  if (!nextLine || !nextLine.trim()) return false;
  if (!line.endsWith(':')) return false;
  return true;
}

const INLINE_HEADINGS = [
  'Course Aim',
  'Who Should Attend',
  'Training Methodology',
  'Course Overview',
  'Learning Objectives',
  'Prerequisites',
  'Pre-Requisite',
  'Requirements',
];

// Stored descriptions may be one paragraph: "Course Aim — ... Who Should
// Attend — A; B; C. Training Methodology — X; Y." Split those inline
// headings (and their semicolon/hyphen lists) into lines the parser
// below already understands.
function expandInlineHeadings(text: string): string {
  let out = text;
  for (const heading of INLINE_HEADINGS) {
    const re = new RegExp(
      `(^|\\s)(${heading.replace(/[-]/g, '\\-')})\\s*(?:—|–|-|:)\\s*`,
      'g'
    );
    out = out.replace(re, `\n$2:\n`);
  }
  const lines = out.split('\n');
  const expanded: string[] = [];
  let inListSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(Who Should Attend|Training Methodology|Prerequisites|Pre-Requisite|Requirements):$/.test(trimmed)) {
      inListSection = true;
      expanded.push(line);
      continue;
    }
    if (/^[A-Z][A-Za-z ]{2,40}:$/.test(trimmed)) inListSection = false;
    if (inListSection && trimmed) {
      const parts = trimmed
        .split(/\s*;\s*|\s+-\s+/)
        .map((part) => part.trim().replace(/\.$/, ''))
        .filter(Boolean);
      if (parts.length >= 2) {
        expanded.push(...parts.map((part) => `- ${part}`));
        continue;
      }
    }
    expanded.push(line);
  }
  return expanded.join('\n');
}

function parseStructuredBlocks(raw: string | null | undefined): StructuredBlock[] {
  if (!raw || typeof raw !== 'string') return [];
  const normalized = expandInlineHeadings(raw.replace(/\r\n/g, '\n').trim());
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const blocks: StructuredBlock[] = [];
  let paragraphLines: string[] = [];
  let unorderedItems: string[] = [];
  let orderedItems: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push({ type: 'paragraph', text: paragraphLines.join(' ') });
    paragraphLines = [];
  };

  const flushUnordered = () => {
    if (unorderedItems.length === 0) return;
    blocks.push({ type: 'unordered_list', items: unorderedItems });
    unorderedItems = [];
  };

  const flushOrdered = () => {
    if (orderedItems.length === 0) return;
    blocks.push({ type: 'ordered_list', items: orderedItems });
    orderedItems = [];
  };

  const flushAll = () => {
    flushParagraph();
    flushUnordered();
    flushOrdered();
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      flushAll();
      continue;
    }

    const inlineBullets = splitInlineBullets(trimmed);
    if (inlineBullets) {
      flushParagraph();
      flushOrdered();
      if (inlineBullets.prefix) {
        flushUnordered();
        if (inlineBullets.prefix.endsWith(':') && inlineBullets.prefix.length <= 72) {
          blocks.push({
            type: 'heading',
            text: inlineBullets.prefix.slice(0, -1).trim(),
          });
        } else {
          blocks.push({ type: 'paragraph', text: inlineBullets.prefix });
        }
      }
      unorderedItems.push(...inlineBullets.bullets);
      continue;
    }

    const bulletMatch = trimmed.match(BULLET_LINE_RE);
    if (bulletMatch) {
      flushParagraph();
      flushOrdered();
      unorderedItems.push(bulletMatch[1].trim());
      continue;
    }

    const orderedMatch = trimmed.match(ORDERED_LINE_RE);
    if (orderedMatch) {
      flushParagraph();
      flushUnordered();
      orderedItems.push(orderedMatch[1].trim());
      continue;
    }

    flushUnordered();
    flushOrdered();

    if (isSubheadingLine(trimmed, lines[i + 1])) {
      flushParagraph();
      blocks.push({ type: 'heading', text: trimmed.replace(/:$/, '').trim() });
      continue;
    }

    const prevLine =
      paragraphLines.length > 0 ? paragraphLines[paragraphLines.length - 1] : '';
    if (prevLine && /[.!?]$/.test(prevLine)) {
      flushParagraph();
    }
    paragraphLines.push(trimmed);
  }

  flushAll();
  return blocks;
}

function StructuredContent({ blocks }: { blocks: StructuredBlock[] }) {
  return (
    <div className="space-y-3.5 text-sm sm:text-[15px] text-jpdark/85 leading-relaxed">
      {blocks.map((block, idx) => {
        if (block.type === 'heading') {
          return (
            <h3
              key={idx}
              className="text-sm sm:text-base font-bold text-jpdark pt-2 first:pt-0"
            >
              {block.text}
            </h3>
          );
        }
        if (block.type === 'unordered_list') {
          return (
            <ul key={idx} className="space-y-2 pl-1">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} className="flex items-start gap-2.5">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-jpblue shrink-0 mt-2"
                  />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === 'ordered_list') {
          return (
            <ol key={idx} className="list-decimal pl-5 space-y-2 marker:font-semibold marker:text-jpblue">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} className="pl-1">
                  {item}
                </li>
              ))}
            </ol>
          );
        }
        return <p key={idx}>{block.text}</p>;
      })}
    </div>
  );
}

const LESSON_TYPE_LABELS: Record<LessonType, string> = {
  video: 'Recorded technical video lessons',
  live_class: 'Live instructor-led training sessions',
  pdf: 'Technical PDF guides & manuals',
  resource: 'Downloadable project & resource files',
  text: 'Structured reading & engineering notes',
  quiz: 'Knowledge checks & practical quizzes',
};

interface CourseDetailPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export async function generateMetadata({
  params,
}: CourseDetailPageProps): Promise<Metadata> {
  const { slug } = await params;
  // User-scoped client (not the public anon client): RLS lets admins and
  // the course's own instructor read unpublished courses, so they can
  // preview a draft/coming_soon course. Anonymous visitors and students
  // still see only published courses, exactly as before.
  const supabase = await createClient();

  const { data: course } = await supabase
    .from('courses')
    .select('title, short_description, meta_title, meta_description, image_url')
    .eq('slug', slug)
    .maybeSingle();

  if (!course) {
    // A proper 404: notFound() here runs before the page streams, so the
    // response status is 404. (Audit, fixed 4 Dec 2026 — previously the
    // page returned a "Course Not Found" title with HTTP 200, because
    // notFound() only ran in the page body after streaming had begun.)
    notFound();
  }

  return {
    title: course.meta_title || `${course.title} | ${SITE_CONFIG.name}`,
    description: course.meta_description || course.short_description,
    openGraph: {
      title: course.title,
      description: course.short_description || undefined,
      images: course.image_url ? [course.image_url] : undefined,
    },
  };
}

export default async function CourseDetailPage({ params }: CourseDetailPageProps) {
  const { slug } = await params;
  // User-scoped client: admins/instructors may preview unpublished
  // courses; everyone else sees published courses only (RLS).
  const supabase = await createClient();

  const { data: courseData } = await supabase
    .from('courses')
    .select(`
      *,
      course_prices(currency, amount, compare_at_amount),
      course_images(id, image_url, sort_order, created_at),
      category:categories(id, name, slug),
      instructor:profiles!courses_instructor_id_fkey(id, full_name, bio, avatar_url),
      modules(
        id,
        title,
        description,
        sort_order,
        lessons(
          id,
          title,
          type,
          video_duration_seconds,
          is_preview,
          sort_order
        )
      )
    `)
    .eq('slug', slug)
    .maybeSingle();

  if (!courseData) {
    notFound();
  }

  const course = courseData as unknown as Course;

  const sortedModules = ((course.modules || []) as Module[]).sort(
    (a, b) => a.sort_order - b.sort_order
  );

  const defaultImage =
    'https://images.unsplash.com/photo-1581092160607-ee22621dd758?auto=format&fit=crop&w=1200&q=80';

  // Self-paced is chosen by the admin (courses.pace), not inferred from
  // an empty Duration box: a self-paced course shows "Self-paced" even
  // if the admin also typed a duration note. Live courses keep their days.
  const duration =
    course.pace === 'self_paced'
      ? 'Self-paced'
      : course.total_duration_minutes
        ? formatDuration(course.total_duration_minutes)
        : course.duration_text || 'Self-paced';

  // Per-currency prices (migrations 20261210000001 + 20261213000001): show
  // each configured currency with optional strikethrough original price.
  const priceDetails = getCoursePriceDetails(course);
  const priceEntries = (['USD', 'NGN'] as const)
    .map((currency) => priceDetails[currency])
    .filter((detail): detail is CoursePriceDetail => Boolean(detail));
  const hasPrice = priceEntries.length > 0;
  // Enrolment is only offered for a published, priced course.
  const canEnrol = course.status === 'published' && hasPrice;

  const descriptionBlocks = parseStructuredBlocks(course.description);
  const targetAudienceBlocks = parseStructuredBlocks(course.target_audience);
  const learningObjectives = (course.learning_objectives || [])
    .map((item) => item.trim())
    .filter(Boolean);
  const requirementsList = (course.requirements || [])
    .map((item) => item.trim())
    .filter(Boolean);

  const lessonTypesPresent = Array.from(
    new Set(
      sortedModules.flatMap((mod) =>
        ((mod.lessons || []) as Lesson[])
          .map((lesson) => lesson.type)
          .filter((type): type is LessonType => type in LESSON_TYPE_LABELS)
      )
    )
  );
  const instructorDisplayName =
    course.instructor?.full_name?.trim() || course.instructor_name?.trim() || null;

  const methodologyFacts: Array<{ label: string; value: string }> = [
    {
      label: 'Learning Pace',
      value:
        course.pace === 'self_paced'
          ? 'Self-paced (learn on your own schedule)'
          : 'Live cohort-based training',
    },
    {
      label: 'Delivery Mode',
      value: course.mode || 'Online',
    },
    ...(course.difficulty_level
      ? [
          {
            label: 'Skill Level',
            value:
              course.difficulty_level.charAt(0).toUpperCase() +
              course.difficulty_level.slice(1),
          },
        ]
      : []),
    ...(course.duration_text?.trim() || course.total_duration_minutes > 0
      ? [
          {
            label: 'Duration',
            value:
              course.total_duration_minutes > 0
                ? formatDuration(course.total_duration_minutes)
                : course.duration_text!.trim(),
          },
        ]
      : []),
    ...(instructorDisplayName
      ? [{ label: 'Lead Instructor', value: instructorDisplayName }]
      : []),
  ];

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Course',
    name: course.title,
    description: course.short_description || course.description,
    provider: {
      '@type': 'Organization',
      name: SITE_CONFIG.name,
      sameAs: SITE_CONFIG.url,
    },
    educationalLevel: course.difficulty_level || 'Professional',
  };

  return (
    <div className="py-10 space-y-12">
      <script
        type="application/ld+json"
        // The CSP is nonce-based (security fix, 11 Dec 2026): this inline
        // script carries the request nonce from the middleware.
        nonce={(await headers()).get('x-nonce') ?? undefined}
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      {/* GTM Phase 1 view_item: course slug, price and currency only —
          no personal data. Fires only after cookie consent, and only
          for publicly visible courses: an admin/instructor previewing
          a draft/archived course must not send its slug or price to
          Google. (Middleware also strips the Google CSP hosts for
          unpublished previews, so the container cannot load there.) */}
      {priceEntries.length > 0 &&
        (course.status === 'published' || course.status === 'coming_soon') && (
        <AnalyticsEvent
          event="view_item"
          params={{
            item_id: course.slug,
            value: (priceDetails.NGN ?? priceEntries[0]).amount,
            currency: priceDetails.NGN ? 'NGN' : priceEntries[0].currency,
          }}
        />
      )}

      <section className="container-jp">
        <div className="text-xs text-jpmuted flex items-center gap-2 mb-4">
          <Link href="/" className="hover:text-jpblue">
            Home
          </Link>
          <span>/</span>
          <Link href="/courses" className="hover:text-jpblue">
            Courses
          </Link>
          <span>/</span>
          <span className="text-jpdark font-medium truncate max-w-xs">{course.title}</span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-10 items-start">
          <div className="lg:col-span-2 space-y-6">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="bg-jpblue text-white font-semibold">
                {course.category?.name || 'Power Systems'}
              </Badge>
              {course.difficulty_level && (
                <Badge variant="secondary" className="capitalize">
                  {course.difficulty_level}
                </Badge>
              )}
              {course.status !== 'published' && (
                <Badge variant="secondary" className="bg-amber-100 text-amber-900">
                  Preview — {course.status.replace('_', ' ')}
                </Badge>
              )}
              <span className="text-xs text-jpmuted flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {course.mode}
              </span>
            </div>

            <h1 className="text-3xl sm:text-4xl font-extrabold text-jpdark tracking-tight leading-tight">
              {course.title}
            </h1>

            {course.short_description?.trim() && (
              <p className="text-base sm:text-lg text-jpmuted leading-relaxed">
                {course.short_description}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-6 text-sm text-jpdark/80 pt-2 border-y border-[#E1EBF5] py-4">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-jpblue" />
                <span>{duration}</span>
              </div>
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-jpblue" />
                <span>
                  {course.total_lessons > 0
                    ? `${course.total_lessons} Lessons`
                    : `${sortedModules.length} Modules`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-jpblue" />
                <span>Practical Engineering Certificate</span>
              </div>
            </div>

            <div className="relative aspect-[4/3] sm:aspect-[16/10] w-full max-h-[540px] rounded-[22px] overflow-hidden shadow-jpcard border border-[#E1EBF5] bg-[#F4F8FC]">
              <CourseSlideshow
                images={courseSlideImages(course, defaultImage)}
                alt={course.title}
                priority
                className="object-contain p-2 sm:p-4"
              />
            </div>

            {descriptionBlocks.length > 0 && (
              <div className="card-jp p-6 sm:p-8 space-y-4">
                <div className="flex items-center gap-2.5">
                  <FileText className="h-5 w-5 text-jpblue shrink-0" />
                  <h2 className="text-xl font-bold text-jpdark">Course Overview</h2>
                </div>
                <StructuredContent blocks={descriptionBlocks} />
              </div>
            )}

            {learningObjectives.length > 0 && (
              <div className="card-jp p-6 sm:p-8 space-y-4">
                <h2 className="text-xl font-bold text-jpdark">What You&apos;ll Learn</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {learningObjectives.map((obj, i) => (
                    <div key={i} className="flex items-start gap-2.5 text-sm text-jpdark/90">
                      <CheckCircle className="h-4 w-4 text-jpblue shrink-0 mt-0.5" />
                      <span>{obj}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {targetAudienceBlocks.length > 0 && (
              <div className="card-jp p-6 sm:p-8 space-y-4">
                <div className="flex items-center gap-2.5">
                  <Users className="h-5 w-5 text-jpblue shrink-0" />
                  <h2 className="text-xl font-bold text-jpdark">Who Should Attend</h2>
                </div>
                <StructuredContent blocks={targetAudienceBlocks} />
              </div>
            )}

            <div className="card-jp p-6 sm:p-8 space-y-5">
              <div className="flex items-center gap-2.5">
                <Compass className="h-5 w-5 text-jpblue shrink-0" />
                <h2 className="text-xl font-bold text-jpdark">Training Methodology</h2>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {methodologyFacts.map((fact) => (
                  <div
                    key={fact.label}
                    className="rounded-xl border border-[#E1EBF5] bg-jplight/40 p-3.5 space-y-1"
                  >
                    <div className="text-[11px] font-bold uppercase tracking-wider text-jpmuted">
                      {fact.label}
                    </div>
                    <div className="text-sm font-semibold text-jpdark">{fact.value}</div>
                  </div>
                ))}
              </div>
              {lessonTypesPresent.length > 0 && (
                <div className="pt-2 border-t border-[#EAF0F6] space-y-2.5">
                  <div className="text-xs font-bold uppercase tracking-wider text-jpmuted">
                    Included Learning Formats
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {lessonTypesPresent.map((lessonType) => (
                      <div
                        key={lessonType}
                        className="flex items-start gap-2 text-sm text-jpdark/90"
                      >
                        <CheckCircle className="h-4 w-4 text-jpblue shrink-0 mt-0.5" />
                        <span>{LESSON_TYPE_LABELS[lessonType]}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {requirementsList.length > 0 && (
              <div className="card-jp p-6 sm:p-8 space-y-4">
                <div className="flex items-center gap-2.5">
                  <ListChecks className="h-5 w-5 text-jpblue shrink-0" />
                  <h2 className="text-xl font-bold text-jpdark">Requirements</h2>
                </div>
                <ul className="space-y-2.5 text-sm text-jpdark/90">
                  {requirementsList.map((req, i) => (
                    <li key={i} className="flex items-start gap-2.5">
                      <CheckCircle className="h-4 w-4 text-jpblue shrink-0 mt-0.5" />
                      <span>{req}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="card-jp p-8 space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-xl font-bold text-jpdark">Course Curriculum</h2>
                  <p className="text-xs text-jpmuted mt-1">
                    {sortedModules.length} Modules • Structured from fundamentals to practical simulation
                  </p>
                </div>
              </div>

              {sortedModules.length > 0 ? (
                <div className="space-y-4">
                  {sortedModules.map((module, idx) => {
                    const lessons = ((module.lessons || []) as Lesson[]).sort(
                      (a, b) => a.sort_order - b.sort_order
                    );
                    return (
                      <div
                        key={module.id}
                        className="border border-[#E1EBF5] rounded-2xl overflow-hidden bg-white"
                      >
                        <div className="p-4 bg-jplight/60 flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <span className="h-7 w-7 rounded-lg bg-jpblue-50 text-jpblue font-bold text-xs flex items-center justify-center">
                              {idx + 1}
                            </span>
                            <span className="font-bold text-sm text-jpdark">{module.title}</span>
                          </div>
                          <span className="text-xs text-jpmuted font-medium">
                            {lessons.length} {lessons.length === 1 ? 'lesson' : 'lessons'}
                          </span>
                        </div>
                        {lessons.length > 0 && (
                          <div className="p-2 divide-y divide-[#EAF0F6]">
                            {lessons.map((lesson) => (
                              <div
                                key={lesson.id}
                                className="py-2.5 px-3 flex items-center justify-between text-xs text-jpdark hover:bg-jplight/40 rounded-lg transition-colors"
                              >
                                <div className="flex items-center gap-2.5">
                                  {lesson.is_preview ? (
                                    <BookOpen className="h-3.5 w-3.5 text-jpblue" />
                                  ) : (
                                    <Lock className="h-3.5 w-3.5 text-jpmuted" />
                                  )}
                                  <span className="font-medium">{lesson.title}</span>
                                </div>
                                <div className="flex items-center gap-2">
                                  {lesson.is_preview && (
                                    <Badge variant="cyan" className="text-[10px] py-0 px-2">
                                      Preview
                                    </Badge>
                                  )}
                                  {lesson.video_duration_seconds && (
                                    <span className="text-jpmuted">
                                      {Math.round(lesson.video_duration_seconds / 60)}m
                                    </span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-6 rounded-xl bg-jplight text-center text-xs text-jpmuted">
                  Detailed lesson modules are being populated for this course. Full syllabus available upon enrolment.
                </div>
              )}
            </div>
          </div>

          <div className="lg:sticky lg:top-24 space-y-6">
            <div className="card-jp p-7 shadow-jphover border border-[#D5E1ED] space-y-6">
              <div>
                <span className="text-xs text-jpmuted uppercase tracking-wider font-semibold">
                  Course Investment
                </span>
                {priceEntries.length === 0 ? (
                  <div className="text-3xl font-extrabold text-jpdark mt-1">Price TBC</div>
                ) : (
                  <div className="mt-1.5 space-y-2">
                    {priceEntries.map((entry) => (
                      <div key={entry.currency} className="flex flex-wrap items-baseline gap-2">
                        <span
                          className={`${
                            priceEntries.length > 1 ? 'text-2xl' : 'text-3xl'
                          } font-extrabold text-jpdark`}
                        >
                          {formatCurrency(entry.amount, entry.currency)}
                        </span>
                        {entry.compareAtAmount !== null && entry.discountPercent !== null && (
                          <>
                            <span className="text-sm sm:text-base font-medium text-jpmuted line-through">
                              {formatCurrency(entry.compareAtAmount, entry.currency)}
                            </span>
                            <span className="inline-flex items-center rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-xs font-bold text-emerald-700">
                              {entry.discountPercent}% OFF
                            </span>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <p className="text-xs text-jpmuted mt-2">
                  Single payment • Full lifetime access to lessons & workbooks
                </p>
              </div>

              {!canEnrol ? (
                <button
                  type="button"
                  disabled
                  className="w-full text-center flex items-center justify-center gap-2 py-3.5 rounded-full bg-slate-100 text-slate-500 border border-[#D5E1ED] font-bold cursor-not-allowed"
                >
                  <span>
                    {course.status === 'coming_soon'
                      ? 'Coming soon'
                      : 'Enrolment unavailable'}
                  </span>
                </button>
              ) : (
                <Link
                  href={`/checkout/${course.id}`}
                  prefetch={false}
                  className="btn-primary w-full text-center flex items-center justify-center gap-2 py-3.5 font-bold shadow-lg"
                >
                  <span>Enrol Now</span>
                  <ArrowRight className="h-4 w-4" />
                </Link>
              )}

              <div className="space-y-3 pt-4 border-t border-[#E1EBF5] text-xs text-jpdark/80">
                <div className="flex items-center gap-2">
                  <CheckCircle className="h-4 w-4 text-jpblue" />
                  <span>Interactive lesson videos & slides</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle className="h-4 w-4 text-jpblue" />
                  <span>Downloadable ETAP / design project files</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle className="h-4 w-4 text-jpblue" />
                  <span>Practical assessments & verification</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle className="h-4 w-4 text-jpblue" />
                  <span>Direct instructor support via portal</span>
                </div>
              </div>

              <div className="pt-2 text-center">
                <a
                  href={SITE_CONFIG.contact.whatsappLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-semibold text-jpblue hover:underline"
                >
                  Questions about this course? Chat with us on WhatsApp
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

