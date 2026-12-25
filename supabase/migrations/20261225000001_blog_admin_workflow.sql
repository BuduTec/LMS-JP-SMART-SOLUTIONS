-- Blog admin workflow (25 Dec 2026): editorial statuses, scheduling,
-- autosave versions, SEO/author/CTA fields, slug redirects, view counter.
--
-- APPLY BEFORE OR WITH the matching code. The code degrades gracefully if
-- this has not run yet (base columns only, extended fields reported as not
-- saved), but workflow statuses beyond draft/published, versions,
-- redirects and views only work after this migration.
--
-- Idempotent / re-runnable: every create/add is IF NOT EXISTS, policies
-- and triggers are dropped and recreated, constraints are guarded.
--
-- blog_posts was created outside this repo's migrations (the blog site
-- reads it), so this file creates it IF NOT EXISTS with the base columns
-- the Academy admin already uses, then adds the new columns. Existing
-- rows and columns are preserved.
--
-- PERMISSION MAPPING (existing roles, no new role):
--   admin       = Editor    (create/edit draft, in_review, archived;
--                            submit for review; clone; preview)
--   super_admin = Publisher (approve, schedule, publish, trash, restore,
--                            permanently delete, export)
-- This is enforced three ways: server actions, RLS policies below, and
-- the blog_posts_workflow_guard trigger (RLS UPDATE policies cannot see
-- the OLD row, so transitions need the trigger). NOTE: this migration
-- DROPS every existing policy on blog_posts and recreates them, because a
-- leftover permissive "admin full access" policy would let an Editor
-- publish through direct PostgREST calls. Public read is recreated as
-- published-and-due only.
--
-- SCHEDULING: status='scheduled' with a future published_at. Promotion to
-- published happens via publish_due_blog_posts(), called by (in order of
-- preference) pg_cron if that extension is already installed (guarded
-- below, never installed by this migration), an external scheduler
-- hitting POST /api/blog-publish-due with CRON_SECRET, or lazily when an
-- admin opens the blog list. Until one of those runs after the due time,
-- a scheduled post stays hidden; it never appears early because public
-- RLS requires status='published'.
--
-- VIEWS: views_count is a raw increment counter, not unique visitors and
-- not analytics. The public blog must call the
-- increment_blog_post_views(slug) RPC once per article view; until it
-- does, counts stay at their stored value (0 for new posts). Anyone with
-- the anon key can call the RPC, so counts can be inflated; treat them as
-- a rough signal only. No other analytics source exists in this repo, so
-- none is shown.

-- ---------------------------------------------------------------------
-- 1. Base table (only if the blog project has not created it already)
-- ---------------------------------------------------------------------
create table if not exists public.blog_posts (
  id uuid primary key default gen_random_uuid(),
  title text not null default '',
  slug text not null,
  excerpt text,
  body text,
  cover_image text,
  category text,
  author text,
  status text not null default 'draft',
  seo_title text,
  seo_description text,
  published_at timestamptz,
  created_at timestamptz not null default now()
);

-- Base columns, in case an earlier partial table exists.
alter table public.blog_posts
  add column if not exists title text not null default '',
  add column if not exists slug text,
  add column if not exists excerpt text,
  add column if not exists body text,
  add column if not exists cover_image text,
  add column if not exists category text,
  add column if not exists author text,
  add column if not exists status text not null default 'draft',
  add column if not exists seo_title text,
  add column if not exists seo_description text,
  add column if not exists published_at timestamptz,
  add column if not exists created_at timestamptz not null default now();

-- ---------------------------------------------------------------------
-- 2. Extended blog-admin columns
-- ---------------------------------------------------------------------
alter table public.blog_posts
  add column if not exists cover_alt text,
  add column if not exists tags text[] not null default '{}',
  add column if not exists series text,
  add column if not exists series_order integer,
  add column if not exists faq jsonb not null default '[]'::jsonb,
  -- "references" is a reserved word; reference_links is the column name.
  add column if not exists reference_links jsonb not null default '[]'::jsonb,
  add column if not exists cta_label text,
  add column if not exists cta_url text,
  add column if not exists author_title text,
  add column if not exists author_bio text,
  add column if not exists author_avatar_url text,
  add column if not exists author_url text,
  add column if not exists focus_keyword text,
  add column if not exists canonical_url text,
  add column if not exists noindex boolean not null default false,
  add column if not exists og_title text,
  add column if not exists og_description text,
  add column if not exists og_image_url text,
  add column if not exists views_count bigint not null default 0,
  add column if not exists trashed_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

-- Normalise anything that would block the checks below.
update public.blog_posts
   set status = 'draft'
 where status is null
    or status not in ('draft','in_review','approved','scheduled','published','archived','trash');
update public.blog_posts set tags = '{}' where tags is null;
update public.blog_posts set faq = '[]'::jsonb where faq is null or jsonb_typeof(faq) <> 'array';
update public.blog_posts
   set reference_links = '[]'::jsonb
 where reference_links is null or jsonb_typeof(reference_links) <> 'array';
update public.blog_posts set noindex = false where noindex is null;
update public.blog_posts set views_count = 0 where views_count is null or views_count < 0;
update public.blog_posts set created_at = now() where created_at is null;
update public.blog_posts set updated_at = coalesce(created_at, now()) where updated_at is null;

alter table public.blog_posts
  alter column status set default 'draft',
  alter column tags set default '{}',
  alter column faq set default '[]'::jsonb,
  alter column reference_links set default '[]'::jsonb,
  alter column noindex set default false,
  alter column views_count set default 0,
  alter column updated_at set default now();

-- Replace any pre-existing status check (e.g. draft/published only from
-- the blog project) with the workflow check. Constraint names from the
-- other project are unknown, so drop by inspection, then add ours.
do $$
declare
  con record;
begin
  for con in
    select conname
      from pg_constraint
     where conrelid = 'public.blog_posts'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.blog_posts drop constraint %I', con.conname);
  end loop;

  if not exists (
    select 1 from pg_constraint
     where conname = 'blog_posts_status_check'
       and conrelid = 'public.blog_posts'::regclass
  ) then
    alter table public.blog_posts
      add constraint blog_posts_status_check
      check (status in ('draft','in_review','approved','scheduled','published','archived','trash'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'blog_posts_views_count_check'
       and conrelid = 'public.blog_posts'::regclass
  ) then
    alter table public.blog_posts
      add constraint blog_posts_views_count_check check (views_count >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'blog_posts_series_order_check'
       and conrelid = 'public.blog_posts'::regclass
  ) then
    alter table public.blog_posts
      add constraint blog_posts_series_order_check
      check (series_order is null or series_order >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'blog_posts_faq_check'
       and conrelid = 'public.blog_posts'::regclass
  ) then
    alter table public.blog_posts
      add constraint blog_posts_faq_check check (jsonb_typeof(faq) = 'array');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'blog_posts_reference_links_check'
       and conrelid = 'public.blog_posts'::regclass
  ) then
    alter table public.blog_posts
      add constraint blog_posts_reference_links_check
      check (jsonb_typeof(reference_links) = 'array');
  end if;
end
$$;

-- Unique slug, only when existing data allows it. Duplicate slugs must be
-- fixed by hand; failing the whole migration over them helps nobody, so
-- warn instead. The app also checks for slug collisions on save.
do $$
begin
  if exists (select 1 from public.blog_posts group by slug having count(*) > 1) then
    raise notice 'blog_posts has duplicate slugs; unique index NOT created. Fix duplicates, then re-run this migration.';
  else
    create unique index if not exists blog_posts_slug_key on public.blog_posts (slug);
  end if;
end
$$;

create index if not exists blog_posts_status_published_idx
  on public.blog_posts (status, published_at);
create index if not exists blog_posts_created_idx
  on public.blog_posts (created_at desc);
create index if not exists blog_posts_category_idx
  on public.blog_posts (category);
create index if not exists blog_posts_series_idx
  on public.blog_posts (series, series_order);
create index if not exists blog_posts_tags_idx
  on public.blog_posts using gin (tags);

-- ---------------------------------------------------------------------
-- 3. Role helpers (self-contained; do not overwrite is_admin())
-- ---------------------------------------------------------------------
create or replace function public.blog_current_role()
returns text
language sql
security definer
stable
set search_path = public, pg_temp
as $$
  select role::text
    from public.profiles
   where id = auth.uid()
     and is_active is true
$$;

create or replace function public.blog_is_editor_or_publisher()
returns boolean
language sql
security definer
stable
set search_path = public, pg_temp
as $$
  select coalesce(public.blog_current_role() in ('admin', 'super_admin'), false)
$$;

create or replace function public.blog_is_publisher()
returns boolean
language sql
security definer
stable
set search_path = public, pg_temp
as $$
  select coalesce(public.blog_current_role() = 'super_admin', false)
$$;

revoke all on function public.blog_current_role() from public;
revoke all on function public.blog_is_editor_or_publisher() from public;
revoke all on function public.blog_is_publisher() from public;
grant execute on function public.blog_current_role() to authenticated;
grant execute on function public.blog_is_editor_or_publisher() to authenticated;
grant execute on function public.blog_is_publisher() to authenticated;

-- ---------------------------------------------------------------------
-- 4. updated_at + workflow guard triggers
-- ---------------------------------------------------------------------
create or replace function public.blog_posts_set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- A views-only increment is not an edit; do not bump updated_at for it
  -- (it would also hide the editor's local-autosave restore offer).
  if (to_jsonb(new) - 'views_count' - 'updated_at')
       = (to_jsonb(old) - 'views_count' - 'updated_at') then
    new.updated_at := old.updated_at;
  else
    new.updated_at := now();
  end if;
  return new;
end
$$;

drop trigger if exists trg_blog_posts_updated_at on public.blog_posts;
create trigger trg_blog_posts_updated_at
  before update on public.blog_posts
  for each row execute function public.blog_posts_set_updated_at();

create or replace function public.blog_posts_workflow_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text;
begin
  -- No JWT subject: service_role, publish_due_blog_posts(), SQL editor.
  -- Those paths do their own authorisation (or are the operator).
  if auth.uid() is null then
    return coalesce(new, old);
  end if;

  -- The views RPC increments exactly one counter and nothing else; allow
  -- that single-column change for any caller (including anon-key blog
  -- readers who happen to be signed in). updated_at is excluded because
  -- the updated_at trigger also touches it.
  if tg_op = 'UPDATE'
     and new.views_count = old.views_count + 1
     and (to_jsonb(new) - 'views_count' - 'updated_at')
         = (to_jsonb(old) - 'views_count' - 'updated_at') then
    return new;
  end if;

  -- Scheduling integrity for direct PostgREST writes too: entering
  -- scheduled needs a future date, entering published must not be
  -- future-dated (that state has no promotion path). Editing a post
  -- that is already scheduled/published keeps its stored date.
  if tg_op = 'INSERT' or old.status is distinct from new.status then
    if new.status = 'scheduled'
       and (new.published_at is null or new.published_at <= now()) then
      raise exception 'A scheduled post needs a published_at in the future.'
        using errcode = '23514';
    end if;
    if new.status = 'published' and new.published_at is not null
       and new.published_at > now() + interval '1 minute' then
      raise exception 'A published post cannot be future-dated; use scheduled instead.'
        using errcode = '23514';
    end if;
  end if;

  v_role := public.blog_current_role();

  if tg_op = 'INSERT' then
    if v_role = 'super_admin' then
      if new.status in ('archived', 'trash') then
        raise exception 'A new post cannot be created as %; create a draft first.', new.status
          using errcode = '42501';
      end if;
      return new;
    elsif v_role = 'admin' then
      if new.status not in ('draft', 'in_review') then
        raise exception 'Editors (admin) can only create draft or in_review posts; a Publisher (super_admin) must approve, schedule or publish.'
          using errcode = '42501';
      end if;
      -- Editors never set the publish date or the view counter.
      new.published_at := null;
      new.views_count := 0;
      new.trashed_at := null;
      return new;
    end if;
    raise exception 'You do not have permission to create blog posts.' using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    if v_role = 'super_admin' then
      return old;
    end if;
    raise exception 'Only a Publisher (super_admin) can permanently delete blog posts.'
      using errcode = '42501';
  end if;

  -- UPDATE
  if v_role = 'super_admin' then
    if old.status = 'trash' and new.status <> 'draft' then
      raise exception 'A trashed post must be restored to draft before any other change.'
        using errcode = '42501';
    end if;
    if new.status = 'trash' and old.status <> 'trash' then
      new.trashed_at := coalesce(new.trashed_at, now());
    elsif new.status <> 'trash' then
      new.trashed_at := null;
    end if;
    return new;
  elsif v_role = 'admin' then
    if old.status not in ('draft', 'in_review', 'archived')
       or new.status not in ('draft', 'in_review', 'archived') then
      raise exception 'Editors (admin) can only edit draft, in_review or archived posts and cannot approve, schedule, publish or trash. A Publisher (super_admin) must do that.'
        using errcode = '42501';
    end if;
    new.published_at := old.published_at;
    new.views_count := old.views_count;
    new.trashed_at := old.trashed_at;
    return new;
  end if;

  raise exception 'You do not have permission to edit blog posts.' using errcode = '42501';
end
$$;

drop trigger if exists blog_posts_workflow_guard on public.blog_posts;
create trigger blog_posts_workflow_guard
  before insert or update or delete on public.blog_posts
  for each row execute function public.blog_posts_workflow_guard();

-- ---------------------------------------------------------------------
-- 5. RLS on blog_posts (drop all existing policies, recreate ours)
-- ---------------------------------------------------------------------
alter table public.blog_posts enable row level security;

do $$
declare
  pol record;
begin
  for pol in
    select policyname from pg_policies
     where schemaname = 'public' and tablename = 'blog_posts'
  loop
    execute format('drop policy %I on public.blog_posts', pol.policyname);
  end loop;
end
$$;

-- Public blog readers: published and due only. published_at may be null
-- on legacy published rows; those stay visible exactly as before.
create policy blog_posts_public_read on public.blog_posts
  for select to anon, authenticated
  using (
    status = 'published'
    and (published_at is null or published_at <= now())
  );

create policy blog_posts_editor_select on public.blog_posts
  for select to authenticated
  using (public.blog_is_editor_or_publisher());

create policy blog_posts_editor_insert on public.blog_posts
  for insert to authenticated
  with check (public.blog_is_editor_or_publisher());

create policy blog_posts_editor_update on public.blog_posts
  for update to authenticated
  using (public.blog_is_editor_or_publisher())
  with check (public.blog_is_editor_or_publisher());

create policy blog_posts_publisher_delete on public.blog_posts
  for delete to authenticated
  using (public.blog_is_publisher());

revoke insert, update, delete on public.blog_posts from anon;
grant select on public.blog_posts to anon, authenticated;
grant insert, update, delete on public.blog_posts to authenticated;

-- ---------------------------------------------------------------------
-- 6. Autosave / manual-save versions
-- ---------------------------------------------------------------------
create table if not exists public.blog_post_versions (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.blog_posts(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  source text not null default 'autosave'
    check (source in ('autosave', 'manual_save', 'clone', 'restore')),
  title text,
  status text,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists blog_post_versions_post_created_idx
  on public.blog_post_versions (post_id, created_at desc);

alter table public.blog_post_versions enable row level security;

drop policy if exists blog_post_versions_editor_select on public.blog_post_versions;
create policy blog_post_versions_editor_select on public.blog_post_versions
  for select to authenticated
  using (public.blog_is_editor_or_publisher());

drop policy if exists blog_post_versions_editor_insert on public.blog_post_versions;
create policy blog_post_versions_editor_insert on public.blog_post_versions
  for insert to authenticated
  with check (
    public.blog_is_editor_or_publisher()
    and created_by = auth.uid()
  );

-- No UPDATE policy: versions are immutable. Delete is Publisher, or the
-- creator pruning their own autosaves (the app keeps the latest 50).
drop policy if exists blog_post_versions_delete on public.blog_post_versions;
create policy blog_post_versions_delete on public.blog_post_versions
  for delete to authenticated
  using (public.blog_is_publisher() or created_by = auth.uid());

revoke all on public.blog_post_versions from anon;
grant select, insert, delete on public.blog_post_versions to authenticated;

-- ---------------------------------------------------------------------
-- 7. Slug redirects (old slug -> current slug, for 301s on the blog)
-- ---------------------------------------------------------------------
create table if not exists public.blog_slug_redirects (
  id uuid primary key default gen_random_uuid(),
  post_id uuid references public.blog_posts(id) on delete cascade,
  old_slug text not null unique check (old_slug ~ '^[a-z0-9][a-z0-9-]*$'),
  new_slug text not null check (new_slug ~ '^[a-z0-9][a-z0-9-]*$'),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (old_slug <> new_slug)
);

create index if not exists blog_slug_redirects_new_slug_idx
  on public.blog_slug_redirects (new_slug);

alter table public.blog_slug_redirects enable row level security;

-- Redirect targets are public URLs by definition; the blog reads them
-- with the anon key to issue 301s.
drop policy if exists blog_slug_redirects_public_read on public.blog_slug_redirects;
create policy blog_slug_redirects_public_read on public.blog_slug_redirects
  for select to anon, authenticated
  using (true);

drop policy if exists blog_slug_redirects_editor_insert on public.blog_slug_redirects;
create policy blog_slug_redirects_editor_insert on public.blog_slug_redirects
  for insert to authenticated
  with check (public.blog_is_editor_or_publisher());

drop policy if exists blog_slug_redirects_editor_update on public.blog_slug_redirects;
create policy blog_slug_redirects_editor_update on public.blog_slug_redirects
  for update to authenticated
  using (public.blog_is_editor_or_publisher())
  with check (public.blog_is_editor_or_publisher());

drop policy if exists blog_slug_redirects_publisher_delete on public.blog_slug_redirects;
create policy blog_slug_redirects_publisher_delete on public.blog_slug_redirects
  for delete to authenticated
  using (public.blog_is_publisher());

grant select on public.blog_slug_redirects to anon, authenticated;
grant insert, update, delete on public.blog_slug_redirects to authenticated;

-- ---------------------------------------------------------------------
-- 8. View counter RPC + scheduled promotion
-- ---------------------------------------------------------------------
create or replace function public.increment_blog_post_views(p_slug text)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_views bigint;
begin
  update public.blog_posts
     set views_count = views_count + 1
   where slug = p_slug
     and status = 'published'
     and (published_at is null or published_at <= now())
  returning views_count into v_views;
  return v_views; -- null when no such published post
end
$$;

revoke all on function public.increment_blog_post_views(text) from public;
grant execute on function public.increment_blog_post_views(text) to anon, authenticated;

create or replace function public.publish_due_blog_posts()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer;
begin
  update public.blog_posts
     set status = 'published'
   where status = 'scheduled'
     and published_at is not null
     and published_at <= now();
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

revoke all on function public.publish_due_blog_posts() from public;
revoke all on function public.publish_due_blog_posts() from anon, authenticated;
grant execute on function public.publish_due_blog_posts() to service_role;

-- Schedule promotion every 5 minutes ONLY if pg_cron is already
-- installed. This migration never installs extensions. If pg_cron is
-- absent, use an external scheduler against /api/blog-publish-due
-- (CRON_SECRET) or rely on lazy promotion when an admin opens the list.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin
      execute 'select cron.schedule($1, $2, $3)'
        using 'jp-blog-publish-due', '*/5 * * * *',
              'select public.publish_due_blog_posts();';
    exception when others then
      raise notice 'pg_cron present but scheduling jp-blog-publish-due failed (%). Check cron.job and schedule publish_due_blog_posts() manually.', sqlerrm;
    end;
  else
    raise notice 'pg_cron not installed; scheduled blog posts need an external scheduler (POST /api/blog-publish-due) or lazy promotion from the admin list.';
  end if;
end
$$;

comment on table public.blog_post_versions is
  'Autosave/manual-save snapshots of blog_posts editor state. Immutable; latest 50 kept per post by the app.';
comment on table public.blog_slug_redirects is
  'Old blog slug -> current slug. The public blog should 301 old_slug to /blog/new_slug.';
comment on column public.blog_posts.views_count is
  'Raw view increments via increment_blog_post_views(slug) RPC. Not unique visitors; can be inflated by anon callers.';
comment on column public.blog_posts.status is
  'Workflow: draft, in_review, approved, scheduled (future published_at), published, archived, trash. admin=Editor, super_admin=Publisher.';
