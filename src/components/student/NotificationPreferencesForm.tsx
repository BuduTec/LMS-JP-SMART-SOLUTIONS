'use client';

import React, { useActionState } from 'react';
import { updateNotificationPreferences } from '@/actions/preferences';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { AlertCircle, CheckCircle2, Bell } from 'lucide-react';

type ActionState = { error?: string; success?: string } | null;

/**
 * Minimal notification preferences (spec §5.3): reply and announcement
 * toggles. Admin/security notices (reports, moderation) are platform
 * policy and are not affected by these toggles.
 */
export function NotificationPreferencesForm({
  notifyOnReply,
  notifyOnAnnouncement,
  emailBroadcastOptIn = false,
}: {
  notifyOnReply: boolean;
  notifyOnAnnouncement: boolean;
  emailBroadcastOptIn?: boolean;
}) {
  const [state, formAction, isPending] = useActionState(updateNotificationPreferences, null as ActionState);

  return (
    <Card className="border border-[#D5E1ED] bg-white">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-bold text-jpdark flex items-center gap-2">
          <Bell className="h-4 w-4 text-jpblue" />
          <span>Notification Preferences</span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-3">
          <label className="flex items-center gap-2 text-sm font-semibold text-jpdark cursor-pointer">
            <input
              type="checkbox"
              name="notify_on_reply"
              defaultChecked={notifyOnReply}
              className="h-4 w-4 accent-[#0B5FFF]"
            />
            <span>Notify me when someone replies to my discussions</span>
          </label>
          <label className="flex items-center gap-2 text-sm font-semibold text-jpdark cursor-pointer">
            <input
              type="checkbox"
              name="notify_on_announcement"
              defaultChecked={notifyOnAnnouncement}
              className="h-4 w-4 accent-[#0B5FFF]"
            />
            <span>Notify me about new Academy announcements</span>
          </label>
          <label className="flex items-center gap-2 text-sm font-semibold text-jpdark cursor-pointer">
            <input
              type="checkbox"
              name="email_broadcast_opt_in"
              defaultChecked={emailBroadcastOptIn}
              className="h-4 w-4 accent-[#0B5FFF]"
            />
            <span>Email me Academy news and course updates (optional, off by default)</span>
          </label>
          <p className="text-[11px] text-jpmuted">
            Important administrative and moderation notices are always sent, regardless of these settings.
            Broadcast emails only ever go to students who tick the box above; untick it any time to opt out.
          </p>
          {state?.error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{state.error}</span>
            </div>
          )}
          {state?.success && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{state.success}</span>
            </div>
          )}
          <Button type="submit" disabled={isPending} className="btn-primary text-xs py-2 px-5 font-bold">
            {isPending ? 'Saving…' : 'Save Preferences'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
