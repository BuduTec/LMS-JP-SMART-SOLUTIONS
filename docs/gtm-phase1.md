# GTM / GA4 Phase 1 — implementation & go-live guide

Status: **code implemented, disabled by default.** No GTM/GA4 account or
container has been created, no container ID exists in code or env, and
nothing is deployed. Setting `NEXT_PUBLIC_GTM_ID` is the single switch,
and it must not be set in production until the blockers below clear.

Plan of record: GTM assessment, 14 Dec 2026 (public pages only,
consent-gated, JP-owned, no PII, purchase server-verified only).

## What the code does

| Piece | File | Behaviour |
|---|---|---|
| Guardrails | `src/lib/analytics.ts` | Validates the container ID (`GTM-` + 4–20 uppercase alphanumerics; anything else disables analytics), defines the public-route allowlist, allowlists event names (`page_view`, `view_item` only — `purchase` is rejected) and parameter keys with per-key value-shape validation, and gates every push on consent being ready. |
| Consent + loader | `src/components/analytics/GtmConsent.tsx` | Consent Mode v2 defaults all-denied (analytics, ads, functionality, personalization, security); **GTM script loads only after Accept**; Accept grants `analytics_storage` only (ad signals stay denied — no ads in Phase 1); Reject/ignore = no Google script at all; withdraw = delete GA cookies + reload so the container stops. |
| Mount point | `src/app/(public)/layout.tsx` | Rendered only in the public route group and only when the env var is set. Admin/instructor/student/checkout/auth/account layouts never include it. The public layout also wraps `/certificates/verify`, so the banner, loader, events and footer button are additionally gated on the route allowlist at runtime. |
| SPA boundary | `GtmConsent.tsx`, public header/footer, course page | Once GTM has loaded in a document, a plain click to any non-allowlisted route (login, checkout, student, admin, certificate verification, …) is forced to a full document navigation, so the loaded container and the Google-allowing CSP never enter a private page via Next.js SPA routing. Login/checkout links are also `prefetch={false}` so those routes are not prefetched into a GTM-loaded document. Back/forward and same-layout navigation into a non-public page reload to a clean document. |
| Events | `GtmConsent.tsx`, `src/components/analytics/AnalyticsEvent.tsx` | `page_view` (pathname only, plus sanitised `page_location`/`page_referrer` — no query strings) on public routes incl. SPA navigation; `view_item` (course slug, price, currency) on publicly visible (published/coming-soon) course detail pages. Nothing is pushed before consent is ready (defaults → update → load), so no event is queued ahead of the consent entries or replayed after a later acceptance; a visitor who accepts on a course page still gets that page's `view_item`, after its `page_view`. |
| CSP | `src/lib/supabase/middleware.ts` | `www.googletagmanager.com` (script) and the Google Analytics beacon hosts (connect, apex and wildcard forms) added **only** when enabled **and** the route is a public analytics route. No advertising hosts. Maintenance and course-404 rewrites and staff previews of unpublished courses get the non-Google policy even though their URL is allowlisted. All other document responses keep the pre-GTM policy. |
| Privacy copy | `src/app/(public)/privacy/page.tsx` | Draft "Cookies & Analytics" section, rendered only when enabled. **Needs Jesse's approval before go-live**, including updating the policy effective date. |
| Withdrawal | `src/components/analytics/CookieSettingsButton.tsx` | Footer "Cookie Settings" reopens the banner on allowlisted public pages (only when enabled). |
| Env | `.env.example` | `NEXT_PUBLIC_GTM_ID=` empty = fully disabled. Changing it requires a redeploy (build-time inlining). |

Public allowlist: `/`, `/about`, `/courses`, `/courses/<slug>`, `/faq`,
`/contact`, `/privacy`, `/terms`, `/refunds`. Course slugs must match
`[A-Za-z0-9]+([-_][A-Za-z0-9]+)*`; a slug outside that shape fails
closed (no banner, no GTM, no Google CSP hosts on that page). Excluded
by omission: admin, instructor, student, checkout, account, MFA, auth,
staff entry, API, and `/certificates/verify/<number>` (certificate
numbers in URLs).

Consent choice is stored in the `__Host-jp_cookie_consent` cookie
(`granted`/`denied`, 180 days, SameSite=Lax, Secure, host-only — the
`__Host-` prefix means a sibling subdomain cannot plant a `granted`
choice for this host) so the server can honour the same choice later
(see purchase design).

Known limits, by design: staff who accept consent on public pages are
counted like any visitor (only unpublished-course previews are
excluded); query-string-only navigation (e.g. course search) does not
fire a new `page_view`; a free/unpriced course fires no `view_item`;
`view_item` value prefers the NGN price when both currencies exist.

## Container setup (when approved — not done yet)

1. Create GTM + GA4 under **jpsmartsolutionsng@gmail.com** (JP-owned);
   Jesse Ekwe owner, Emmanuel editor; publish rights named people only,
   2FA everywhere. One container for the Academy, separate from the main
   website and blog. GTM publish rights = code execution on public
   pages: no custom HTML tags without audit, name every version.
2. In GTM: one GA4 configuration tag with **"Send a page view event
   when this configuration loads" OFF** (the app pushes `page_view`
   itself, including SPA route changes), triggered by the `page_view`
   custom event. Add a GA4 event tag for `view_item` mapping
   `item_id`, `value`, `currency` from dataLayer variables.
3. On **both** tags, map `page_location` and `page_referrer` from the
   dataLayer variables of the same names. Without this, GA4 collects
   the full URL (query string included — course search text, campaign
   parameters, anything a visitor pastes into a link) and the full
   referrer (which may be a student/admin path) automatically,
   whatever the dataLayer contains.
4. In GA4, turn **Enhanced Measurement OFF entirely** for the web
   stream. Its automatic page views, site-search (`q` parameter),
   outbound-click, form-interaction and history-change events would
   each bypass the app's event/parameter allowlists and the privacy
   copy. Re-enabling any of them is a new privacy decision.
5. Enable Consent Mode checks on every tag (require
   `analytics_storage`); the app already defaults denied and only loads
   GTM after Accept, so this is defence in depth inside the container.
6. GA4 settings: disable Google Signals and ads personalisation
   (Phase 1 is analytics only), consider disabling granular
   location/device data collection, set data retention deliberately,
   and confirm the measurement ID belongs to the JP property.
7. Set `NEXT_PUBLIC_GTM_ID=GTM-…` in Vercel (preview first), redeploy,
   run the verification checklist, then production.

## Purchase event — server-verified design (NOT implemented)

`purchase` must never fire from the browser: a Paystack success
callback can be spoofed, replayed, or fired for an underpayment, and
checkout pages never load GTM anyway. The client guardrails reject the
event name outright. Design for when it is built:

1. **Trigger:** the existing Paystack webhook / verification path,
   after signature verification and the amount ≥ price check
   (PR #43 logic) and successful enrolment creation. That is the only
   moment a sale is known to be real.
2. **Transport:** server-side GA4 Measurement Protocol from the webhook
   handler (API secret in server env, never `NEXT_PUBLIC_`), or an
   `analytics_outbox` table written in the same transaction as the
   enrolment and drained by a worker. The outbox is preferred: webhook
   retries and GA outages cannot lose the event. Note Measurement
   Protocol has no idempotency key, so a worker retry after an
   ambiguous timeout can still duplicate; rely on the unique
   `transaction_id` below and reconcile (point 6).
3. **Deduplication:** unique constraint on the internal payment UUID;
   `transaction_id` = that UUID. Never the Paystack reference (it can
   be used to look up the payer) and never email/name/phone.
4. **Parameters:** `value` (verified amount, major units), `currency`,
   `item_id` (course slug). `discount_code` only if codes are generic
   campaign codes — never a personalised code. Nothing else. No
   enhanced conversions / hashed PII in Phase 1.
5. **Consent:** read the `__Host-jp_cookie_consent` cookie at checkout
   start and store the choice on the payment record; send the purchase
   event only if `granted`, with the Measurement Protocol consent
   fields set accordingly (analytics granted, ad signals denied).
   Client ID: capture the GA `_ga` cookie value at checkout start
   (public pages set it after consent) and store it with the payment;
   capture the session ID from the `_ga_<measurement-id>` cookie too
   if the event is to join the same GA session — the client ID alone
   starts a new session. Both are identifiers: store only with
   consent, only for this purpose, and delete with the payment
   record's retention. If consent or client ID is absent, skip the
   event — an unattributed sale in GA4 is acceptable; a
   non-consented one is not.
6. **Reconciliation:** GA4 purchases must reconcile against Paystack
   settlements and enrolment records in the go-live test; a mismatch
   blocks relying on GA4 for ad optimisation (Phase 2).

`begin_checkout`, `generate_lead`, `sign_up`/`login` from the original
event plan are likewise not wired in this patch: checkout/auth pages
load no GTM by design, so those events need the same server-side or
post-redirect treatment and are deferred with purchase.

## Verification checklist (preview, before production env)

- [ ] Env unset: no banner, no `googletagmanager.com` request, CSP
      header unchanged on every route.
- [ ] Env set, fresh visitor: banner shows on public pages only —
      including NOT on `/certificates/verify` or a draft-course staff
      preview; before choosing, zero requests to Google and no `_ga`
      cookie.
- [ ] Reject: no Google requests, no analytics cookies; banner does
      not reappear on later visits; footer Cookie Settings reopens it.
- [ ] Accept on a course page: `gtm.js` loads, GA4 DebugView shows
      `page_view` then `view_item` for that page; returning visitor
      (consent already granted) shows the same order, with the consent
      defaults/update ahead of both events in the dataLayer.
- [ ] Accept, then SPA-navigate between public pages: one `page_view`
      per route; re-accepting from Cookie Settings on the same page
      does not double-count it.
- [ ] Visit a public page with a query string containing an email-like
      value and via a private-page referrer: GA collect payloads show
      `dl` without the query string and no private path in `dr`; no
      site-search or form events appear (Enhanced Measurement off).
- [ ] After Accept, click Log In / Enrol Now / certificate
      verification: full page load, and the destination document has
      no GTM script, no Google CSP hosts and no banner. Signed-in
      student/admin/checkout/auth pages likewise.
- [ ] Withdraw consent after accepting: page reloads, GTM gone, and
      `_ga`/`_ga_<id>` cookies are deleted.
- [ ] Turnstile, Paystack checkout, YouTube player, Google sign-in
      still work; browser console shows no CSP violations on public
      or private pages.
- [ ] Privacy page shows the cookie section; footer link works;
      Jesse has approved the copy and the effective date is updated.

## Blockers before production

1. Jesse approves Phase 1 + privacy/cookie copy; JP-owned GTM/GA4
   accounts created (owner/editor per above), container configured
   per steps 2–6 above (page_location/page_referrer mapping and
   Enhanced Measurement off are load-bearing for the privacy copy).
2. Live Paystack keys + webhook + small real payment test (existing
   queue — remarketing/analytics before live money wastes the pool).
3. Jesse's final NGN pricing + USD checkout route decision (purchase
   values are ambiguous until then).
4. Homepage overclaim fix (existing open item).
