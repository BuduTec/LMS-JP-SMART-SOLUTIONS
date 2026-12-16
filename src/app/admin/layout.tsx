import type { Metadata } from 'next';
import { AdminSidebar } from '@/components/layout/AdminSidebar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { mfaRequiredForRole } from '@/lib/security';

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login?redirect=/admin/dashboard');
  }

  // Role comes ONLY from the profiles table, never from the email address.
  // No profile row, or a non-admin role, means no admin access (fail closed).
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, full_name, is_active')
    .eq('id', user.id)
    .single();

  if (
    !profile ||
    profile.is_active === false ||
    (profile.role !== 'admin' && profile.role !== 'super_admin')
  ) {
    redirect('/student/dashboard');
  }
  // Defence in depth: middleware gates /admin on AAL2, but the layout must
  // not render service-role-backed admin pages for an aal1 session if the
  // middleware matcher/gate ever changes.
  if (mfaRequiredForRole(profile.role)) {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.currentLevel !== 'aal2') {
      redirect('/mfa?next=/admin/dashboard');
    }
  }
  const role = profile.role;
  const displayName = profile?.full_name || user.email || 'Admin';

  return (
    <div className="min-h-screen flex bg-slate-50">
      <AdminSidebar role={role} />
      <div className="flex-1 flex flex-col overflow-x-hidden min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 pl-16 pr-4 lg:px-8 flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-sm font-bold text-jpdark shrink-0">Administration Hub</span>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-jpblue border border-blue-200 shrink-0">
              {role.toUpperCase()}
            </span>
          </div>
          <div className="flex items-center gap-4">
            <Link
              href="/student/dashboard"
              className="text-xs font-semibold text-jpblue hover:underline inline-flex items-center gap-1 min-h-[44px] px-2 shrink-0"
            >
              <span className="hidden sm:inline">Student View</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
            <div className="text-xs text-jpmuted font-medium hidden md:block truncate">{displayName}</div>
          </div>
        </header>
        <main className="flex-1 min-w-0 p-4 sm:p-8">{children}</main>
      </div>
    </div>
  );
}
