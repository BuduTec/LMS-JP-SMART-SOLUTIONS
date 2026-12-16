/**
 * GTM / GA4 Phase 1 — shared analytics guardrails (14 Dec 2026 plan).
 *
 * Rules enforced here, in one place, for both server (CSP, layout gating)
 * and client (consent banner, dataLayer pushes):
 *
 * 1. Env-gated: analytics exist only when NEXT_PUBLIC_GTM_ID is set to a
 *    well-formed container ID. No ID is hard-coded or invented anywhere;
 *    absent/invalid env = no banner, no script, no CSP allowances.
 * 2. Public pages only: an explicit allowlist. Admin, instructor,
 *    student, checkout, auth, account, MFA, staff-entry, API and
 *    certificate-verification routes can never load GTM — the component
 *    is mounted only in the (public) route-group layout, and this
 *    allowlist is checked again at runtime and in the CSP builder.
 *    Note the (public) layout also wraps /certificates/verify, so the
 *    runtime allowlist check (not the layout) is what keeps the banner
 *    and the container off those pages.
 * 3. No PII in the dataLayer: only two event names may ever be pushed
 *    (`page_view`, `view_item` — notably NOT `purchase`), and parameters
 *    pass a per-key allowlist with value-shape validation. Names,
 *    emails, phone numbers, passwords, Paystack references and
 *    free-text form content have no key to travel under.
 * 4. Consent-ordered: nothing is pushed until GtmConsent has pushed the
 *    all-denied Consent Mode defaults, then the granted update, then
 *    started the GTM load, and only then marked consent ready here.
 *    Child components (AnalyticsEvent) mount before GtmConsent's effect
 *    runs, so without this gate a returning visitor's `view_item` would
 *    be queued in the dataLayer *before* the consent entries.
 * 5. `purchase` is deliberately NOT implemented client-side. It may only
 *    fire from a server-verified Paystack payment (see
 *    docs/gtm-phase1.md) — never from a browser success callback.
 */

/**
 * Consent choice cookie. Readable by the client (set by the banner)
 * and by the server later, so a future server-verified purchase event
 * can honour the same choice. Values: 'granted' | 'denied'.
 *
 * The `__Host-` prefix is load-bearing: browsers only accept such a
 * cookie when it is Secure, Path=/ and host-only (no Domain attribute),
 * so a sibling subdomain cannot plant a `granted` choice for this host
 * (cookie tossing) and silently switch analytics on. It must therefore
 * always be written with `Secure` — including on http://localhost,
 * which browsers treat as a secure context. Phase 1 has never shipped,
 * so there are no existing choices under a previous name to migrate.
 */
export const CONSENT_COOKIE = '__Host-jp_cookie_consent';

/** 180 days, matching the privacy/cookie copy. */
export const CONSENT_MAX_AGE_SECONDS = 60 * 60 * 24 * 180;

/** Dispatched on window once consent defaults + update + GTM load have
 *  happened, so queued-on-mount events (view_item) may fire. */
export const CONSENT_GRANTED_EVENT = 'jp:analytics-consent-granted';

// Bounded length and a strict charset: the env value is interpolated
// into a script URL, so anything outside GTM-<uppercase alphanumerics>
// (quotes, slashes, whitespace, another host, an over-long string) must
// fail closed and disable analytics entirely.
const GTM_ID_PATTERN = /^GTM-[A-Z0-9]{4,20}$/;

/**
 * The configured GTM container ID, or null when analytics are disabled.
 * NEXT_PUBLIC_ values are inlined at build time, so changing the ID
 * requires a redeploy — by design, it cannot be swapped at runtime.
 */
export function getGtmId(): string | null {
  const raw = process.env.NEXT_PUBLIC_GTM_ID?.trim();
  if (!raw || !GTM_ID_PATTERN.test(raw)) return null;
  return raw;
}

export function isAnalyticsEnabled(): boolean {
  return getGtmId() !== null;
}

/**
 * Public marketing routes where GTM may load. Everything else — notably
 * /admin, /instructor, /student, /checkout, /account, /mfa, auth pages,
 * the staff entry, /api and /certificates/verify (certificate numbers
 * in the URL) — is excluded by omission.
 */
const PUBLIC_ANALYTICS_PATHS = new Set([
  '/',
  '/about',
  '/courses',
  '/faq',
  '/contact',
  '/privacy',
  '/terms',
  '/refunds',
]);

// Course slugs are unconstrained TEXT in the database, so the segment
// shape is enforced here: a slug containing '@', '%2F', '..' or other
// encoded/free-form content fails closed (no analytics on that page)
// rather than travelling into the dataLayer or widening the CSP.
const COURSE_SLUG_PATTERN = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/;

export function isPublicAnalyticsPath(pathname: string): boolean {
  if (PUBLIC_ANALYTICS_PATHS.has(pathname)) return true;
  // Course detail pages: /courses/<slug> (single segment only).
  const match = pathname.match(/^\/courses\/([^/]+)$/);
  return match !== null && COURSE_SLUG_PATTERN.test(match[1]);
}

/** The stored consent choice, or null if the visitor has not chosen. */
export function readConsentChoice(): 'granted' | 'denied' | null {
  if (typeof document === 'undefined') return null;
  const row = document.cookie
    .split('; ')
    .find((entry) => entry.startsWith(`${CONSENT_COOKIE}=`));
  const value = row?.slice(CONSENT_COOKIE.length + 1);
  return value === 'granted' || value === 'denied' ? value : null;
}

// Module-level (per-document) consent-ready flag. Set only by
// GtmConsent after defaults -> update -> load; cleared on withdrawal.
// Survives component remounts within the same document, which is
// correct: the consent entries are already in that document's
// dataLayer. A full navigation to a private page (enforced by
// GtmConsent's click guard) starts a fresh document and flag.
let consentReady = false;

export function isAnalyticsConsentReady(): boolean {
  return consentReady;
}

export function markAnalyticsConsentGranted(): void {
  consentReady = true;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CONSENT_GRANTED_EVENT));
  }
}

export function clearAnalyticsConsent(): void {
  consentReady = false;
}

/**
 * Delete the cookies Google Analytics sets (_ga, _ga_<id>, _gid,
 * _gat*, _gcl_*, _gac_*). Reloading without GTM stops new collection
 * but leaves these identifiers on the device; withdrawal must remove
 * them. GA sets them on the registrable domain, so expiry is attempted
 * host-only and for each parent domain (browsers ignore attempts for
 * public suffixes and for domains we do not control).
 */
export function clearGoogleAnalyticsCookies(): void {
  if (typeof document === 'undefined') return;
  const names = document.cookie
    .split('; ')
    .map((row) => row.split('=')[0])
    .filter((name) => /^(_ga|_gid|_gat|_gcl_|_gac_)/.test(name));
  if (names.length === 0) return;
  const host = window.location.hostname;
  const labels = host.split('.');
  const domains: (string | null)[] = [null, host, `.${host}`];
  for (let i = 1; i < labels.length - 1; i += 1) {
    domains.push(`.${labels.slice(i).join('.')}`);
  }
  for (const name of names) {
    for (const domain of domains) {
      document.cookie =
        `${name}=; Path=/; Max-Age=0; SameSite=Lax; Secure` +
        (domain ? `; Domain=${domain}` : '');
    }
  }
}

/**
 * The only events Phase 1 may push. Adding an event here is a privacy
 * decision. `purchase`, `begin_checkout`, `generate_lead`, `sign_up`
 * and `login` are deliberately absent: checkout/auth pages load no GTM,
 * and purchase may only ever be server-verified (docs/gtm-phase1.md).
 */
const ALLOWED_EVENTS = new Set(['page_view', 'view_item']);

export type AnalyticsParams = Record<string, string | number | boolean>;

/**
 * The only parameter keys an analytics event may carry, each with a
 * value shape that cannot hold personal data. Keys that Phase 1 does
 * not use (form names, sign-in methods, discount codes — a code can be
 * personalised) are intentionally not allowlisted.
 */
function sanitizeParams(params: AnalyticsParams): AnalyticsParams {
  const clean: AnalyticsParams = {};
  for (const [key, value] of Object.entries(params)) {
    switch (key) {
      case 'page_path':
        // Allowlisted public pathname only — never a query string,
        // which can carry search text, emails or tokens.
        if (typeof value === 'string' && isPublicAnalyticsPath(value)) {
          clean[key] = value;
        }
        break;
      case 'page_location':
      case 'page_referrer': {
        // GA4 otherwise collects the full URL (query string included)
        // and the full referrer (which may be a student/admin path)
        // automatically. The container maps these sanitised values
        // over the defaults; reconstruct origin + public pathname and
        // drop everything else. Empty referrer is allowed.
        if (typeof value !== 'string') break;
        if (key === 'page_referrer') {
          // Default to empty: a dropped key would let GA4 fall back
          // to the automatic referrer, which may be a private path.
          clean[key] = '';
          if (value === '') break;
        }
        try {
          const url = new URL(value);
          if (
            (url.protocol === 'https:' || url.protocol === 'http:') &&
            !url.username &&
            !url.password &&
            isPublicAnalyticsPath(url.pathname)
          ) {
            clean[key] = `${url.origin}${url.pathname}`;
          }
        } catch {
          // Not a URL — drop it.
        }
        break;
      }
      case 'item_id': // course slug (public)
        if (typeof value === 'string' && COURSE_SLUG_PATTERN.test(value)) {
          clean[key] = value;
        }
        break;
      case 'value': // price in major units (e.g. 225000 NGN, 150 USD)
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          clean[key] = value;
        }
        break;
      case 'currency':
        if (typeof value === 'string' && /^[A-Z]{3}$/.test(value)) {
          clean[key] = value;
        }
        break;
      default:
        break;
    }
  }
  return clean;
}

type DataLayerEntry = Record<string, unknown>;

declare global {
  interface Window {
    dataLayer?: DataLayerEntry[];
  }
}

/**
 * Push a PII-safe event to the dataLayer. No-ops on the server, when
 * analytics are disabled, on non-public routes, for non-allowlisted
 * events, and — critically — before consent is ready, so no event can
 * be queued ahead of the Consent Mode defaults or replayed into GTM
 * after a later acceptance.
 */
export function pushAnalyticsEvent(event: string, params: AnalyticsParams = {}): void {
  if (typeof window === 'undefined') return;
  if (!isAnalyticsEnabled()) return;
  if (!ALLOWED_EVENTS.has(event)) return;
  if (!consentReady) return;
  if (!isPublicAnalyticsPath(window.location.pathname)) return;
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ event, ...sanitizeParams(params) });
}
