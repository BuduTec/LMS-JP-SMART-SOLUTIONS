import React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { NewCourseForm } from '@/components/admin/NewCourseForm';
import { ArrowLeft } from 'lucide-react';

export default async function NewCoursePage() {
  const supabase = await createClient();
  const { data: dbCategories } = await supabase.from('categories').select('*').order('sort_order');
  const categories = dbCategories || [];

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-2 text-xs">
        <Link href="/admin/courses" className="text-jpblue font-bold flex items-center gap-1 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Courses</span>
        </Link>
      </div>

      <NewCourseForm categories={categories} />
    </div>
  );
}
