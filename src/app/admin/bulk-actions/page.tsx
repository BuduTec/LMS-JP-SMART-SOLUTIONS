import React from 'react';
import { createAdminClient } from '@/lib/supabase/server';
import { BulkActionsForms } from '@/components/admin/Item5Forms';
import { sanitizePostgrestSearch } from '@/lib/admin-ops-validation';

export default async function AdminBulkActionsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const params = await searchParams;
  const q = sanitizePostgrestSearch(params.q || '');
  let students: { id: string; label: string }[] = [];
  let courses: { id: string; title: string; status: string }[] = [];
  let truncated = false;

  try {
    const admin = await createAdminClient();
    let studentQuery = admin
      .from('profiles')
      .select('id, full_name, email')
      .eq('role', 'student')
      .eq('is_active', true)
      .order('full_name')
      .limit(201);
    if (params.q && !q) studentQuery = studentQuery.eq('id', '00000000-0000-0000-0000-000000000000');
    else if (q) studentQuery = studentQuery.or(`full_name.ilike.%${q}%,email.ilike.%${q}%`);
    const [{ data: studentRows }, { data: courseRows }] = await Promise.all([
      studentQuery,
      admin.from('courses').select('id, title, status').in('status', ['published', 'coming_soon']).order('title'),
    ]);
    truncated = (studentRows || []).length > 200;
    students = (studentRows || []).slice(0, 200).map((p: any) => ({
      id: p.id,
      label: `${p.full_name || 'Student'} (${p.email})`,
    }));
    courses = (courseRows || []).map((c: any) => ({ id: c.id, title: c.title, status: c.status }));
  } catch (err) {
    console.error('[admin/bulk-actions] load failed:', err instanceof Error ? err.message : err);
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Bulk Actions</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Bulk enrol, bulk in-app message and CSV user import. Every action is rate-limited, audited and needs
          step-up verification. No bulk email is sent from here.
        </p>
      </div>

      <form method="get" className="flex flex-wrap gap-2">
        <input name="q" defaultValue={params.q || ''} placeholder="Filter students by name or email…" className="flex-1 min-w-[200px] rounded-xl border border-slate-200 px-3 py-2.5 text-sm min-h-[44px] bg-white" />
        <button type="submit" className="min-h-[44px] rounded-xl bg-jpblue px-4 py-2 text-sm font-bold text-white">Filter</button>
      </form>
      {truncated && (
        <p className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800">
          Showing the first 200 matching students. Narrow the filter to reach the rest — nothing is silently included beyond what you can see and tick.
        </p>
      )}

      <BulkActionsForms students={students} courses={courses} />
    </div>
  );
}
