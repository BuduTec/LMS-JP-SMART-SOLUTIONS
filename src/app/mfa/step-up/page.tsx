import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { StepUpForm } from '@/components/auth/MfaForms';
export const metadata: Metadata = { title: 'Verify your identity', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';
export default async function StepUpPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const raw = (await searchParams).next;
  const next = raw && raw.startsWith('/') && !raw.startsWith('//') && !/[\\\s]/.test(raw) ? raw : '/admin/dashboard';
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  return <main className="mx-auto max-w-md px-4 py-16"><h1 className="mb-2 text-2xl font-extrabold">Verify your identity</h1>
  <p className="mb-6 text-sm text-slate-600">Sensitive actions need fresh verification, valid for 10 minutes.</p><StepUpForm next={next} /></main>;
}
