'use server';

import { createClient, createAdminClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { generateSlug } from '@/lib/utils';
import { requireRole, requireCourseAccess } from '@/lib/roles';

/**
 * Admin actions (Academy 2.0 Phase 1).
 *
 * - Database only: the old in-memory admin store (fake students, fake
 *   payments, fake metrics) is gone. A failed DB write returns an error;
 *   it is never silently swallowed while the UI pretends it worked.
 * - Every action checks the caller's role server-side first (audit H6).
 *   RLS policies are the backstop. Roles come only from profiles.role.
 */

export async function createAuditLog(
  action: string,
  resourceType?: string,
  resourceId?: string,
  details?: Record<string, unknown>
) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const adminSupabase = await createAdminClient();
    await adminSupabase.from('audit_logs').insert({
      user_id: user?.id ?? null,
      action,
      resource_type: resourceType ?? null,
      resource_id: resourceId ?? null,
      details: details ?? null,
    });
  } catch (err) {
    // Audit logging must never break the action it records.
    console.error('Failed to log audit event:', err);
  }
}

export async function createCourse(formData: FormData) {
  await requireRole(['admin', 'super_admin']);

  const title = (formData.get('title') as string)?.trim();
  const shortDescription = (formData.get('shortDescription') as string)?.trim();
  const description = (formData.get('description') as string)?.trim();
  const categoryId = formData.get('categoryId') as string;
  const price = parseFloat(formData.get('price') as string) || null;
  const currency = (formData.get('currency') as string)?.trim() || 'USD';
  const durationText = (formData.get('durationText') as string)?.trim() || null;
  const instructorName = (formData.get('instructorName') as string)?.trim() || null;
  const mode = (formData.get('mode') as string) || 'Online';
  const difficultyLevel = (formData.get('difficultyLevel') as any) || 'intermediate';
  // Student discussion ("talk") for the course community. Default OFF:
  // an unchecked checkbox sends nothing, so talk stays off unless the
  // admin explicitly turns it on. Every new course gets its community
  // automatically — there is no separate "create community" step.
  const talkEnabled = formData.get('talkEnabled') === 'on';

  if (!title) return { error: 'Course title is required' };
  if (currency !== 'NGN' && currency !== 'USD') {
    return { error: 'Currency must be NGN or USD' };
  }

  const supabase = await createClient();
  const slug = generateSlug(title) + '-' + Math.random().toString(36).substring(2, 6);

  const { data: course, error } = await supabase
    .from('courses')
    .insert({
      title,
      slug,
      short_description: shortDescription,
      description,
      category_id: categoryId || null,
      price,
      currency,
      duration_text: durationText,
      instructor_name: instructorName,
      mode,
      difficulty_level: difficultyLevel,
      talk_enabled: talkEnabled,
      status: 'draft',
    })
    .select('id')
    .single();

  if (error) {
    return { error: error.message || 'Could not create the course' };
  }

  if (course) {
    await createAuditLog('create_course', 'course', course.id, { title, slug });
  }

  revalidatePath('/admin/courses');
  revalidatePath('/admin/dashboard');
  revalidatePath('/courses');
  redirect('/admin/courses');
}

export async function updateCourse(courseId: string, formData: FormData) {
  await requireCourseAccess(courseId);

  const title = (formData.get('title') as string)?.trim();
  const shortDescription = (formData.get('shortDescription') as string)?.trim();
  const description = (formData.get('description') as string)?.trim();
  const categoryId = formData.get('categoryId') as string;
  const price = parseFloat(formData.get('price') as string) || null;
  const currency = (formData.get('currency') as string)?.trim() || 'USD';
  const durationText = (formData.get('durationText') as string)?.trim() || null;
  const instructorName = (formData.get('instructorName') as string)?.trim() || null;
  const mode = formData.get('mode') as string;
  const difficultyLevel = formData.get('difficultyLevel') as any;
  const status = formData.get('status') as any;
  const talkEnabled = formData.get('talkEnabled') === 'on';

  if (!title) return { error: 'Course title is required' };
  if (currency !== 'NGN' && currency !== 'USD') {
    return { error: 'Currency must be NGN or USD' };
  }
  if (status && !['draft', 'coming_soon', 'published', 'archived'].includes(status)) {
    return { error: 'Invalid course status' };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from('courses')
    .update({
      title,
      short_description: shortDescription,
      description,
      category_id: categoryId || null,
      price,
      currency,
      duration_text: durationText,
      instructor_name: instructorName,
      mode: mode || 'Online',
      difficulty_level: difficultyLevel,
      status: status || 'draft',
      talk_enabled: talkEnabled,
      updated_at: new Date().toISOString(),
    })
    .eq('id', courseId);

  if (error) {
    return { error: error.message || 'Could not update the course' };
  }

  revalidatePath('/admin/courses');
  revalidatePath(`/admin/courses/${courseId}`);
  revalidatePath('/admin/dashboard');
  revalidatePath('/courses');
}

export async function publishCourse(courseId: string, publish: boolean) {
  await requireCourseAccess(courseId);

  const supabase = await createClient();
  const { error } = await supabase
    .from('courses')
    .update({
      status: publish ? 'published' : 'draft',
      updated_at: new Date().toISOString(),
    })
    .eq('id', courseId);

  if (error) {
    return { error: error.message || 'Could not change the course status' };
  }

  revalidatePath('/admin/courses');
  revalidatePath('/admin/dashboard');
  revalidatePath('/courses');
}

export async function deleteCourse(courseId: string) {
  await requireRole(['admin', 'super_admin']);

  const supabase = await createClient();
  const { error } = await supabase.from('courses').delete().eq('id', courseId);

  if (error) {
    return { error: error.message || 'Could not delete the course' };
  }

  revalidatePath('/admin/courses');
  revalidatePath('/admin/dashboard');
}

export async function createCategory(formData: FormData) {
  await requireRole(['admin', 'super_admin']);

  const name = (formData.get('name') as string)?.trim();
  const description = (formData.get('description') as string)?.trim();
  if (!name) return { error: 'Category name is required' };

  const supabase = await createClient();
  const { error } = await supabase.from('categories').insert({
    name,
    slug: generateSlug(name),
    description: description || null,
  });

  if (error) {
    if (error.code === '23505') {
      return { error: `A category named "${name}" already exists` };
    }
    return { error: error.message || 'Could not create the category' };
  }

  revalidatePath('/admin/categories');
  revalidatePath('/admin/courses');
}

export async function createManualEnrolment(studentId: string, courseId: string, notes?: string) {
  await requireRole(['admin', 'super_admin']);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { error } = await supabase.from('enrolments').upsert(
    {
      student_id: studentId,
      course_id: courseId,
      enrolled_by: user?.id,
      notes: notes || 'Manual administrative enrolment',
      is_active: true,
      enrolled_at: new Date().toISOString(),
    },
    { onConflict: 'student_id,course_id' }
  );

  if (error) {
    return { error: error.message || 'Could not create the enrolment' };
  }

  revalidatePath('/admin/enrolments');
  revalidatePath('/admin/students');
  revalidatePath('/admin/dashboard');
}

export async function deactivateStudent(studentId: string, isActive: boolean) {
  await requireRole(['admin', 'super_admin']);

  const supabase = await createClient();
  const { error } = await supabase
    .from('profiles')
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq('id', studentId);

  if (error) {
    return { error: error.message || 'Could not update the student' };
  }

  revalidatePath('/admin/students');
  revalidatePath('/admin/dashboard');
}

export async function updatePlatformSettings(data: Record<string, any>) {
  await requireRole(['super_admin']);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { error } = await supabase
    .from('platform_settings')
    .update({
      ...data,
      updated_at: new Date().toISOString(),
      updated_by: user?.id,
    })
    .eq('id', 1);

  if (error) {
    return { error: error.message || 'Could not update platform settings' };
  }

  revalidatePath('/admin/settings');
  revalidatePath('/admin/settings/features');
  revalidatePath('/admin/audit-logs');
}
