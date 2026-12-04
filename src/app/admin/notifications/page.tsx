import React from 'react';
import Link from 'next/link';
import { createAdminClient } from '@/lib/supabase/server';
import { Bell } from 'lucide-react';

/**
 * Admin notification centre (Academy 2.0 Phase 3, plan §F.3).
 * Read-only view of outbound in-app notifications: who received what,
 * when, and where it links. Read via the admin client — admins do not
 * receive student notifications here, they see what the platform sent.
 * (Email delivery status lives in email_logs, which does not exist in
 * this slice — no Resend wiring yet.)
 */
export default async function AdminNotificationsPage() {
  const adminSupabase = await createAdminClient();
  const { data: notificationsData } = await adminSupabase
    .from('notifications')
    .select('id, user_id, title, body, link, is_read, created_at')
    .order('created_at', { ascending: false })
    .limit(200);
  const notifications = notificationsData || [];

  let names: Record<string, string> = {};
  const userIds = [...new Set(notifications.map((n: any) => n.user_id))];
  if (userIds.length > 0) {
    const { data: profiles } = await adminSupabase
      .from('profiles')
      .select('id, full_name, email, role')
      .in('id', userIds);
    for (const p of profiles || []) {
      names[p.id] = `${p.full_name || p.email || 'User'} (${p.role})`;
    }
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Notification Centre</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Every in-app notification the platform has sent — who received it, what it said, and where it links.
          Newest first.
        </p>
      </div>

      {notifications.length === 0 ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-slate-200">
          <Bell className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">No notifications sent yet</h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto">
            Announcements, community posts, replies and reports create notifications here as they happen.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {notifications.map((n: any) => (
            <div
              key={n.id}
              className={`card-jp p-5 border flex items-start justify-between gap-4 ${
                n.is_read ? 'border-slate-200 bg-white' : 'border-blue-200 bg-blue-50/40'
              }`}
            >
              <div className="flex items-start gap-3.5 min-w-0">
                <div
                  className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                    n.is_read ? 'bg-slate-100 text-slate-500' : 'bg-jpblue-50 text-jpblue'
                  }`}
                >
                  <Bell className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-bold text-sm text-jpdark">{n.title}</h3>
                  <p className="text-xs text-jpmuted mt-1 leading-relaxed">{n.body}</p>
                  <p className="text-[11px] text-slate-400 mt-2">
                    To: {names[n.user_id] || n.user_id} · {new Date(n.created_at).toLocaleString()} ·{' '}
                    {n.is_read ? 'Read' : 'Unread'}
                  </p>
                </div>
              </div>
              {n.link && (
                <Link
                  href={n.link}
                  className="text-xs font-bold text-jpblue hover:underline shrink-0"
                >
                  Open
                </Link>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
