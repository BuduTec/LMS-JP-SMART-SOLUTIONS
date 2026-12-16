import React from 'react';
import Link from 'next/link';
import { createAdminClient } from '@/lib/supabase/server';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import { ContactReplyForm, ContactUpdateForm } from '@/components/admin/Item5Forms';
import { sanitizePostgrestSearch } from '@/lib/admin-ops-validation';
import { MIGRATION_HINT, isMissingSchemaError, isUuid } from '@/lib/item5-validation';

const PAGE_SIZE = 20;
const STATUSES = ['new', 'read', 'replied', 'archived'];

export default async function AdminContactMessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; status?: string; q?: string; id?: string }>;
}) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const from = (pageNum - 1) * PAGE_SIZE;
  const statusFilter = params.status && STATUSES.includes(params.status) ? params.status : '';
  const q = sanitizePostgrestSearch(params.q || '');

  let migrationMissing = false;
  let messages: any[] = [];
  let total = 0;
  let counts: Record<string, number> = {};
  let staff: { id: string; label: string }[] = [];
  let selected: any = null;

  try {
    const admin = await createAdminClient();
    let query = admin
      .from('contact_messages')
      .select('id, name, email, phone, course_interest, message, status, email_status, assigned_to, internal_note, reply_body, replied_at, created_at', { count: 'exact' })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (statusFilter) query = query.eq('status', statusFilter);
    // A search that sanitizes to empty (e.g. only delimiters) must match
    // nothing, not silently return the whole inbox.
    if (params.q && !q) query = query.eq('id', '00000000-0000-0000-0000-000000000000');
    else if (q) query = query.or(`name.ilike.%${q}%,email.ilike.%${q}%,message.ilike.%${q}%`);
    const { data, count, error } = await query;
    if (error) {
      if (isMissingSchemaError(error)) migrationMissing = true;
      else throw error;
    } else {
      messages = data || [];
      total = count ?? messages.length;
    }

    const countResults = await Promise.all(
      STATUSES.map((s) =>
        admin.from('contact_messages').select('id', { count: 'exact', head: true }).eq('status', s)
      )
    );
    STATUSES.forEach((s, i) => {
      counts[s] = countResults[i].count ?? 0;
    });

    const { data: staffRows } = await admin
      .from('profiles')
      .select('id, full_name, email, role')
      .in('role', ['admin', 'super_admin', 'instructor'])
      .eq('is_active', true)
      .order('full_name');
    staff = (staffRows || []).map((p: any) => ({
      id: p.id,
      label: `${p.full_name || p.email} (${p.role})`,
    }));

    if (params.id && isUuid(params.id)) {
      const { data } = await admin
        .from('contact_messages')
        .select('id, name, email, phone, course_interest, message, status, email_status, assigned_to, internal_note, reply_body, replied_at, created_at')
        .eq('id', params.id)
        .maybeSingle();
      selected = data;
    }
  } catch (err) {
    console.error('[admin/contact-messages] load failed:', err instanceof Error ? err.message : err);
  }

  const staffLabel = (id: string | null) => staff.find((s) => s.id === id)?.label || null;

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Contact Inbox</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Messages from the public contact form. Reply by email, assign an owner, keep an internal note.
          New: {counts.new ?? 0} · Read: {counts.read ?? 0} · Replied: {counts.replied ?? 0} · Archived: {counts.archived ?? 0}
        </p>
      </div>

      {migrationMissing && (
        <p className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-800">{MIGRATION_HINT}</p>
      )}

      <form method="get" className="flex flex-wrap gap-2">
        <input name="q" defaultValue={params.q || ''} placeholder="Search name, email or message…" className="flex-1 min-w-[200px] rounded-xl border border-slate-200 px-3 py-2.5 text-sm min-h-[44px] bg-white" />
        <select name="status" defaultValue={statusFilter} className="rounded-xl border border-slate-200 px-3 py-2.5 text-sm min-h-[44px] bg-white">
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <button type="submit" className="min-h-[44px] rounded-xl bg-jpblue px-4 py-2 text-sm font-bold text-white">Search</button>
      </form>

      {selected && (
        <section className="card-jp border-2 border-blue-200 bg-white p-5 space-y-4">
          <div>
            <h2 className="font-extrabold text-jpdark">{selected.name} — {selected.email}</h2>
            <p className="text-xs text-jpmuted mt-1">
              {new Date(selected.created_at).toLocaleString()} · Status: {selected.status} · Email alert: {selected.email_status}
              {selected.phone ? ` · Phone: ${selected.phone}` : ''}
              {selected.course_interest ? ` · Interest: ${selected.course_interest}` : ''}
              {staffLabel(selected.assigned_to) ? ` · Assigned: ${staffLabel(selected.assigned_to)}` : ''}
            </p>
          </div>
          <p className="text-sm text-jpdark whitespace-pre-wrap rounded-xl bg-slate-50 p-4">{selected.message}</p>
          {selected.reply_body && (
            <div>
              <h3 className="text-xs font-bold text-jpdark mb-1">Reply sent {selected.replied_at ? new Date(selected.replied_at).toLocaleString() : ''}</h3>
              <p className="text-sm whitespace-pre-wrap rounded-xl bg-emerald-50 p-4">{selected.reply_body}</p>
            </div>
          )}
          <ContactUpdateForm
            id={selected.id}
            status={selected.status}
            internalNote={selected.internal_note}
            assignedTo={selected.assigned_to}
            staff={staff}
          />
          <ContactReplyForm id={selected.id} alreadyReplied={selected.status === 'replied' || Boolean(selected.replied_at)} />
        </section>
      )}

      {messages.length === 0 ? (
        <div className="card-jp p-12 text-center border border-dashed border-slate-200 bg-white">
          <p className="text-sm font-bold text-jpdark">No contact messages{statusFilter || q ? ' match this filter' : ' yet'}</p>
          <p className="text-xs text-jpmuted mt-1">New enquiries from the contact form will appear here, newest first.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {messages.map((m: any) => (
            <Link
              key={m.id}
              href={`/admin/contact-messages?id=${m.id}`}
              className={`block card-jp p-5 border bg-white hover:border-blue-300 ${m.status === 'new' ? 'border-blue-300' : 'border-slate-200'}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-sm text-jpdark">{m.name} <span className="font-normal text-jpmuted">({m.email})</span></span>
                <span className="text-[11px] font-bold uppercase tracking-wide text-jpblue">{m.status}</span>
              </div>
              <p className="text-xs text-jpmuted mt-1 line-clamp-2">{m.message}</p>
              <p className="text-[11px] text-slate-400 mt-2">
                {new Date(m.created_at).toLocaleString()}
                {m.course_interest ? ` · ${m.course_interest}` : ''}
                {staffLabel(m.assigned_to) ? ` · Assigned: ${staffLabel(m.assigned_to)}` : ''}
              </p>
            </Link>
          ))}
        </div>
      )}

      <Pagination currentPage={pageNum} totalItems={total} pageSize={PAGE_SIZE} basePath="/admin/contact-messages" extraParams={{ status: statusFilter || undefined, q: params.q || undefined }} />
    </div>
  );
}
