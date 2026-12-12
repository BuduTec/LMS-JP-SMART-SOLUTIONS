'use server';

import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireCourseAccess } from '@/lib/roles';
import type { FormActionState } from './admin';

export async function createAssessment(formData: FormData) {
  const courseId = (formData.get('courseId') as string)?.trim();
  const title = (formData.get('title') as string)?.trim();
  const description = (formData.get('description') as string)?.trim() || null;
  const passMark = parseInt(formData.get('passMark') as string, 10) || 70;
  const timeLimit = parseInt(formData.get('timeLimit') as string, 10) || null;
  const maxAttempts = parseInt(formData.get('maxAttempts') as string, 10) || null;

  if (!courseId || !title) {
    return { error: 'Course and title are required' };
  }
  // Server-side bounds (form min/max are client-only; no DB CHECK):
  // a pass mark above 100 would create an unpassable assessment.
  if (!Number.isInteger(passMark) || passMark < 1 || passMark > 100) {
    return { error: 'Pass mark must be between 1 and 100' };
  }
  if (timeLimit !== null && (!Number.isInteger(timeLimit) || timeLimit < 1)) {
    return { error: 'Time limit must be a positive number of minutes' };
  }
  if (maxAttempts !== null && (!Number.isInteger(maxAttempts) || maxAttempts < 1)) {
    return { error: 'Max attempts must be a positive number' };
  }

  // Instructors may create assessments only for their own courses;
  // admins and super_admins for any course (audit H6).
  await requireCourseAccess(courseId);

  const supabase = await createClient();
  const { data: assessment, error } = await supabase
    .from('assessments')
    .insert({
      course_id: courseId,
      title,
      description,
      pass_mark: passMark,
      time_limit_minutes: timeLimit,
      max_attempts: maxAttempts,
      is_published: true,
    })
    .select('id')
    .single();

  if (error) return { error: error.message };

  revalidatePath('/instructor/assessments');
  return { success: true, assessmentId: assessment.id };
}

export async function createAssessmentAction(
  _prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  try {
    const res = await createAssessment(formData);
    if (res && 'error' in res && res.error) {
      return { error: res.error };
    }
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'Could not create the assessment.',
    };
  }
  redirect('/instructor/assessments');
}

export async function addQuestion(assessmentId: string, questionData: {
  text: string;
  type: string;
  marks: number;
  explanation?: string;
  options: { text: string; isCorrect: boolean }[];
}) {
  const supabase = await createClient();

  // Resolve the assessment's course first so the role check scopes the
  // instructor to their own courses.
  const { data: assessment } = await supabase
    .from('assessments')
    .select('course_id')
    .eq('id', assessmentId)
    .single();
  if (!assessment?.course_id) {
    return { error: 'Assessment not found' };
  }
  await requireCourseAccess(assessment.course_id);

  const { data: q, error: qErr } = await supabase
    .from('questions')
    .insert({
      assessment_id: assessmentId,
      question_text: questionData.text,
      question_type: questionData.type,
      marks: questionData.marks || 1,
      explanation: questionData.explanation,
    })
    .select('id')
    .single();

  if (qErr) return { error: qErr.message };

  if (questionData.options && questionData.options.length > 0) {
    const opts = questionData.options.map((opt, i) => ({
      question_id: q.id,
      option_text: opt.text,
      is_correct: opt.isCorrect,
      sort_order: i,
    }));

    await supabase.from('question_options').insert(opts);
  }

  revalidatePath('/instructor/assessments');
  return { success: true, questionId: q.id };
}
