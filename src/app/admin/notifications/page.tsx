import React from 'react';
import Link from 'next/link';
import { createAdminClient } from '@/lib/supabase/server';
import { Bell } from 'lucide-react';
import { sanitizeHref } from '@/lib/format';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface AdminNotificationsPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function AdminNotificationsPage({ searchParams }: AdminNotificationsPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const adminSupabase = await createAdminClient();
  const { data: notificationsData, count } = await adminSupabase
    .from('notifications')
    .select('id, user_id, title, body, link, is_read, created_at', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(from, from + PAGE_SIZE - 1);

  const notifications = notificationsData || [];
  const totalCount = count ?? notifications.length;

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
          <h3 className="text-base font-bold text-jpdark">
            {pageNum > 1 ? 'No notifications on this page' : 'No notifications sent yet'}
          </h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto">
            {pageNum > 1
              ? 'Return to an earlier page.'
              : 'Announcements, community posts, replies and reports create notifications here as they happen.'}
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
              {(() => {
                const safeLink = sanitizeHref(n.link);
                return safeLink ? (
                  <Link
                    href={safeLink}
                    className="text-xs font-bold text-jpblue hover:underline shrink-0"
                  >
                    Open
                  </Link>
                ) : null;
              })()}
            </div>
          ))}
        </div>
      )}

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/admin/notifications"
      />
    </div>
  );
}
