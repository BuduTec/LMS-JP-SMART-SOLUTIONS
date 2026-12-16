'use client';

/**
 * GTM loader + cookie consent banner (Phase 1).
 *
 * Mounted ONLY by the (public) route-group layout, so it cannot exist
 * on admin/instructor/student/checkout/auth/account pages. That layout
 * also wraps /certificates/verify, so every behaviour here is
 * additionally gated on the public-route allowlist: no banner, no
 * script and no events on certificate-verification pages.
 *
 * Consent model (stricter than Consent Mode defaults alone):
 * - Google Consent Mode v2 defaults are pushed first: every storage
 *   signal denied (analytics, ads, functionality, personalization,
 *   security), ads data redacted.
 * - The GTM script itself is NOT loaded until the visitor accepts.
 *   Rejecting (or ignoring) the banner means no Google script, no
 *   analytics cookies, no network calls to Google at all.
 * - Accepting grants `analytics_storage` only. The ad signals
 *   (ad_storage, ad_user_data, ad_personalization) stay denied —
 *   Phase 1 runs no advertising tags; granting them is a separate
 *   Phase 2 decision with its own copy.
 * - Nothing reaches the dataLayer before consent is ready
 *   (defaults -> update -> load), enforced in src/lib/analytics.ts.
 * - Withdrawing consent after accepting deletes the GA cookies and
 *   reloads the page, because a loaded GTM container cannot be
 *   unloaded in place.
 * - Once GTM has loaded in a document, leaving for a non-public route
 *   is forced to a full document navigation. Without this, Next.js
 *   SPA navigation would carry the loaded container (and the public
 *   page's CSP, which allows Google hosts) into /login, /checkout,
 *   /student, /admin or /certificates/verify in the same document.
 *   The pathname-effect reload below cannot be relied on for that:
 *   navigating out of the (public) layout unmounts this component, so
 *   it may never observe the new pathname.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  CONSENT_COOKIE,
  CONSENT_MAX_AGE_SECONDS,
  clearAnalyticsConsent,
  clearGoogleAnalyticsCookies,
  getGtmId,
  isPublicAnalyticsPath,
  markAnalyticsConsentGranted,
  pushAnalyticsEvent,
  readConsentChoice,
} from '@/lib/analytics';

type ConsentChoice = 'granted' | 'denied';

export const OPEN_COOKIE_SETTINGS_EVENT = 'jp:open-cookie-settings';

// Per-document guards (module level, so a remount within the same
// document — e.g. SPA private -> public without a reload — cannot push
// a second all-denied default after the granted update, or append a
// second copy of the container script).
let defaultsPushed = false;
let gtmLoadStarted = false;

function writeConsentCookie(choice: ConsentChoice) {
  // Always Secure: required by the __Host- prefix (see analytics.ts).
  // http://localhost is a secure context, so local testing still works.
  document.cookie =
    `${CONSENT_COOKIE}=${choice}; Path=/; Max-Age=${CONSENT_MAX_AGE_SECONDS}` +
    '; SameSite=Lax; Secure';
}

function pushConsent(command: 'default' | 'update', analyticsGranted: boolean) {
  window.dataLayer = window.dataLayer || [];
  // gtag-style consent entries must be `arguments` objects for GTM to
  // recognise them; a plain array/object is ignored by Consent Mode.
  function gtag(..._args: unknown[]) {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer?.push(arguments as unknown as Record<string, unknown>);
  }
  gtag('consent', command, {
    analytics_storage: analyticsGranted ? 'granted' : 'denied',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    functionality_storage: 'denied',
    personalization_storage: 'denied',
    security_storage: 'denied',
    ...(command === 'default' ? { wait_for_update: 500 } : {}),
  });
  if (command === 'default') {
    gtag('set', 'ads_data_redaction', true);
    gtag('set', 'url_passthrough', false);
  }
}

export function GtmConsent() {
  const gtmId = getGtmId();
  const pathname = usePathname();
  const [bannerOpen, setBannerOpen] = useState(false);
  const [choice, setChoice] = useState<ConsentChoice | null>(null);
  const [initialized, setInitialized] = useState(false);
  const lastPageView = useRef<string | null>(null);
  const onPublicPath = pathname !== null && isPublicAnalyticsPath(pathname);

  const loadGtm = useCallback(() => {
    if (!gtmId || gtmLoadStarted) return;
    if (!isPublicAnalyticsPath(window.location.pathname)) return;
    gtmLoadStarted = true;
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(gtmId)}`;
    // Carry the per-request CSP nonce, same as the Paystack loader.
    // (The CSP also allowlists the GTM host on public routes, which
    // GTM needs for the gtag.js it loads in turn.)
    const nonce = document.documentElement.dataset.nonce;
    if (nonce) script.nonce = nonce;
    document.head.appendChild(script);
  }, [gtmId]);

  // Initialise consent state once per document. Defaults (all denied)
  // are pushed before anything else can reach the dataLayer; the
  // consent-ready gate in analytics.ts holds every event until the
  // granted update and the load below have happened.
  useEffect(() => {
    if (!gtmId) return;
    if (!defaultsPushed) {
      defaultsPushed = true;
      pushConsent('default', false);
      const stored = readConsentChoice();
      if (stored === 'granted') {
        pushConsent('update', true);
      }
    }
    setChoice(readConsentChoice());
    setInitialized(true);
  }, [gtmId]);

  // Footer "Cookie settings" reopens the banner so consent can be
  // changed or withdrawn at any time. The button itself is hidden on
  // non-allowlisted public-layout pages (certificate verification).
  useEffect(() => {
    if (!gtmId) return;
    const open = () => setBannerOpen(true);
    window.addEventListener(OPEN_COOKIE_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_COOKIE_SETTINGS_EVENT, open);
  }, [gtmId]);

  // Once GTM has loaded in this document, any departure to a
  // non-public route must be a full document navigation, so the
  // container and the Google-allowing CSP never enter a private page.
  // Plain left-clicks on same-origin links are intercepted in the
  // capture phase (before Next's Link handler); modified clicks open
  // a fresh document anyway and are left alone. Back/forward
  // (popstate) and same-layout navigation (certificate verification)
  // are caught by the reload checks.
  useEffect(() => {
    if (!gtmId) return;
    const onClick = (event: MouseEvent) => {
      if (!gtmLoadStarted) return;
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as Element | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) {
        return;
      }
      let url: URL;
      try {
        url = new URL(anchor.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (isPublicAnalyticsPath(url.pathname)) return;
      event.preventDefault();
      event.stopPropagation();
      window.location.assign(url.href);
    };
    const onPopState = () => {
      if (gtmLoadStarted && !isPublicAnalyticsPath(window.location.pathname)) {
        window.location.reload();
      }
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPopState);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPopState);
    };
  }, [gtmId]);

  // Banner auto-open, GTM load and page_view, driven by the current
  // route. This also covers landing on a non-allowlisted page first
  // (certificate verification) and then navigating to a public page:
  // the banner/load/page_view happen when the public page is reached,
  // not before. Pathname only in the event — query strings can carry
  // search text or tokens and are never sent; page_location and
  // page_referrer are sanitised the same way so the container can map
  // them over GA4's automatic full-URL collection.
  useEffect(() => {
    if (!gtmId || !initialized || !pathname) return;
    if (!isPublicAnalyticsPath(pathname)) {
      // Same-layout navigation into a non-public page with GTM already
      // loaded (certificate verification): reload to a clean document.
      if (gtmLoadStarted) window.location.reload();
      return;
    }
    if (choice === null) {
      setBannerOpen(true);
      return;
    }
    if (choice !== 'granted') return;
    loadGtm();
    if (lastPageView.current !== pathname) {
      lastPageView.current = pathname;
      // Mark ready before pushing so the gate in analytics.ts lets
      // this page_view through; listeners (view_item) defer to a
      // microtask, so page_view still lands first.
      markAnalyticsConsentGranted();
      pushAnalyticsEvent('page_view', {
        page_path: pathname,
        page_location: `${window.location.origin}${pathname}`,
        page_referrer: document.referrer,
      });
    } else {
      markAnalyticsConsentGranted();
    }
  }, [gtmId, initialized, choice, pathname, loadGtm]);

  if (!gtmId || !bannerOpen || !onPublicPath) return null;

  const accept = () => {
    const alreadyGranted = choice === 'granted';
    writeConsentCookie('granted');
    setChoice('granted');
    setBannerOpen(false);
    if (!alreadyGranted) {
      pushConsent('update', true);
    }
    loadGtm();
    // Record the page the visitor is on now that consent exists —
    // unless this is a re-accept from Cookie Settings on a page whose
    // page_view already fired, which must not double-count.
    if (pathname && isPublicAnalyticsPath(pathname)) {
      if (lastPageView.current !== pathname) {
        lastPageView.current = pathname;
        markAnalyticsConsentGranted();
        pushAnalyticsEvent('page_view', {
          page_path: pathname,
          page_location: `${window.location.origin}${pathname}`,
          page_referrer: document.referrer,
        });
      } else {
        markAnalyticsConsentGranted();
      }
    }
  };

  const reject = () => {
    const wasLoaded = gtmLoadStarted;
    writeConsentCookie('denied');
    setChoice('denied');
    setBannerOpen(false);
    clearAnalyticsConsent();
    // Remove GA identifiers already on the device, not just future
    // collection. (Also covers a fresh Reject after an earlier
    // acceptance in another session left _ga cookies behind.)
    clearGoogleAnalyticsCookies();
    pushConsent('update', false);
    // A loaded container cannot be unloaded; reload so GTM stops
    // applying from this point.
    if (wasLoaded) window.location.reload();
  };

  return (
    <div
      role="region"
      aria-label="Cookie consent"
      className="fixed inset-x-0 bottom-0 z-50 border-t border-slate-200 bg-white shadow-[0_-4px_24px_rgba(0,0,0,0.08)]"
    >
      <div className="container-jp flex flex-col gap-4 py-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-jpdark/80 leading-relaxed max-w-2xl">
          We use essential cookies to run the Academy. With your permission, we
          would also like to use analytics cookies (Google Analytics via Google
          Tag Manager) on our public pages to understand which courses people
          view. Google would receive your IP address and device/browser
          information. Analytics never runs on student, lesson, checkout,
          account, admin or certificate-verification pages, and we do not send
          your name, email or payment details to Google. See our{' '}
          <Link href="/privacy#cookies" className="underline font-semibold text-jpdark">
            Privacy Policy
          </Link>
          .
        </p>
        <div className="flex shrink-0 gap-3">
          <button
            type="button"
            onClick={reject}
            className="flex-1 sm:flex-none rounded-lg border border-jpdark px-5 py-2.5 text-sm font-semibold text-jpdark hover:bg-slate-100 transition-colors"
          >
            Reject
          </button>
          <button
            type="button"
            onClick={accept}
            className="flex-1 sm:flex-none rounded-lg border border-jpdark bg-jpdark px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 transition-opacity"
          >
            Accept
          </button>
        </div>
      </div>
    </div>
  );
}
