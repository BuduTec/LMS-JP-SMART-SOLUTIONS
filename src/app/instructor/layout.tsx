import type { Metadata } from 'next';
import { InstructorSidebar } from '@/components/layout/InstructorSidebar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { mfaRequiredForRole } from '@/lib/security';

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export default async function InstructorLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login?redirect=/instructor/dashboard');
  }

  // Role comes ONLY from the profiles table, never from the email address.
  // No profile row, or a non-instructor role, means no instructor access.
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, full_name, is_active')
    .eq('id', user.id)
    .single();

  if (
    !profile ||
    profile.is_active === false ||
    (profile.role !== 'instructor' &&
      profile.role !== 'admin' &&
      profile.role !== 'super_admin')
  ) {
    redirect('/student/dashboard');
  }
  // Defence in depth, parity with the admin layout: middleware gates
  // /instructor on is_active + AAL2, but the layout must not render
  // staff pages for a deactivated or aal1 session if that gate changes.
  if (mfaRequiredForRole(profile.role)) {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.currentLevel !== 'aal2') {
      redirect('/mfa?next=/instructor/dashboard');
    }
  }
  const displayName = profile?.full_name || user.email || 'Instructor';

  return (
    <div className="min-h-screen flex bg-jplight/50">
      <InstructorSidebar />
      <div className="flex-1 flex flex-col overflow-x-hidden min-w-0">
        <header className="h-16 bg-white border-b border-[#E1EBF5] pl-14 pr-4 lg:px-8 flex items-center justify-between gap-3">
          <div className="text-sm font-bold text-jpdark">Instructor Console</div>
          <div className="text-xs text-jpmuted font-medium truncate">{displayName}</div>
        </header>
        <main className="flex-1 min-w-0 p-4 sm:p-8">{children}</main>
      </div>
    </div>
  );
}
