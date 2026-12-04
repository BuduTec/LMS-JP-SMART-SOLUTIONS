import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { ShieldCheck } from 'lucide-react';
import { ProfileForm, PasswordForm } from './account-forms';

export default async function StudentAccountPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Account Settings</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-1">
          Manage your personal profile, contact information, and security preferences.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        {/* Profile Card + Change Password Card */}
        <div className="md:col-span-2 space-y-6">
          <ProfileForm
            email={user.email || ''}
            fullName={profile?.full_name || ''}
            phone={profile?.phone || ''}
            bio={profile?.bio || ''}
          />
          <PasswordForm />
        </div>

        {/* Account Details & Status (1 col) */}
        <div className="space-y-6">
          <Card className="border border-[#D5E1ED]">
            <CardHeader>
              <CardTitle className="text-base font-bold text-jpdark">Account Status</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-xs text-jpdark/80">
              <div className="flex items-center justify-between pb-2 border-b border-[#EAF0F6]">
                <span className="text-jpmuted">Role</span>
                <span className="font-bold text-jpblue uppercase">{profile?.role || 'STUDENT'}</span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-[#EAF0F6]">
                <span className="text-jpmuted">Account Status</span>
                <span className="font-bold text-emerald-600 flex items-center gap-1">
                  <ShieldCheck className="h-3.5 w-3.5" /> Active
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-jpmuted">Member Since</span>
                <span className="font-medium">
                  {profile?.created_at ? new Date(profile.created_at).toLocaleDateString() : 'Recent'}
                </span>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
