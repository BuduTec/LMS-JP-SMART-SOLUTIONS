import React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { NewDiscountForm } from '@/components/admin/NewDiscountForm';
import { ArrowLeft } from 'lucide-react';

export default async function NewDiscountCodePage() {
  const supabase = await createClient();
  const { data: dbCourses } = await supabase
    .from('courses')
    .select('id, title')
    .order('title', { ascending: true });
  const courses: { id: string; title: string }[] = (dbCourses as { id: string; title: string }[]) || [];

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-2 text-xs">
        <Link href="/admin/discounts" className="text-jpblue font-bold flex items-center gap-1 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Discounts</span>
        </Link>
      </div>

      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-xl font-extrabold text-jpdark">Create Discount Code</CardTitle>
          <p className="text-xs text-jpmuted mt-1">
            Run a discount sale with a code students enter at checkout. The discount is always
            calculated server-side, so the price a student sees can never override what is charged.
          </p>
        </CardHeader>
        <CardContent>
          <NewDiscountForm courses={courses} />
        </CardContent>
      </Card>
    </div>
  );
}
