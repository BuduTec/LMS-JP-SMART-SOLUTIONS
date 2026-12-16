import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';

/**
 * Signed-in user + profile for the current request, memoised with React
 * cache() so the admin layout and the page under it share ONE
 * auth.getUser() round-trip and ONE profiles query instead of repeating
 * both sequentially on every admin navigation (a visible part of the
 * 4-10s admin skeleton). Callers keep their own redirect/role checks;
 * this only fetches.
 */
export const getCurrentAdmin = cache(async () => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { supabase, user: null, profile: null };
  }
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, full_name, is_active')
    .eq('id', user.id)
    .single();
  return { supabase, user, profile };
});
