import type { Metadata } from 'next';
import { StudentSidebar } from '@/components/layout/StudentSidebar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export default async function StudentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  // Fetch platform settings to check if certificates are enabled
  const { data: settings } = await supabase
    .from('platform_settings')
    .select('certificates_enabled, communities_enabled, announcements_enabled')
    .single();

  // Fetch the caller's role: the "Switch to Admin Console" link is shown
  // only to admins / super_admins, never to plain students.
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  const showAdminLink = profile?.role === 'admin' || profile?.role === 'super_admin';

  return (
    <div className="min-h-screen flex bg-jplight/50">
      <StudentSidebar
        certificatesEnabled={settings?.certificates_enabled ?? false}
        communitiesEnabled={settings?.communities_enabled ?? false}
        announcementsEnabled={settings?.announcements_enabled ?? true}
        showAdminLink={showAdminLink}
      />
      <div className="flex-1 flex flex-col overflow-x-hidden min-w-0">
        <header className="h-16 bg-white border-b border-[#E1EBF5] pl-14 pr-4 lg:px-8 flex items-center justify-between">
          <div className="text-sm font-semibold text-jpdark shrink-0">Student Portal</div>
          <div className="text-xs text-jpmuted truncate max-w-[140px] sm:max-w-[220px] lg:max-w-none">{user.email}</div>
        </header>
        <main className="flex-1 p-6 sm:p-8">{children}</main>
      </div>
    </div>
  );
}
