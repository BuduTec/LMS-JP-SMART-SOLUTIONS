import React from 'react';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { canManageAllCourses } from '@/lib/instructor-scope';
import { NewAssessmentForm } from '@/components/instructor/NewAssessmentForm';
import { ArrowLeft } from 'lucide-react';

export default async function NewAssessmentPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const allCourses = await canManageAllCourses(user.id);
  let coursesQuery = supabase.from('courses').select('id, title');
  if (!allCourses) coursesQuery = coursesQuery.eq('instructor_id', user.id);
  const { data: courses } = await coursesQuery.order('title', { ascending: true });

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <Link href="/instructor/assessments" className="text-xs font-bold text-jpblue flex items-center gap-1 hover:underline">
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>Back to Assessments</span>
      </Link>

      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-xl font-extrabold text-jpdark">Create Technical Assessment</CardTitle>
        </CardHeader>
        <CardContent>
          <NewAssessmentForm courses={courses || []} />
        </CardContent>
      </Card>
    </div>
  );
}
