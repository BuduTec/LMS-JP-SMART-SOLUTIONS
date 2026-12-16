import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { Bell, ArrowRight, Trash2 } from 'lucide-react';
import { markNotificationRead, deleteNotification } from '@/actions/student';
import Link from 'next/link';
import { Notification } from '@/types';
import { NotificationPreferencesForm } from '@/components/student/NotificationPreferencesForm';
import { sanitizeHref } from '@/lib/format';
import { InlineActionButton } from '@/components/ui/ActionForm';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 20;

interface NotificationsPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function NotificationsPage({ searchParams }: NotificationsPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const { data: notificationsData, count } = await supabase
    .from('notifications')
    .select('*', { count: 'exact' })
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .range(from, from + PAGE_SIZE - 1);

  const notifications: Notification[] = (notificationsData as unknown as Notification[]) || [];
  const totalCount = count ?? notifications.length;

  // Current preferences (defaults true when no row exists).
  const { data: prefs } = await supabase
    .from('notification_preferences')
    .select('notify_on_reply, notify_on_announcement')
    .eq('user_id', user.id)
    .maybeSingle();

  const { data: broadcastPrefs } = await supabase
    .from('notification_preferences')
    .select('email_broadcast_opt_in')
    .eq('user_id', user.id)
    .maybeSingle();

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Notification Centre</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-1">
          Stay updated on your course progress, assessment releases, and academy announcements.
        </p>
      </div>

      <NotificationPreferencesForm
        notifyOnReply={prefs?.notify_on_reply ?? true}
        notifyOnAnnouncement={prefs?.notify_on_announcement ?? true}
        emailBroadcastOptIn={broadcastPrefs?.email_broadcast_opt_in ?? false}
      />

      <div className="space-y-3">
        {notifications.length > 0 ? (
          notifications.map((n) => {
            const safeLink = sanitizeHref(n.link);
            return (
              <div
                key={n.id}
                className={`card-jp p-5 border transition-colors flex items-start justify-between gap-4 ${
                  n.is_read
                    ? 'border-[#E1EBF5] bg-white'
                    : 'border-blue-200 bg-blue-50/40'
                }`}
              >
                <div className="flex items-start gap-3.5">
                  <div
                    className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                      n.is_read
                        ? 'bg-slate-100 text-slate-500'
                        : 'bg-jpblue-50 text-jpblue font-bold'
                    }`}
                  >
                    <Bell className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="font-bold text-sm text-jpdark">{n.title}</h3>
                    <p className="text-xs text-jpmuted mt-1 leading-relaxed">{n.body}</p>
                    <span className="text-[10px] text-slate-400 mt-2 block">
                      {new Date(n.created_at).toLocaleString()}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {safeLink && (
                    <Link
                      href={safeLink}
                      className="text-xs font-bold text-jpblue hover:underline flex items-center gap-1"
                    >
                      <span>View</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  )}
                  <InlineActionButton action={deleteNotification.bind(null, n.id)} successMessage="Notification deleted." className="text-[11px] font-semibold text-slate-500 hover:text-red-600 p-1 rounded-md" aria-label="Delete notification"><Trash2 className="h-3.5 w-3.5" /></InlineActionButton>
                  {!n.is_read && (
                    <InlineActionButton
                      action={markNotificationRead.bind(null, n.id)}
                      successMessage="Marked as read."
                      className="text-[11px] font-semibold text-slate-500 hover:text-jpblue p-1 rounded-md"
                    >
                      Mark as read
                    </InlineActionButton>
                  )}
                </div>
              </div>
            );
          })
        ) : (
          <div className="card-jp p-12 text-center space-y-3 border border-dashed border-[#D5E1ED]">
            <Bell className="h-8 w-8 text-jpmuted mx-auto" />
            <h3 className="text-sm font-bold text-jpdark">
              {pageNum > 1 ? 'No notifications on this page' : 'No notifications yet'}
            </h3>
            <p className="text-xs text-jpmuted max-w-sm mx-auto">
              {pageNum > 1
                ? 'Return to an earlier page.'
                : 'You are all caught up! Updates regarding your courses and assessments will appear here.'}
            </p>
          </div>
        )}
      </div>

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/student/notifications"
      />
    </div>
  );
}
