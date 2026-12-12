import React from 'react';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { GeneralSettingsForm } from '@/components/admin/SettingsForms';
import { Lock, Sliders } from 'lucide-react';

export default async function AdminSettingsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login?redirect=/admin/settings');
  }

  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (callerProfile?.role !== 'super_admin') {
    return (
      <div className="max-w-2xl mx-auto py-12">
        <Card className="border border-slate-200 bg-white">
          <CardContent className="p-8 text-center space-y-3">
            <Lock className="h-10 w-10 text-amber-600 mx-auto" />
            <h1 className="text-xl font-extrabold text-jpdark">Super Admin Access Required</h1>
            <p className="text-xs sm:text-sm text-jpmuted max-w-md mx-auto">
              Global platform configuration and maintenance controls can only be viewed and modified by a Super Administrator.
            </p>
            <div className="pt-2">
              <Link href="/admin/dashboard" className="btn-primary text-xs py-2 px-5 font-bold inline-flex">
                Back to Admin Dashboard
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { data: dbSettings } = await supabase
    .from('platform_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();
  const settings: any = dbSettings || null;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Platform Configuration</h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Manage global academy parameters and maintenance flags.
          </p>
        </div>
        <Link
          href="/admin/settings/features"
          className="btn-outline text-xs py-2 px-4 font-bold flex items-center gap-1.5"
        >
          <Sliders className="h-3.5 w-3.5 text-jpblue" />
          <span>Feature Flags Centre</span>
        </Link>
      </div>

      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-base font-bold text-jpdark">General System Settings</CardTitle>
        </CardHeader>
        <CardContent>
          <GeneralSettingsForm
            academyName={settings?.academy_name || 'JP Smart Solutions Academy'}
            supportEmail={settings?.support_email || 'support@jpsmartsolutions.com'}
            supportPhone={settings?.support_phone || '+234 906 737 4854'}
            maintenanceMode={Boolean(settings?.maintenance_mode)}
          />
        </CardContent>
      </Card>
    </div>
  );
}
