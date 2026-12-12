import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { MfaChallengeForm, MfaEnrolForm } from '@/components/auth/MfaForms';
export const metadata: Metadata = { title: 'Multi-factor authentication', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';
function safeNext(v?: string) { return v && v.startsWith('/') && !v.startsWith('//') && !/[\\\s]/.test(v) ? v : '/student/dashboard'; }
export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?redirect=${encodeURIComponent(next)}`);
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel === 'aal2') redirect(next);
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const factor = factors?.totp?.find((f) => f.status === 'verified');
  return <main className="mx-auto max-w-md px-4 py-16"><h1 className="mb-2 text-2xl font-extrabold">Multi-factor authentication</h1>
    <p className="mb-6 text-sm text-slate-600">{factor ? 'Enter your authenticator code to continue.' : 'Set up an authenticator app to continue.'}</p>
    {factor ? <MfaChallengeForm factorId={factor.id} next={next} /> : <MfaEnrolForm next={next} />}
  </main>;
}
