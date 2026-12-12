import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { revokeOtherSessions, revokeSession } from '@/actions/mfa';
import { UnenrollForm } from '@/components/auth/MfaForms';
import { Button } from '@/components/ui/button';
export const metadata: Metadata = { title: 'Account security', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';
export default async function SecurityPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  const [{ data: aal }, { data: factors }] = await Promise.all([
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(), supabase.auth.mfa.listFactors(),
  ]);
  let sessions: Array<Record<string, unknown>> = [];
  try {
    const admin = await createAdminClient();
    const { data } = await admin.from('app_sessions' as never).select('id_hash,ip_address,user_agent,created_at,last_seen_at,expires_at,revoked_at,remember_me').eq('user_id', user.id).order('last_seen_at', { ascending: false }).limit(20);
    sessions = (data || []) as unknown as Array<Record<string, unknown>>;
  } catch { sessions = []; }
  return <main className="mx-auto max-w-3xl px-4 py-12 space-y-8">
    <div><h1 className="text-3xl font-extrabold">Account security</h1><p className="text-sm text-slate-600">Assurance level: {aal?.currentLevel || 'aal1'} · MFA next level: {aal?.nextLevel || 'aal1'}</p></div>
    <section className="space-y-3"><h2 className="text-xl font-bold">Authenticator factors</h2>
      {(factors?.totp || []).length ? factors!.totp.map((f) => <div key={f.id} className="flex items-center justify-between border rounded-xl p-4"><span>{f.friendly_name || 'Authenticator'} · {f.status}</span>{f.status === 'verified' && <UnenrollForm factorId={f.id} />}</div>) : <p>No authenticator enrolled.</p>}
      <Link className="text-jpblue font-semibold" href="/mfa?next=/account/security">Set up / verify MFA</Link> · <Link className="text-jpblue font-semibold" href="/mfa/step-up?next=/account/security">Step-up verify</Link>
    </section>
    <section className="space-y-3"><h2 className="text-xl font-bold">Devices / sessions</h2>
      {sessions.length ? sessions.map((s) => <div key={String(s.id_hash)} className="border rounded-xl p-4 text-sm space-y-1">
        <p className="break-all">{String(s.user_agent || 'Unknown device')}</p>
        <p>IP: {String(s.ip_address || 'unknown')} · Last seen: {String(s.last_seen_at)} · Expires: {String(s.expires_at)}{s.revoked_at ? ` · Revoked: ${String(s.revoked_at)}` : ''}</p>
        {!s.revoked_at && <form action={revokeSession}><input type="hidden" name="idHash" value={String(s.id_hash)} /><Button variant="outline" type="submit">Revoke this session</Button></form>}
      </div>) : <p>Session registry has no rows yet (migration may not be applied, or this is a legacy session).</p>}
      <form action={revokeOtherSessions}><Button type="submit">Sign out other devices</Button></form>
    </section>
  </main>;
}
