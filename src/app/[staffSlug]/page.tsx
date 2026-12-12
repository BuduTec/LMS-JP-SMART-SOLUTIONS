import type { Metadata } from 'next';
import React from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { isValidStaffEntrySlug } from '@/lib/staff-entry';
import { BrandLogo } from '@/components/BrandLogo';
import { StaffLoginForm } from '@/components/auth/StaffLoginForm';

export const dynamic = 'force-dynamic';

interface StaffEntryPageProps {
  params: Promise<{ staffSlug: string }>;
  searchParams: Promise<{ redirect?: string; disabled?: string }>;
}

function sanitizeStaffRedirect(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '';
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return '';
  if (/^\/(admin|instructor)(\/|$)/.test(trimmed)) {
    return trimmed;
  }
  return '';
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ staffSlug: string }>;
}): Promise<Metadata> {
  const { staffSlug } = await params;
  if (!isValidStaffEntrySlug(staffSlug)) {
    notFound();
  }
  return {
    title: 'Staff Sign In',
    robots: {
      index: false,
      follow: false,
    },
  };
}

export default async function StaffEntryPage({
  params,
  searchParams,
}: StaffEntryPageProps) {
  const { staffSlug } = await params;
  if (!isValidStaffEntrySlug(staffSlug)) {
    notFound();
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, is_active')
      .eq('id', user.id)
      .single();

    if (profile?.is_active !== false) {
      if (profile?.role === 'admin' || profile?.role === 'super_admin') {
        redirect('/admin/dashboard');
      }
      if (profile?.role === 'instructor') {
        redirect('/instructor/dashboard');
      }
      redirect('/student/dashboard');
    }
  }

  const resolvedSearch = await searchParams;
  const redirectTarget = sanitizeStaffRedirect(resolvedSearch.redirect);
  const disabledParam = resolvedSearch.disabled === '1';

  return (
    <div className="min-h-screen flex flex-col justify-center items-center py-12 px-4 sm:px-6 lg:px-8 bg-jplight/60 relative">
      <div className="absolute inset-0 hero-grid opacity-15 pointer-events-none" />
      <div className="mb-6 relative z-10 text-center">
        <Link href="/" className="inline-flex flex-col items-center gap-1.5 group">
          <BrandLogo className="h-12" />
          <div className="text-xs font-semibold text-jpblue uppercase tracking-wider">
            Engineering Academy
          </div>
        </Link>
      </div>
      <div className="w-full max-w-md relative z-10">
        <StaffLoginForm
          redirectTarget={redirectTarget || undefined}
          disabledParam={disabledParam}
        />
      </div>
      <div className="mt-8 text-center text-xs text-jpmuted relative z-10">
        &copy; {new Date().getFullYear()} JP SMART SOLUTIONS LTD. Port Harcourt, Nigeria.
      </div>
    </div>
  );
}
