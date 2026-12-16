'use server';

import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { getCaller } from '@/lib/roles';

/**
 * Notification preferences (spec §5.3, minimal): two toggles on the
 * student Notification Centre, writing `notification_preferences`.
 * Defaults are true when no row exists; admin/security notices bypass
 * preferences (see src/lib/notifications.ts).
 */

type ActionState = { error?: string; success?: string } | null;

export async function updateNotificationPreferences(
  prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  const caller = await getCaller();
  if (!caller) return { error: 'Authentication required.' };

  const notifyOnReply = formData.get('notify_on_reply') === 'on';
  const notifyOnAnnouncement = formData.get('notify_on_announcement') === 'on';
  // Broadcast email is explicit opt-in, default off (Item 5). Absent
  // checkbox = opted out, including saves from an older cached form.
  const emailBroadcastOptIn = formData.get('email_broadcast_opt_in') === 'on';

  const supabase = await createClient();
  const { error } = await supabase.from('notification_preferences').upsert(
    {
      user_id: caller.userId,
      notify_on_reply: notifyOnReply,
      notify_on_announcement: notifyOnAnnouncement,
      email_broadcast_opt_in: emailBroadcastOptIn,
      email_broadcast_opted_at: emailBroadcastOptIn ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' }
  );
  if (error) {
    // Pre-migration DB (20261216000002 not applied): save the original
    // toggles so preferences never break, and say opt-in is unavailable.
    if (error.code === '42703' || error.code === 'PGRST204') {
      const { error: fallbackError } = await supabase.from('notification_preferences').upsert(
        {
          user_id: caller.userId,
          notify_on_reply: notifyOnReply,
          notify_on_announcement: notifyOnAnnouncement,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' }
      );
      if (fallbackError) return { error: 'Could not save your preferences.' };
      revalidatePath('/student/notifications');
      return { success: 'Notification preferences saved. Email broadcast opt-in is not available yet.' };
    }
    return { error: error.message || 'Could not save your preferences.' };
  }

  revalidatePath('/student/notifications');
  return { success: 'Notification preferences saved.' };
}
