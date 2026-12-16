'use client';

/**
 * Footer "Cookie settings" button — reopens the consent banner so a
 * visitor can change or withdraw consent at any time. Rendered only
 * when analytics are enabled (the footer checks the env server-side)
 * and only on allowlisted public routes: the public footer also
 * appears on /certificates/verify, where the banner must never open.
 */

import { usePathname } from 'next/navigation';
import { isPublicAnalyticsPath } from '@/lib/analytics';
import { OPEN_COOKIE_SETTINGS_EVENT } from './GtmConsent';

export function CookieSettingsButton() {
  const pathname = usePathname();
  if (!pathname || !isPublicAnalyticsPath(pathname)) return null;
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(OPEN_COOKIE_SETTINGS_EVENT))}
      className="hover:text-white transition-colors"
    >
      Cookie Settings
    </button>
  );
}
