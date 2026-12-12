# Batch 9b — Security operations

Operational companion to `.github/workflows/security.yml` and
`supabase/migrations/20261212000006_mfa_sessions_rls.sql`. Covers MFA
recovery/break-glass, the exact dashboard settings this batch assumes,
rollout order, and incident / access-review / backup routines.

Placeholders: `<academy-domain>` is the production Academy hostname,
`<staff-slug>` is the value of `STAFF_ENTRY_PATH`. Never write real
secrets, the staff slug, or TOTP seeds into this file or any ticket.

## What this batch does and does not do

- CI (`.github/workflows/security.yml`): typecheck/lint/build,
  `npm audit` failing on high/critical advisories outside a documented
  allowlist, Semgrep SAST, gitleaks over full history, dependency
  review on PRs (non-blocking until proven — see below).
- Migration `20261212000006`: `public.is_aal2()` helper and the
  `public.app_sessions` registry (SHA-256 of the session id only,
  own-row SELECT for users, all writes via service_role).
- It does **not** add restrictive aal2 RLS policies to existing
  tables. That is deliberate: a restrictive policy is ANDed with all
  permissive policies, so adding one before every staff account has
  enrolled TOTP would lock unenrolled staff out of that table.
  App-layer enforcement (`MFA_REQUIRED_ROLES`) comes first; RLS
  hardening follows once enrolment is proven (see
  "Restrictive aal2 RLS" below).

## Rollout order

Do these in order; each step is safe to pause after.

1. **Merge with CI green.** First run also proves the workflow
   itself: check the dependency-review job result on the PR. If it
   ran and reported (not errored on licensing), remove
   `continue-on-error: true` from that job in a follow-up PR so it
   becomes blocking. If gitleaks errors asking for a licence, the
   repo is under a GitHub organization: add a `GITLEAKS_LICENSE`
   repository secret (free key from gitleaks) — do not remove the job.
2. **Set Vercel environment variables** (table below) for Preview
   first, verify a preview deployment signs in, then set Production.
   `SECURITY_COOKIE_SECRET` must be a fresh random value of at least
   32 bytes, different per environment. Rotating it later invalidates
   all app-session/step-up cookies (users simply sign in again).
3. **Apply the migration** (`20261212000006`) to production Supabase.
   It touches no existing policy, so it is safe before or after the
   code deploy and before anyone enrols in MFA. Verify:
   `select public.is_aal2();` returns `false` in the SQL editor, and
   `app_sessions` exists with RLS enabled.
4. **Deploy the app code** to production. Confirm a normal student
   sign-in still works and creates an `app_sessions` row.
5. **Enrol MFA in this order:** super_admin first (test sign-out /
   sign-in / step-up end to end), then the second super_admin /
   break-glass account, then admins, then instructors. Nobody is
   forced yet — enrolment is voluntary until step 6.
6. **Turn on enforcement:** set `MFA_REQUIRED_ROLES` (default when
   unset is all staff roles). To stage it, start with
   `super_admin,admin`, watch `auth.mfa_failed` audit events and
   support messages for a few days, then add `instructor`.
7. **Enable Turnstile in both places together:** create the widget
   in Cloudflare, set the Vercel env vars, *and* enable Bot
   Protection in Supabase Auth with the same secret. Enabling only
   the Supabase side breaks sign-in (tokens never arrive); enabling
   only the app side with `TURNSTILE_REQUIRED=true` fails closed.
   Test on Preview first.
8. **Apply the dashboard settings** below (Supabase, Vercel,
   Cloudflare). One platform at a time, re-testing sign-in after each.
9. **Later, separately:** restrictive aal2 RLS, table by table
   (procedure below). Not part of this batch.

Rollback: unset `MFA_REQUIRED_ROLES` to an empty string to stop MFA
enforcement (app layer only); remove Turnstile env vars and disable
Supabase Bot Protection together; the migration needs no rollback
(the helper is unused by policies and `app_sessions` is additive —
dropping it only loses the revocation registry).

## MFA recovery and break-glass

Supabase TOTP has **no recovery codes**. Losing the authenticator
means an admin must unenrol the factor so the user can re-enrol.
Plan for that instead of discovering it during a lockout.

Standing rules:

- At least **two** super_admin accounts, held by different people,
  both MFA-enrolled, before enforcement is switched on. One person
  must never be the only way back in.
- A dedicated break-glass super_admin account whose password and
  TOTP seed live offline (sealed envelope / offline password-manager
  vault), used for nothing else. Test it quarterly (see access
  review) and re-seal after every use; any use is an incident
  (below) until explained.
- Staff are told at enrolment: keep the authenticator backed up
  (authenticator cloud backup or a second device), and report a lost
  phone immediately — do not wait until next sign-in.

Recovery procedure (staff member lost authenticator):

1. Verify identity out of band: voice/video call to a known number,
   plus one fact only they and the project owner know. Never accept
   a WhatsApp/email request alone — that is exactly how an attacker
   would ask.
2. A super_admin (aal2 session) unenrols the factor: Supabase
   dashboard → Authentication → Users → the user → remove the MFA
   factor. (Equivalent SQL in the dashboard SQL editor:
   `delete from auth.mfa_factors where user_id = '<uuid>';` —
   dashboard only, never from app code.)
3. Revoke their app sessions:
   `update public.app_sessions set revoked_at = now() where user_id = '<uuid>' and revoked_at is null;`
   and force Supabase sign-out (dashboard → user → sign out / revoke
   sessions) so refresh tokens die too.
4. Record it: the unenrolment must appear in `audit_logs`
   (`auth.mfa_unenrolled`) or, if done purely in the dashboard, add a
   dated note to the incident/access-review log with who approved it.
5. User signs in with password and **re-enrols TOTP immediately**
   (same sitting). Until re-enrolled they are aal1; with enforcement
   on, staff areas stay blocked, which is the point.
6. If there is any doubt the loss was genuine, treat as compromise:
   force a password reset as well and follow the incident procedure.

Sole super_admin locked out (both accounts unavailable): recovery is
via the Supabase project owner account in the dashboard (step 2
above needs dashboard access, not an app super_admin). This is why
dashboard/organization ownership must never rest with one person
either — keep a second organization owner, MFA-enrolled at the
Supabase account level.

## Restrictive aal2 RLS (future migration, not this batch)

Preconditions, all verified, not assumed:

- Every `admin`/`super_admin`/`instructor` profile has a verified
  factor: query `auth.mfa_factors` joined to `profiles` and confirm
  zero staff without `status = 'verified'`.
- `MFA_REQUIRED_ROLES` enforcement has run in production for at
  least a week with staff routinely reaching aal2 and no unresolved
  lockouts.
- Break-glass tested within the last quarter.

Then, one table per migration, starting with `audit_logs`
(admin-only SELECT, lowest blast radius), using the commented
template at the bottom of `20261212000006`. Wait and watch for
denials between tables. Candidates in order: `audit_logs`,
`payments`, `enrolments`, `profiles` last — `is_admin()` reads
`profiles`, so a mistake there can remove the access needed to
diagnose it. Rollback is `DROP POLICY` for that one restrictive
policy; permissive policies are never touched.

Note what aal2 RLS does not cover: service_role bypasses RLS, so
server actions using the admin client still rely on app-layer checks
(role + step-up). RLS aal2 protects direct PostgREST access with a
stolen aal1 JWT; it is defence in depth, not a substitute.

## Dashboard settings

### Supabase (project settings)

Authentication:

- **Providers → Email:** enabled; "Confirm email" ON; "Secure email
  change" ON; "Secure password change" ON (requires recent sign-in).
- **Password requirements:** minimum length 12; required characters:
  letters + digits at minimum. Enable **leaked-password protection**
  (HaveIBeenPwned) if the plan includes it.
- **MFA:** TOTP enabled; max enrolled factors per user: 2 (allows a
  backup device); phone/SMS factor OFF.
- **Bot and abuse protection:** enable CAPTCHA with provider
  **Turnstile** and the widget secret — only in the same change
  window as the app env vars (rollout step 7).
- **Rate limits** (Authentication → Rate Limits), per hour unless
  stated: sign-in/sign-up attempts per IP: 30 per 5 min (dashboard
  unit); token refresh: 150 per 5 min per IP; email sending: keep at
  or below the Resend quota; OTP/password-recovery emails: 5 per
  hour per user. Tighten further only with audit-log evidence, or
  legitimate school NAT traffic will trip them.
- **Sessions:** JWT expiry 3600s (default) is acceptable because the
  app cookie enforces idle/absolute limits; do not lengthen it.
  Refresh-token rotation ON, reuse interval 10s. Session time-box:
  720h (30 days, matching the longest remember-me) or OFF — never
  shorter than the app absolute limit or students get signed out
  mid-course. Inactivity timeout: OFF (the app enforces 30 min staff
  / 12 h student / 7 d remember-me idle; a global Supabase timeout
  cannot express per-role values). Single session per user: OFF
  (students legitimately use phone + laptop; revocation is handled
  via `app_sessions`).
- **URL configuration:** Site URL `https://<academy-domain>`;
  redirect allowlist exactly `https://<academy-domain>/**` plus the
  Vercel preview pattern only if preview auth is needed
  (`https://*-<team>.vercel.app/**`) — never a bare `*` or
  `http://` entry in production.

Database / API:

- **SSL enforcement:** ON (Database → SSL Configuration).
- **Network restrictions:** leave OFF — Vercel egress IPs are not
  static, so an allowlist would break the app. Rely on keys + RLS.
- **API settings:** exposed schemas `public` only (never `auth`);
  max rows 1000.
- **Backups:** confirm daily backups are running; enable Point-in-
  Time Recovery if the plan allows (see Backups). Note the retention
  window in the access-review log.
- **Storage:** course/site buckets stay private unless a bucket is
  intentionally public; no bucket allows anonymous writes. (Existing
  buckets from earlier migrations — re-verify, don't assume.)

Organization/account: MFA enforced for every member; at least two
owners; members get the least role that works (developers do not
need Owner).

### Vercel (project + team)

Environment variables — Production and Preview set separately,
Preview never receives production secrets; mark secret values
"Sensitive" so they cannot be read back:

| Variable | Production | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | prod project | Preview: separate Supabase project if available |
| `SUPABASE_SERVICE_ROLE_KEY` | prod, Sensitive | Server only; never `NEXT_PUBLIC_` |
| `SECURITY_COOKIE_SECRET` | fresh ≥32-byte random, Sensitive | Different in Preview; rotation signs everyone out of app sessions |
| `MFA_REQUIRED_ROLES` | `super_admin,admin,instructor` (staged) | Empty string disables enforcement |
| `STAFF_ENTRY_PATH` | the staff slug, Sensitive | Treat as a secret; rotating it is the response if it leaks |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | widget site key | Public by design |
| `TURNSTILE_SECRET_KEY` | widget secret, Sensitive | Must match Supabase Bot Protection secret |
| `TURNSTILE_REQUIRED` | `true` | Fail closed in production |
| `SECURITY_ALERT_EMAIL` | monitored inbox | Where security alerts go; must be read by a human |
| `PAYSTACK_SECRET_KEY`, `PAYSTACK_WEBHOOK_SECRET`, `RESEND_API_KEY` | existing, Sensitive | Re-mark Sensitive if not already |

`.env.example` lists these variable names for new environments;
real values belong only in Vercel/Supabase/Cloudflare dashboards,
never in the repo.

Project/team settings:

- **Deployment Protection:** Vercel Authentication ON for Preview
  deployments (production stays public). Shareable preview links
  only when needed, with expiry.
- **Git:** production branch `main`; require the Security CI checks
  to pass before merge (branch protection in GitHub, below);
  preview deployments for PRs ON.
- **Firewall:** enable the managed rulesets offered on the plan;
  add a rate-limit rule for `POST` to the sign-in and staff-entry
  paths (e.g. 20 requests / 10 min / IP → challenge or block) —
  tune against real traffic, school NATs share IPs.
- **Domains:** `<academy-domain>` primary; `www` redirects to it
  (or vice versa — pick one canonical host; auth cookies and
  Turnstile hostnames depend on it).
- **Team:** enforce MFA/SSO for all members; least-privilege roles;
  remove members who no longer work on the project (access review).

### Cloudflare (zone for the Academy domain)

First decide the proxy question explicitly: Vercel recommends
DNS-only (grey cloud) records for Vercel-hosted domains. If the
record stays proxied (orange cloud), the settings below are the
safe configuration; if it is DNS-only, Cloudflare WAF/Turnstile
hosting still applies to DNS and the widget, but WAF/rate-limit
rules will not see Academy traffic — then Vercel Firewall is the
only edge layer and must carry the rate-limit rules above.

- **SSL/TLS:** encryption mode **Full (Strict)** (never Flexible);
  Always Use HTTPS ON; minimum TLS version 1.2; TLS 1.3 ON;
  Automatic HTTPS Rewrites ON.
- **HSTS:** enable with max-age 6 months, includeSubDomains ON,
  preload OFF until every subdomain is confirmed HTTPS-only
  (preload is effectively irreversible).
- **DNS:** DNSSEC ON; add a CAA record restricting issuance to the
  CAs actually used (Let's Encrypt / Google Trust Services for
  Vercel). Do not disturb the existing MX/SPF/DKIM records used by
  Email Routing — mail breaks silently if these are "tidied".
- **WAF:** managed rulesets ON (plan permitting); Bot Fight Mode ON
  (Super Bot Fight Mode if available: definitely-automated → block,
  verified bots → allow). Security Level: Medium. Challenge Passage:
  30 minutes.
- **Rate limiting rule** (if proxied): sign-in and staff-entry
  paths, 20 requests / 10 min / IP → managed challenge. Same NAT
  caution as Vercel.
- **Turnstile widget:** create one widget for the Academy; hostnames
  exactly `<academy-domain>` (plus the preview hostname pattern only
  if previews test auth); widget mode Managed. The secret goes to
  Vercel `TURNSTILE_SECRET_KEY` and Supabase Bot Protection — same
  value, both places, same change window.
- **Performance features that break apps:** Rocket Loader OFF,
  Auto Minify OFF, Email Obfuscation OFF for the Academy hostname;
  no Cache Rules caching HTML or auth/API paths (bypass cache for
  `/api/*` and all authenticated routes).
- **Account:** MFA enforced; API tokens scoped to this zone only,
  never a global API key in any tool or script.

### GitHub (repository)

- Branch protection on `main`: require PR, require Security CI
  status checks, no force-push, no direct pushes (admins included
  once the team is used to it).
- Secret scanning + push protection ON (free for public repos;
  Advanced Security for private — enable if the plan allows;
  gitleaks in CI is the floor either way).
- Dependabot alerts ON; Dependabot security updates ON. Version
  updates: weekly, grouped, so `npm audit` findings arrive as PRs
  instead of surprises.
- Actions: default workflow permissions **read-only**; "Allow GitHub
  Actions to create and approve pull requests" OFF.

## npm audit allowlist

The audit job fails on any high/critical advisory whose package is
not in `ALLOWED_AUDIT_PACKAGES` in the workflow. To allowlist one:

1. Confirm there is no fixed version you can take now (check whether
   the vulnerable code path is even reachable in this app).
2. Add the package name to `ALLOWED_AUDIT_PACKAGES` **and** a row
   here, in the same PR. No row = the allowlist entry is invalid.
3. Expiry is mandatory, maximum 30 days. On expiry either upgrade or
   re-justify with a new date — never silently extend.

| Package | Advisory (GHSA/CVE) | Why accepted | Added | Expires | Owner |
|---|---|---|---|---|---|
| _(none — this is the normal state)_ | | | | | |

Moderate/low advisories do not fail CI; review them in the uploaded
`npm-audit-report` artifact during the weekly access review and fix
opportunistically.

Semgrep false positives: suppress inline with
`// nosemgrep: <rule-id>` plus a justification on the same line.
Never remove a ruleset to make the job green. If GitHub Advanced
Security is purchased later, CodeQL (`javascript-typescript`,
build-mode `none`) may replace Semgrep; keep gitleaks either way.

## Incident response

Triggers: `auth.mfa_failed` spikes, SECURITY_ALERT_EMAIL alerts,
gitleaks finding, suspected leaked key/slug, break-glass use,
student reports of account takeover.

1. **Contain.** Revoke app sessions for affected users (SQL in
   "MFA recovery", step 3; omit the `user_id` filter to revoke
   everyone). Force Supabase sign-out for affected users. If a staff
   account is suspect, demote its `profiles.role` to `student`
   first, investigate second.
2. **Rotate what leaked, in this order:** `SUPABASE_SERVICE_ROLE_KEY`
   (dashboard → API settings; then update Vercel and redeploy),
   `SECURITY_COOKIE_SECRET`, `STAFF_ENTRY_PATH` (new slug),
   Paystack/Resend keys, Turnstile secret (Cloudflare + Vercel +
   Supabase together). A secret that appeared in git history is
   leaked forever — rotation is the only fix; history rewriting is
   cosmetic.
3. **Preserve evidence.** `audit_logs` is append-only; export the
   relevant window before changing anything else. Note times in WAT
   and UTC. Do not delete `app_sessions` rows for affected users
   until exported (IP/user-agent are evidence).
4. **Assess scope:** which accounts, what data (payments? enrolments?
   personal data?), whether students must be informed. Nigeria Data
   Protection Act breach-notification duties may apply — escalate to
   the project owner immediately rather than deciding alone.
5. **Recover:** re-enrol MFA for affected staff, force password
   resets where credentials may be exposed, re-enable enforcement.
6. **Write it up** within 48 hours: timeline, root cause, what
   changed so it cannot recur. File with the access-review log.

## Access review (quarterly, and on every team change)

One sitting, checklist ticked in the log with date and reviewer:

- [ ] Supabase org members + roles; two owners; MFA on for all.
- [ ] Vercel team members + roles; MFA enforced.
- [ ] Cloudflare account members + API tokens (delete unused tokens).
- [ ] GitHub collaborators/teams; branch protection still on.
- [ ] App `profiles` where role ≠ `student`: every name recognised,
      every staff account has a verified MFA factor, no stale
      instructors/admins.
- [ ] Break-glass account: sign in, verify TOTP works, sign out,
      re-seal credentials.
- [ ] Paystack and Resend dashboard users; API keys still needed.
- [ ] `npm audit` moderate/low backlog and allowlist expiries.
- [ ] Leavers since last review: all of the above removed for them,
      app sessions revoked, shared secrets they knew rotated.

Joiner/leaver rule: access is granted per named person, never shared
accounts (break-glass excepted); leaver access is removed the same
day, before any handover meeting.

## Backups and restore

- Supabase daily backups: confirm enabled and note retention.
  PITR (if plan allows) is the difference between losing a day and
  losing minutes — target RPO ≤ 24 h without PITR, ≤ 1 h with;
  state the actual figure in the review log, do not assume.
- Backups are unproven until restored: **quarterly**, restore the
  latest backup into a throwaway project/branch, run the app
  against it locally or on Preview, verify sign-in, a course page,
  and `audit_logs` continuity. Record date, backup timestamp, and
  result. Delete the throwaway afterwards (it contains real
  personal data).
- `app_sessions` and `audit_logs` are part of the database backup;
  no separate export needed. Expired `app_sessions` rows may be
  deleted by a periodic job once older than 90 days past
  `expires_at` (keeps the table small; the index on `expires_at`
  supports this) — never delete unexpired or recently revoked rows,
  they are incident evidence.
- Code and config: GitHub is the source of truth for code and
  migrations; dashboard settings in this document are the record
  for everything that lives only in a dashboard. When a dashboard
  setting changes, update this file in the same week.
