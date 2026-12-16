import type { createAdminClient } from '@/lib/supabase/server';

type AdminClient = Awaited<ReturnType<typeof createAdminClient>>;

export interface EmailVerificationProfile {
  id: string;
  role?: string | null;
  email_verified?: boolean | null;
}

const STAFF_ROLES = new Set(['instructor', 'admin', 'super_admin']);

/**
 * Derive display email-verification from Supabase Auth, not only the
 * profiles.email_verified copy.
 *
 * profiles.email_verified is only set when a profile row is created through
 * the OAuth callback; accounts created/promoted any other way (including
 * the super_admin, whose Auth email is confirmed) keep `false` forever, so
 * the admin UI mislabelled them "Unverified". Auth's email_confirmed_at is
 * authoritative. This is display-only: no profile row is written.
 *
 * Lookups run only for staff-role profiles whose copy says unverified
 * (plus any profile when `includeStudents` is set, e.g. a single-record
 * page), in parallel. On an Auth lookup error the profile copy stands and
 * the failure is logged server-side.
 */
export async function resolveEmailVerified(
  adminSupabase: AdminClient,
  profiles: EmailVerificationProfile[],
  options?: { includeStudents?: boolean; knownVerifiedIds?: ReadonlySet<string> }
): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  const toCheck: EmailVerificationProfile[] = [];

  for (const profile of profiles) {
    if (profile.email_verified || options?.knownVerifiedIds?.has(profile.id)) {
      result.set(profile.id, true);
    } else if (options?.includeStudents || STAFF_ROLES.has(profile.role || '')) {
      toCheck.push(profile);
    } else {
      result.set(profile.id, false);
    }
  }

  await Promise.all(
    toCheck.map(async (profile) => {
      const { data, error } = await adminSupabase.auth.admin.getUserById(profile.id);
      if (error) {
        console.error(
          '[email-verification] auth lookup failed',
          profile.id,
          error.message
        );
        result.set(profile.id, false);
        return;
      }
      result.set(
        profile.id,
        Boolean(data?.user?.email_confirmed_at || data?.user?.confirmed_at)
      );
    })
  );

  return result;
}
