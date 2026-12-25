# Blog admin: workflow, permissions, scheduling, SEO fields

Admin for blog.jpsmartsolutions.com lives at `/admin/blog` in this Academy
app. Posts are rows in Supabase `blog_posts`; the public blog reads
published, due rows with the anon key.

## Apply order

1. Apply `supabase/migrations/20261225000001_blog_admin_workflow.sql`.
   It is idempotent and re-runnable. It creates `blog_posts` only if
   missing, adds the extended columns, creates `blog_post_versions` and
   `blog_slug_redirects`, replaces the `blog_posts` RLS policies, and
   adds the workflow guard trigger, the views RPC and
   `publish_due_blog_posts()`.
2. Deploy this code.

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
as: `status = 'published'` and `published_at` null or due.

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
or `views_count`. Service-role and SQL-editor writes bypass the trigger
(no JWT subject); those paths do their own authorisation.

## Workflow

`draft -> in_review -> approved -> scheduled -> published`, with
`archived` for retired posts and `trash` before permanent deletion.
Every transition is allowed for a Publisher except out of Trash, which
must restore to Draft first. Permanent deletion is Publisher-only and
only from Trash, so nothing is one click from gone.

Unpublishing keeps the original `published_at`, so republishing keeps
the original date unless a Publisher sets a new one.

## Scheduling

A scheduled post is `status = 'scheduled'` with a future
`published_at`. Publishing with a future date is refused; use Schedule.

Promotion to `published` happens by whichever of these runs first after
the due time:

1. pg_cron inside Supabase, every 5 minutes. The migration schedules it
   only if the `pg_cron` extension is already installed. It never
   installs extensions. Check `cron.job` for `jp-blog-publish-due`.
2. An external scheduler calling `GET` or `POST /api/blog-publish-due`
   with `Authorization: Bearer <CRON_SECRET>` every few minutes. Set
   `CRON_SECRET` in the environment (Vercel Cron sends that header
   automatically when the variable exists). Without `CRON_SECRET` the
   endpoint refuses everyone.
3. Lazily, when any admin opens `/admin/blog`.

A scheduled post never appears early: public RLS requires
`status = 'published'`. If none of the three paths runs, a due post
stays hidden until one does, so set up path 1 or 2 for real scheduling.

## Autosave and versions

- Local: form and article blocks are written to `localStorage`
  (`jp-blog-autosave:<post id or new>`) about 1.5 seconds after each
  change. On reopening, a local copy newer than the saved post is
  offered for restore; it is never applied silently.
- Server: for a saved post, a snapshot is stored in
  `blog_post_versions` every 30 seconds while editing, plus one on
  every manual save. Autosave never updates the post row, so it cannot
  change a live article. The latest 50 versions per post are kept.
  Versions are immutable (no UPDATE policy) and can be restored into
  the editor; saving then applies them.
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
`blog_slug_redirects`, flattens chains that pointed at the old slug, and
clears a redirect that starts at the new slug (Publisher-only in RLS;
an Editor is warned if one remains). The table is publicly readable so
the blog can answer an unknown slug with a 301:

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
