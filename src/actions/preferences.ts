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

  const supabase = await createClient();
  const { error } = await supabase.from('notification_preferences').upsert(
    {
      user_id: caller.userId,
      notify_on_reply: notifyOnReply,
      notify_on_announcement: notifyOnAnnouncement,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' }
  );
  if (error) return { error: error.message || 'Could not save your preferences.' };

  revalidatePath('/student/notifications');
  return { success: 'Notification preferences saved.' };
}
