# Blog admin: workflow, permissions, scheduling, SEO fields

Admin for blog.jpsmartsolutions.com lives at `/admin/blog` in this Academy
app. Posts are rows in Supabase `blog_posts`; the public blog reads
published, due rows with the anon key.

## Apply order

1. Apply `supabase/migrations/20261225000001_blog_admin_workflow.sql`
   to the LMS Supabase project first.
   It is idempotent and re-runnable. It creates `blog_posts` only if
   missing, adds the extended columns, creates `blog_post_versions` and
   `blog_slug_redirects`, replaces the `blog_posts` RLS policies, and
   adds the workflow guard trigger, the views RPC and
   `publish_due_blog_posts()`.
2. Deploy this code (the LMS admin).
3. Only then deploy or update the public blog
   (blog.jpsmartsolutions.com) to read the extended fields, follow
   slug redirects and call the views RPC. The blog must never be
   deployed expecting columns, policies or RPCs that the LMS
   migration has not created yet.

## Pre-merge checklist (none of this is done yet)

This migration has not been executed against any live database, and
the deploy order and roles have not been verified live. Do not merge
or deploy on the strength of the code review alone. Before merging:

- [ ] Staging: apply the migration to a staging copy of the LMS
      Supabase project, then apply it a second time. Both runs must
      succeed (idempotent), with no preflight abort left unresolved.
- [ ] Staging: smoke-test as an Editor (`admin`) and as a Publisher
      (`super_admin`): create, submit, approve, schedule, publish,
      trash, restore, preview (including selecting Published and
      clicking Preview on a draft, which must stay a draft), autosave
      versions, slug rename redirect, export, and a direct PostgREST
      attempt by an Editor to publish, to insert a version with a
      future `created_at`, and to store a `javascript:` link or image
      URL in the article body. All three direct attempts must fail or
      be neutralised by the database.
- [ ] Live snapshot, before applying anything live: record the
      current `blog_posts` schema (columns and constraints), every
      RLS policy on `blog_posts` (query in the migration header),
      every profile role (`admin` / `super_admin`, active or not),
      and any duplicate, null or malformed slugs. The migration drops
      and recreates the `blog_posts` policies and aborts on duplicate
      slugs, so this snapshot is the record of what was replaced and
      the list of rows to fix by hand first.
- [ ] Confirm Jesse Ekwe holds an active `super_admin` profile (the
      Publisher role) before deploying. After this change an `admin`
      can no longer publish, schedule, approve, trash or export, so
      deploying before a Publisher exists locks publishing. Confirm
      in `profiles`, not from memory, and confirm he can sign in.
- [ ] Confirm the scheduling promotion path that will actually run
      (pg_cron job `jp-blog-publish-due`, or an external scheduler
      with `CRON_SECRET` set), or accept lazy promotion only.
- [ ] Apply in order: LMS migration first, then this LMS code, then
      the public blog changes. Re-check the live blog still reads
      published posts after each step.
- [ ] After deploy: one real draft-to-published pass by the
      Publisher, one Editor pass confirming publish is refused, and
      a check that a renamed slug redirects on the public blog.

Until every box is ticked with evidence, treat workflow statuses,
versions, redirects, views and scheduling as unverified live.

If the code deploys first, it degrades gracefully: the list and editor
show a "migration not applied" banner, Draft/Published saves keep working
with the base fields, extended fields are reported as not saved (never
silently dropped), and workflow statuses beyond Draft/Published refuse
with an "apply the migration" error instead of demoting the post.
Autosave still works locally in the browser; server versions, slug
redirects and views start working after the migration.

Warning: the migration drops every existing policy on `blog_posts` and
recreates them. That is deliberate. A leftover permissive "admin full
access" policy would let an Editor publish through direct PostgREST
calls, bypassing the permission matrix below. Public read is recreated
as: `status = 'published'` and `published_at` null or due. Snapshot the
current policies first (query in the migration header) if you want a
record of what was replaced.

The migration also runs a preflight and aborts, changing no rows, if
existing data cannot satisfy the new rules: duplicate, null or
malformed slugs; unknown or null statuses; non-array `faq` or
`reference_links`; tags/FAQ/reference items outside the app caps; URL
fields that are not `https://` or site-relative (`/path`, never
`//host`, never with credentials such as `user:pass@host`); a
BlockNote `body` with unknown block types or props, or a link,
image, video, audio or file URL that breaks the same URL rule; or a
`body` over 1 MiB. It never silently demotes a status
or wipes a field. Fix the listed rows by hand and re-run. A content
validation trigger then enforces the same rules on every write,
including direct PostgREST and service-role writes, so other writers
(the blog project, jobs) must use lowercase hyphenated slugs and
`https://` or site-relative URLs too. `http:`, `javascript:` and
`data:` links are rejected in the app and in the database, including
link hrefs and image/video/audio/file URLs inside the article body:
the app validator (`validateBlogBlocks`) allows only the BlockNote
default block types and props, with bounded depth and count, and the
database trigger (`blog_body_blocks_are_valid`) is the backstop for
writes that bypass the app. Legacy plain-text bodies without the
`blocknote:v1` prefix are left alone, as the blog renders them as
paragraphs.

## Permissions: admin = Editor, super_admin = Publisher

No new role was invented. The existing roles map onto editorial roles:

| Action | Editor (`admin`) | Publisher (`super_admin`) |
| --- | --- | --- |
| Create post | Draft or In review | Draft, In review, Approved, Scheduled, Published |
| Edit Draft / In review / Archived | Yes | Yes |
| Submit for review, withdraw to Draft, archive, restore from Archive | Yes | Yes |
| Edit Approved / Scheduled / Published | No, read-only | Yes |
| Approve, send back from Approved | No | Yes |
| Schedule, publish, unpublish | No | Yes |
| Trash, restore from Trash | No | Yes |
| Permanently delete (from Trash only) | No | Yes |
| Clone (as Draft), preview | Yes | Yes |
| Export CSV/JSON | No | Yes |
| Set publish date, view counter | No | Publish date yes; counter is system-only |

Operational impact: an `admin` who could publish before this change can
no longer publish. Anyone who must publish needs `super_admin`. Check
who holds which role in `profiles` before deploying.

Enforcement is three layers deep: server actions
(`src/actions/blog.ts`, matrix in `src/lib/blog-admin.ts`), RLS
policies, and the `blog_posts_workflow_guard` trigger, because an RLS
UPDATE policy cannot see the OLD row and therefore cannot police
transitions. The trigger also stops an Editor changing `published_at`
or `views_count`. Service-role and SQL-editor writes bypass the
workflow guard (no JWT subject); those paths do their own
authorisation. They do not bypass the content validation trigger
(slug format, URL rule, tag/FAQ/reference caps, 1 MiB body cap).

Scheduling dates are checked on every authenticated insert and update,
not only on transitions: a scheduled post always needs a future
`published_at`, and a published post always needs a `published_at` that
is set and not in the future (1 minute of clock grace). Editing a
scheduled post after its due time, before promotion ran, therefore
fails until it is published or rescheduled. A legacy published row with
`published_at` null stays publicly readable, but its next authenticated
edit must set a date; the app does that automatically on save. View
count increments are exempt from the date check.

## Workflow

`draft -> in_review -> approved -> scheduled -> published`, with
`archived` for retired posts and `trash` before permanent deletion.
Every transition is allowed for a Publisher except out of Trash, which
must restore to Draft first. Permanent deletion is Publisher-only and
only from Trash, so nothing is one click from gone.

Unpublishing keeps the original `published_at`, so republishing keeps
the original date unless a Publisher sets a new one.

Preview never changes workflow state. Clicking Preview saves the
content under the already-saved status (Draft for a new post) and
keeps the stored publish date, whatever status is selected in the
editor: selecting Published or Scheduled and clicking Preview does
not publish or schedule. A Published post is previewed exactly as
stored, with unsaved edits excluded. Only the explicit Save button
(Publish now / Schedule post / Save as ...) applies the selected
status. This is enforced in the editor UI and again in the server
action (`intent: "preview"` in `saveBlogPost` ignores the requested
status and date), so a buggy client cannot publish by previewing.

## Scheduling

A scheduled post is `status = 'scheduled'` with a future
`published_at`. Publishing with a future date is refused; use Schedule.

Promotion to `published` happens by whichever of these runs first after
the due time:

1. pg_cron inside Supabase, every 5 minutes. The migration schedules it
   only if the `pg_cron` extension is already installed. It never
   installs extensions. Check `cron.job` for `jp-blog-publish-due`.
2. An external scheduler calling `GET` or `POST /api/blog-publish-due`
   with `Authorization: Bearer <CRON_SECRET>` on whatever interval you
   configure. Set `CRON_SECRET` in the environment (Vercel Cron sends
   that header automatically when the variable exists). Without
   `CRON_SECRET`, or with a wrong one, the endpoint returns the same
   generic `401 Unauthorized`, so it does not reveal its configuration.
3. Lazily, when any admin opens `/admin/blog`.

A scheduled post never appears early: public RLS requires
`status = 'published'`. If none of the three paths runs, a due post
stays hidden until one does, so set up path 1 or 2 for real scheduling.

## Autosave and versions

- Local: form and article blocks are written to `localStorage`
  (`jp-blog-autosave:<user id>:<post id or new>`) about 1.5 seconds
  after each change, so a second admin on the same browser never sees
  the first admin's unpublished copy. Copies saved under the old
  unscoped key are no longer read. On reopening, a local copy newer
  than the saved post and at most 7 days old is offered for restore;
  older copies are deleted. It is never applied silently.
- Server: for a saved post, a snapshot is stored in
  `blog_post_versions` every 30 seconds while editing, plus one on
  every manual save. Autosave never updates the post row, so it cannot
  change a live article. Each snapshot is capped at 1 MiB in the app
  and in the database, inserts require Editor/Publisher with
  `created_by` equal to the caller, and a database prune trigger keeps
  only the latest 50 versions per post. Version `id` and `created_at`
  are server-generated: authenticated clients cannot supply them
  (column-level INSERT grant), a guard trigger forces `now()` for any
  other writer, and pruning orders by the generated identity sequence
  `seq` (insertion order), never by a client-supplied timestamp. A
  direct PostgREST insert dated year 9999 therefore cannot poison the
  history and prune out legitimate versions. Versions are immutable:
  there is no UPDATE grant or policy, and the guard trigger rejects
  updates. Snapshot blocks and URL fields are validated by the same
  guard trigger, so a version cannot store an unsafe link either.
  Versions can be restored into the editor; saving then
  applies them. A Publisher can read every version; an Editor can read
  their own versions plus versions of Draft, In review and Archived
  posts, not a Publisher's unpublished edits to a live post.
- A brand-new post autosaves locally only until its first save, which
  keeps the editor open so server versions begin.

## SEO panel and fields

Computed live in the editor, never stored: word count, reading time,
sentence count, Flesch Reading Ease and Flesch-Kincaid grade, focus
keyword occurrences/density and presence in title/slug/excerpt, heading,
image-caption and link counts, plus a pass/warn checklist, a search
result preview and a social share preview.

Stored fields: focus keyword, canonical URL, noindex, OG title,
description and image, SEO title and description, cover image and cover
alt text, tags, series and part number, FAQ questions and answers,
references (label and URL, column `reference_links` because
`references` is a reserved word), CTA label and link, and author
profile (name, title, bio, avatar URL, profile link).

These fields only affect the public site when blog.jpsmartsolutions.com
reads and renders them: canonical tag, robots noindex, OG tags, FAQ
section and structured data, author box, CTA, series navigation, tag
pages. Saving a field here that the blog does not render yet has no
public effect. The preview endpoint (`/api/blog-preview`) already
returns the extended fields so the blog can render previews faithfully.

## Slug redirects

Changing a saved post's slug records `old_slug -> new_slug` in
`blog_slug_redirects`, flattens this post's chains that pointed at the
old slug, and clears a redirect that starts at the new slug. Creating
or cloning a post also clears a redirect starting at its slug. If a
stale redirect cannot be cleared, no rename redirect is recorded, to
avoid a possible cycle, and the editor is warned. RLS only allows
creating a redirect as yourself, to a target post that exists (matching
`post_id` when given), and never from a slug a post currently owns;
updating or deleting is limited to the creator or a Publisher. A
database trigger also rejects any redirect that would close a cycle.

Public read is limited to redirects whose target is published and due,
so a redirect to a draft cannot leak its slug. The blog can answer an
unknown slug with a 301 in that case:

```sql
select new_slug from blog_slug_redirects where old_slug = $1;
```

Until the blog does that lookup, old URLs still 404. The records are
kept either way, so no redirect is lost.

## Views (the only analytics, and it is raw)

There is no analytics source in this repo, so none is displayed. What
exists is a real counter: `blog_posts.views_count`, incremented by the
`increment_blog_post_views(slug)` RPC, which only counts published, due
posts. The public blog should call it once per article view:

```js
await supabase.rpc('increment_blog_post_views', { p_slug: slug });
```

Until the blog calls it, counts stay at zero and the admin says so.
Counts are raw increments, not unique visitors, and anyone with the
anon key can call the RPC, so they can be inflated. Treat them as a
rough signal, not analytics.

## Search, filter, clone, export

The list searches title, slug, excerpt, author and category, and
filters by workflow status (with counts), category and exact tag, with
sorting by date, update, publish date, title or views. Clone copies a
post as a Draft with a unique `-copy` slug, no publish date, zero views
and no canonical URL. Export is Publisher-only, honours the list
filters, and offers CSV (metadata) or JSON (full rows including body,
FAQ and references). Exports are audit-logged.

Caps, exactly as coded: the list shows at most 500 matching posts (in
the chosen sort order, no pagination), the status counts and category
options are computed from at most 2000 rows, and an export contains at
most 1000 matching posts, newest first. Beyond those counts the list,
counts and export are incomplete rather than paged, so narrow the
filters before relying on them.
