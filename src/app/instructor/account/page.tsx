import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { formatDate } from '@/lib/utils';

/**
 * Instructor account page (Batch 3): the sidebar has always linked
 * here, but the route did not exist and returned 404. Read-only view
 * of the signed-in instructor's own profile — no invented data, and
 * no editing until an audited update action exists.
 */
export default async function InstructorAccountPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login?redirect=/instructor/account');

  const { data: profile } = await supabase
    .from('profiles')
    .select('full_name, email, role, phone, bio, is_active, created_at')
    .eq('id', user.id)
    .maybeSingle();

  const rows: { label: string; value: string }[] = [
    { label: 'Full name', value: profile?.full_name || '—' },
    { label: 'Email', value: profile?.email || user.email || '—' },
    { label: 'Role', value: (profile?.role || 'instructor').toUpperCase() },
    { label: 'Phone', value: profile?.phone || '—' },
    { label: 'Bio', value: profile?.bio || '—' },
    {
      label: 'Account status',
      value: profile?.is_active === false ? 'Disabled' : 'Active',
    },
    {
      label: 'Member since',
      value: profile?.created_at ? formatDate(profile.created_at) : '—',
    },
  ];

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Account</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Your instructor profile on JP Smart Solutions Academy.
        </p>
      </div>

      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-base font-bold text-jpdark">Profile</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-xs text-jpdark/80">
          {rows.map((row) => (
            <div
              key={row.label}
              className="flex items-start justify-between gap-6 pb-2 border-b border-[#EAF0F6] last:border-b-0 last:pb-0"
            >
              <span className="text-jpmuted shrink-0">{row.label}</span>
              <span className="font-bold text-jpdark text-right">{row.value}</span>
            </div>
          ))}
          <p className="text-[11px] text-jpmuted">
            To update these details, contact an admin.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
