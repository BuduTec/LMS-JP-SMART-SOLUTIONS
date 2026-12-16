import React from 'react';
import { createAdminClient } from '@/lib/supabase/server';
import { BroadcastDraftForm, BroadcastRowActions } from '@/components/admin/Item5Forms';
import { MIGRATION_HINT, isMissingSchemaError } from '@/lib/item5-validation';

// Admin + service-role + live counts: never prerender at build time
// (this page has no searchParams to opt it into dynamic rendering).
export const dynamic = 'force-dynamic';

export default async function AdminBroadcastsPage() {
  let migrationMissing = false;
  let drafts: any[] = [];
  let courses: { id: string; title: string }[] = [];
  let optedInCount: number | null = null;

  try {
    const admin = await createAdminClient();
    const [{ data: draftRows, error: draftError }, { data: courseRows }, optIn] = await Promise.all([
      admin
        .from('email_broadcasts')
        .select('id, subject, body_text, segment_type, segment_course_id, status, recipient_count, test_recipient, test_sent_at, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      admin.from('courses').select('id, title').order('title'),
      admin
        .from('notification_preferences')
        .select('user_id', { count: 'exact', head: true })
        .eq('email_broadcast_opt_in', true),
    ]);
    if (draftError) {
      if (isMissingSchemaError(draftError)) migrationMissing = true;
      else throw draftError;
    } else {
      drafts = draftRows || [];
    }
    courses = (courseRows || []).map((c: any) => ({ id: c.id, title: c.title }));
    if (!optIn.error) optedInCount = optIn.count ?? 0;
    else if (isMissingSchemaError(optIn.error)) migrationMissing = true;
  } catch (err) {
    console.error('[admin/broadcasts] load failed:', err instanceof Error ? err.message : err);
  }

  const courseTitle = (id: string | null) => courses.find((c) => c.id === id)?.title || null;

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Email Broadcast</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Drafts and test sends only. Live sending is disabled in code until opt-in proof, a working
          unsubscribe link, provider limits and founder approval are in place.
          {optedInCount !== null && <> Accounts with broadcast opt-in ticked: <strong>{optedInCount}</strong> (segments count only active students among them; default is off, nobody is opted in automatically).</>}
        </p>
      </div>

      {migrationMissing && (
        <p className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-800">{MIGRATION_HINT}</p>
      )}

      <section className="card-jp border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="font-extrabold text-jpdark">New draft</h2>
        <p className="text-xs text-jpmuted">
          Segments count only active students who explicitly opted in under Notification Preferences.
          Saving a draft sends nothing; the recipient count is a snapshot you can re-check with a test send.
        </p>
        <BroadcastDraftForm courses={courses} />
      </section>

      <section className="space-y-3">
        <h2 className="font-extrabold text-jpdark">Drafts &amp; tests</h2>
        {drafts.length === 0 ? (
          <div className="card-jp p-10 text-center border border-dashed border-slate-200 bg-white">
            <p className="text-sm font-bold text-jpdark">No broadcast drafts yet</p>
          </div>
        ) : (
          drafts.map((d: any) => (
            <article key={d.id} className="card-jp border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-bold text-jpdark">{d.subject}</h3>
                <span className="text-[11px] font-bold uppercase tracking-wide text-jpblue">{d.status}</span>
              </div>
              <p className="text-xs text-jpmuted whitespace-pre-wrap line-clamp-4">{d.body_text}</p>
              <p className="text-[11px] text-slate-400">
                {new Date(d.created_at).toLocaleString()} · Segment: {d.segment_type}
                {courseTitle(d.segment_course_id) ? ` (${courseTitle(d.segment_course_id)})` : ''} · Opted-in recipients at last count: {d.recipient_count}
                {d.test_sent_at ? ` · Test sent to ${d.test_recipient} at ${new Date(d.test_sent_at).toLocaleString()}` : ''}
              </p>
              <BroadcastRowActions id={d.id} />
            </article>
          ))
        )}
      </section>
    </div>
  );
}
