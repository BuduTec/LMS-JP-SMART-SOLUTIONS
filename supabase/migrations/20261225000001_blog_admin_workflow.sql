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
-- PREFLIGHT (section 2): this migration ABORTS, changing no rows, if
-- existing data cannot satisfy the new rules: duplicate, null or
-- malformed slugs; unknown or null statuses; non-array faq or
-- reference_links; malformed tags/faq/reference items; URL fields that
-- are not https:// or site-relative (/path, never //host, never with
-- credentials); a BlockNote body with unknown block types/props or
-- unsafe link/media URLs; or a body over 1 MiB. It never silently demotes a status or wipes a field.
-- Fix the listed rows by hand and re-run. After a successful run the
-- content-validation trigger keeps new writes inside those rules, so a
-- re-run passes the same preflight. Writers outside this app (the blog
-- project, service-role jobs) must also use https:// or site-relative
-- URLs and lowercase hyphenated slugs, or their writes will be rejected.
--
-- Before applying, snapshot the current policies for reference, because
-- section 5 drops and recreates every policy on blog_posts:
--   select policyname, cmd, roles, qual, with_check from pg_policies
--    where schemaname = 'public' and tablename = 'blog_posts';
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

-- URL rule shared by the preflight and the content-validation trigger:
-- null, an https:// URL with a host, or a site-relative path with a
-- single leading slash. Protocol-relative (//host), javascript:, data:,
-- http:, credential URLs (user:pass@host), backslashes, whitespace,
-- control characters and markup delimiters are rejected. The https
-- authority may not contain "@", so a stored link can never carry a
-- secret or disguise its real destination. Mirrors isValidBlogUrl() in
-- src/lib/blog-admin.ts.
create or replace function public.blog_url_is_valid(p_url text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_url is null or (
    length(p_url) between 1 and 1000
    and p_url !~ '[[:space:][:cntrl:]<>"]'
    and position('\' in p_url) = 0
    and (
      p_url ~ '^https://([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(:[0-9]{1,5})?([/?#].*)?$'
      or p_url ~ '^/([^/].*)?$'
    )
  )
$$;

revoke all on function public.blog_url_is_valid(text) from public;
grant execute on function public.blog_url_is_valid(text) to authenticated, service_role;

-- BlockNote document validation for direct writes. The app validator
-- (validateBlogBlocks in src/lib/blog-admin.ts) is stricter per block
-- type; this database backstop enforces the security-critical rules
-- for any writer, including direct PostgREST calls: only the default
-- BlockNote block/inline types, only known props/styles with sane
-- values, every url/href/src field https:// or site-relative with no
-- credentials (blog_url_is_valid above), bounded depth and node
-- count. Returns the JSON node count, or -1 when invalid.
create or replace function public.blog_block_node_count(p_node jsonb, p_depth integer)
returns integer
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_total integer := 1;
  v_child integer;
  v_key text;
  v_value jsonb;
  v_type text;
begin
  if p_depth > 40 then
    return -1;
  end if;

  if jsonb_typeof(p_node) = 'array' then
    if jsonb_array_length(p_node) > 2000 then
      return -1;
    end if;
    v_total := 0;
    for v_value in select value from jsonb_array_elements(p_node) loop
      v_child := public.blog_block_node_count(v_value, p_depth + 1);
      if v_child < 0 then
        return -1;
      end if;
      v_total := v_total + v_child;
      if v_total > 100000 then
        return -1;
      end if;
    end loop;
    return v_total;
  end if;

  if jsonb_typeof(p_node) = 'string' then
    if length(p_node #>> '{}') > 100000 then
      return -1;
    end if;
    return 1;
  end if;

  if jsonb_typeof(p_node) <> 'object' then
    return 1;
  end if;

  if p_node ? 'type' then
    if jsonb_typeof(p_node -> 'type') <> 'string' then
      return -1;
    end if;
    v_type := p_node ->> 'type';
    if v_type not in (
      'paragraph', 'heading', 'quote', 'bulletListItem',
      'numberedListItem', 'checkListItem', 'toggleListItem',
      'codeBlock', 'table', 'image', 'video', 'audio', 'file',
      'divider', 'text', 'link', 'tableContent', 'tableCell'
    ) then
      return -1;
    end if;
    if v_type in (
      'paragraph', 'heading', 'quote', 'bulletListItem',
      'numberedListItem', 'checkListItem', 'toggleListItem',
      'codeBlock', 'table', 'image', 'video', 'audio', 'file', 'divider'
    ) and exists (
      select 1 from jsonb_object_keys(p_node) as k
       where k not in ('id', 'type', 'props', 'content', 'children')
    ) then
      return -1;
    end if;
    if v_type = 'text' and exists (
      select 1 from jsonb_object_keys(p_node) as k
       where k not in ('type', 'text', 'styles')
    ) then
      return -1;
    end if;
    if v_type = 'link' and (
      exists (
        select 1 from jsonb_object_keys(p_node) as k
         where k not in ('type', 'href', 'content')
      )
      or coalesce(p_node ->> 'href', '') = ''
    ) then
      return -1;
    end if;
    if v_type = 'tableContent' and exists (
      select 1 from jsonb_object_keys(p_node) as k
       where k not in ('type', 'columnWidths', 'headerRows', 'headerCols', 'rows')
    ) then
      return -1;
    end if;
    if v_type = 'tableCell' and exists (
      select 1 from jsonb_object_keys(p_node) as k
       where k not in ('type', 'props', 'content')
    ) then
      return -1;
    end if;
  end if;

  for v_key, v_value in select key, value from jsonb_each(p_node) loop
    if v_key in ('url', 'href', 'src') then
      -- Empty url is a media placeholder the editor itself creates;
      -- href/src must be set. All must pass the blog URL rule, which
      -- rejects javascript:, data:, http:, //host, backslashes,
      -- whitespace/controls and credential URLs.
      if jsonb_typeof(v_value) <> 'string'
         or not public.blog_url_is_valid(nullif(v_value #>> '{}', ''))
         or (v_key in ('href', 'src') and coalesce(v_value #>> '{}', '') = '') then
        return -1;
      end if;
    elsif v_key = 'children' then
      if jsonb_typeof(v_value) <> 'array' then
        return -1;
      end if;
    elsif v_key = 'props' then
      if jsonb_typeof(v_value) <> 'object' then
        return -1;
      end if;
      if exists (
        select 1 from jsonb_object_keys(v_value) as k
         where k not in (
           'backgroundColor', 'textColor', 'textAlignment', 'level',
           'isToggleable', 'checked', 'start', 'previewWidth',
           'language', 'name', 'url', 'caption', 'colspan', 'rowspan'
         )
      ) then
        return -1;
      end if;
      -- Prop values are scalars with known ranges/enums, never nested
      -- objects, arrays or markup-bearing strings.
      if exists (
        select 1 from jsonb_each(v_value) as prop
         where jsonb_typeof(prop.value) not in ('string', 'number', 'boolean')
            or (prop.key in ('backgroundColor', 'textColor')
                and coalesce(prop.value #>> '{}', '') not in (
                  'default', 'gray', 'brown', 'red', 'orange', 'yellow',
                  'green', 'blue', 'purple', 'pink'))
            or (prop.key = 'textAlignment'
                and coalesce(prop.value #>> '{}', '') not in (
                  'left', 'center', 'right', 'justify'))
            or (prop.key = 'level'
                and (case when jsonb_typeof(prop.value) = 'number'
                          then (prop.value #>> '{}')::numeric
                          else -1 end) not between 1 and 6)
            or (prop.key = 'level'
                and jsonb_typeof(prop.value) = 'number'
                and (prop.value #>> '{}')::numeric
                    <> trunc((prop.value #>> '{}')::numeric))
            or (prop.key in ('isToggleable', 'checked')
                and jsonb_typeof(prop.value) <> 'boolean')
            or (prop.key = 'previewWidth'
                and ((case when jsonb_typeof(prop.value) = 'number'
                           then (prop.value #>> '{}')::numeric
                           else -1 end) <= 0
                     or (case when jsonb_typeof(prop.value) = 'number'
                              then (prop.value #>> '{}')::numeric
                              else -1 end) > 10000))
            or (prop.key in ('start', 'colspan', 'rowspan')
                and (case when jsonb_typeof(prop.value) = 'number'
                          then (prop.value #>> '{}')::numeric
                          else -1 end) not between 0 and 100000)
            or (prop.key in ('start', 'colspan', 'rowspan')
                and jsonb_typeof(prop.value) = 'number'
                and (prop.value #>> '{}')::numeric
                    <> trunc((prop.value #>> '{}')::numeric))
            or (prop.key = 'language'
                and coalesce(prop.value #>> '{}', '') !~ '^[A-Za-z0-9+#.-]{0,50}$')
            or (prop.key in ('name', 'caption')
                and (jsonb_typeof(prop.value) <> 'string'
                     or length(prop.value #>> '{}') > 1000))
      ) then
        return -1;
      end if;
    elsif v_key = 'styles' then
      if jsonb_typeof(v_value) <> 'object' then
        return -1;
      end if;
      if exists (
        select 1 from jsonb_each(v_value) as style
         where style.key not in (
                 'bold', 'italic', 'underline', 'strike', 'code',
                 'textColor', 'backgroundColor')
            or (style.key in ('textColor', 'backgroundColor')
                and coalesce(style.value #>> '{}', '') not in (
                  'default', 'gray', 'brown', 'red', 'orange', 'yellow',
                  'green', 'blue', 'purple', 'pink'))
            or (style.key not in ('textColor', 'backgroundColor')
                and jsonb_typeof(style.value) <> 'boolean')
      ) then
        return -1;
      end if;
    end if;

    v_child := public.blog_block_node_count(v_value, p_depth + 1);
    if v_child < 0 then
      return -1;
    end if;
    v_total := v_total + v_child;
    if v_total > 100000 then
      return -1;
    end if;
  end loop;
  return v_total;
end
$$;

create or replace function public.blog_blocks_are_valid(p_blocks jsonb)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select jsonb_typeof(p_blocks) = 'array'
     and jsonb_array_length(p_blocks) between 1 and 2000
     and public.blog_block_node_count(p_blocks, 0) >= 0
$$;

-- Stored body check: legacy plain-text bodies (no prefix) are left
-- alone, exactly as the blog renders them. A blocknote:v1 body must
-- parse and pass blog_blocks_are_valid, so an unsafe link or media
-- URL cannot be stored by bypassing the app.
create or replace function public.blog_body_blocks_are_valid(p_body text)
returns boolean
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_blocks jsonb;
begin
  if p_body is null or left(p_body, 12) <> 'blocknote:v1' then
    return true;
  end if;
  if substring(p_body from 13 for 1) <> E'\n' then
    return false;
  end if;
  begin
    v_blocks := substring(p_body from 14)::jsonb;
  exception when others then
    return false;
  end;
  return public.blog_blocks_are_valid(v_blocks);
end
$$;

revoke all on function public.blog_block_node_count(jsonb, integer) from public;
revoke all on function public.blog_blocks_are_valid(jsonb) from public;
revoke all on function public.blog_body_blocks_are_valid(text) from public;
grant execute on function public.blog_block_node_count(jsonb, integer)
  to authenticated, service_role;
grant execute on function public.blog_blocks_are_valid(jsonb)
  to authenticated, service_role;
grant execute on function public.blog_body_blocks_are_valid(text)
  to authenticated, service_role;

-- Preflight: abort on legacy data the new rules cannot accept, instead
-- of demoting statuses, wiping non-array fields or skipping the unique
-- slug index. The exception lists counts and example ids/slugs so the
-- operator can fix rows by hand and re-run. Nothing is changed yet
-- except added columns with defaults.
do $$
declare
  v_problems text[] := '{}';
  v_count bigint;
  v_examples text;
begin
  select count(*) into v_count from (
    select slug from public.blog_posts
     where slug is not null group by slug having count(*) > 1
  ) d;
  if v_count > 0 then
    select string_agg(slug, ', ' order by slug) into v_examples from (
      select slug from public.blog_posts
       where slug is not null group by slug having count(*) > 1
       order by slug limit 10
    ) d;
    v_problems := v_problems || format(
      '%s duplicate slug value(s), e.g. %s. Resolve duplicates by hand; the unique slug index is not optional.',
      v_count, v_examples);
  end if;

  select count(*), string_agg(id::text, ', ') into v_count, v_examples from (
    select id from public.blog_posts
     where slug is null or slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(slug) > 200
     limit 10
  ) t;
  if v_count > 0 then
    v_problems := v_problems || format(
      'rows with null or malformed slug (want ^[a-z0-9]+(-[a-z0-9]+)*$, max 200 chars), e.g. post id(s) %s.',
      v_examples);
  end if;

  select count(*), string_agg(distinct coalesce(status, '(null)'), ', ')
    into v_count, v_examples
    from public.blog_posts
   where status is null
      or status not in ('draft','in_review','approved','scheduled','published','archived','trash');
  if v_count > 0 then
    v_problems := v_problems || format(
      '%s row(s) with unknown status value(s): %s. Map them to a workflow status by hand; this migration does not demote them.',
      v_count, v_examples);
  end if;

  select count(*) into v_count from public.blog_posts
   where (faq is not null and jsonb_typeof(faq) <> 'array')
      or (reference_links is not null and jsonb_typeof(reference_links) <> 'array');
  if v_count > 0 then
    v_problems := v_problems || format(
      '%s row(s) with non-array faq or reference_links. Convert them to arrays by hand; this migration does not wipe them.',
      v_count);
  end if;

  select count(*) into v_count from public.blog_posts p
   where (p.tags is not null and (
            cardinality(p.tags) > 20
            or exists (select 1 from unnest(p.tags) t
                        where t is null or length(t) not between 1 and 60
                           or t ~ '[[:cntrl:]]')))
      or (jsonb_typeof(p.faq) = 'array' and (
            jsonb_array_length(p.faq) > 30
            or pg_column_size(p.faq) > 131072
            or exists (select 1 from jsonb_array_elements(p.faq) item
                        where jsonb_typeof(item) <> 'object'
                           or jsonb_typeof(item -> 'question') is distinct from 'string'
                           or jsonb_typeof(item -> 'answer') is distinct from 'string'
                           or length(btrim(item ->> 'question')) not between 1 and 300
                           or length(btrim(item ->> 'answer')) not between 1 and 2000)))
      or (jsonb_typeof(p.reference_links) = 'array' and (
            jsonb_array_length(p.reference_links) > 50
            or pg_column_size(p.reference_links) > 131072
            or exists (select 1 from jsonb_array_elements(p.reference_links) item
                        where jsonb_typeof(item) <> 'object'
                           or jsonb_typeof(item -> 'label') is distinct from 'string'
                           or jsonb_typeof(item -> 'url') is distinct from 'string'
                           or length(btrim(item ->> 'label')) not between 1 and 300
                           or not public.blog_url_is_valid(item ->> 'url'))));
  if v_count > 0 then
    v_problems := v_problems || format(
      '%s row(s) with tags/faq/reference_links outside the app caps (tags max 20 of 1-60 chars, faq max 30 items, references max 50 items with https:// or site-relative URLs). Fix by hand.',
      v_count);
  end if;

  select count(*) into v_count from public.blog_posts p
   where not public.blog_url_is_valid(case when btrim(p.cover_image) = '' then null else p.cover_image end)
      or not public.blog_url_is_valid(case when btrim(p.cta_url) = '' then null else p.cta_url end)
      or not public.blog_url_is_valid(case when btrim(p.author_avatar_url) = '' then null else p.author_avatar_url end)
      or not public.blog_url_is_valid(case when btrim(p.author_url) = '' then null else p.author_url end)
      or not public.blog_url_is_valid(case when btrim(p.canonical_url) = '' then null else p.canonical_url end)
      or not public.blog_url_is_valid(case when btrim(p.og_image_url) = '' then null else p.og_image_url end);
  if v_count > 0 then
    v_problems := v_problems || format(
      '%s row(s) with a cover/CTA/avatar/author/canonical/OG URL that is not https:// or site-relative (/path). Fix by hand; http:, javascript:, data: and //host are rejected.',
      v_count);
  end if;

  select count(*) into v_count from public.blog_posts
   where body is not null and pg_column_size(body) > 1048576;
  if v_count > 0 then
    v_problems := v_problems || format(
      '%s row(s) with body over 1 MiB (1048576 bytes). Shorten by hand.', v_count);
  end if;

  select count(*) into v_count from public.blog_posts
   where not public.blog_body_blocks_are_valid(body);
  if v_count > 0 then
    v_problems := v_problems || format(
      '%s row(s) with a BlockNote body that has unknown block types/props or a link/media URL that is not https:// or site-relative (never //host, javascript:, data:, http: or credential URLs). Fix the article body by hand; this migration does not rewrite content.',
      v_count);
  end if;

  if cardinality(v_problems) > 0 then
    raise exception 'Blog-admin migration preflight failed, no rows changed: %',
      array_to_string(v_problems, ' ')
      using errcode = '23514';
  end if;
end
$$;

-- Safe normalisations only: nulls to defaults and blank URL strings to
-- null. No status, slug or content value is rewritten here; anything
-- ambiguous aborted above.
update public.blog_posts set tags = '{}' where tags is null;
update public.blog_posts set faq = '[]'::jsonb where faq is null;
update public.blog_posts set reference_links = '[]'::jsonb where reference_links is null;
update public.blog_posts set cover_image = null where btrim(cover_image) = '';
update public.blog_posts set cta_url = null where btrim(cta_url) = '';
update public.blog_posts set author_avatar_url = null where btrim(author_avatar_url) = '';
update public.blog_posts set author_url = null where btrim(author_url) = '';
update public.blog_posts set canonical_url = null where btrim(canonical_url) = '';
update public.blog_posts set og_image_url = null where btrim(og_image_url) = '';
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
-- other project are unknown, so drop by inspection, then add ours. The
-- preflight above has already verified every stored status is in the
-- new set, so this cannot strand a row; it only narrows future writes
-- to the workflow statuses, which is the point of the migration.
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

-- Unique, non-null slug. The preflight already aborted on duplicates,
-- nulls and malformed slugs, so this is unconditional: silently skipping
-- the index would leave slug collisions possible through direct writes.
alter table public.blog_posts alter column slug set not null;

do $$
begin
  if exists (
    select 1 from pg_index i
      join pg_class c on c.oid = i.indexrelid
     where c.relname = 'blog_posts_slug_key' and not i.indisunique
  ) then
    raise exception 'An index named blog_posts_slug_key exists but is not unique. Drop or rename it, then re-run this migration.';
  end if;
end
$$;

create unique index if not exists blog_posts_slug_key on public.blog_posts (slug);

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

-- Content validation for EVERY writer, including direct PostgREST calls
-- and service-role jobs: app-side validation in src/actions/blog.ts can
-- be bypassed, this cannot. Mirrors the app caps (parseTags/parseFaq/
-- parseReferences in src/lib/blog-admin.ts, cleanUrl in
-- src/actions/blog.ts). The article body column is `body` (BlockNote
-- JSON text), capped at 1 MiB.
create or replace function public.blog_posts_validate_content()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  item jsonb;
  tag text;
begin
  if new.slug is null or new.slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
     or length(new.slug) > 200 then
    raise exception 'slug must match ^[a-z0-9]+(-[a-z0-9]+)*$ and be at most 200 characters.'
      using errcode = '23514';
  end if;

  if not public.blog_url_is_valid(new.cover_image)
     or not public.blog_url_is_valid(new.cta_url)
     or not public.blog_url_is_valid(new.author_avatar_url)
     or not public.blog_url_is_valid(new.author_url)
     or not public.blog_url_is_valid(new.canonical_url)
     or not public.blog_url_is_valid(new.og_image_url) then
    raise exception 'cover_image, cta_url, author_avatar_url, author_url, canonical_url and og_image_url must be null, an https:// URL, or a site-relative /path (never //host, javascript:, data:, http: or credential URLs).'
      using errcode = '23514';
  end if;

  if new.body is not null and pg_column_size(new.body) > 1048576 then
    raise exception 'body exceeds 1 MiB (1048576 bytes).' using errcode = '23514';
  end if;

  if not public.blog_body_blocks_are_valid(new.body) then
    raise exception 'body contains an unsupported block type/property or a link/media URL that is not https:// or site-relative (never //host, javascript:, data:, http: or credential URLs).'
      using errcode = '23514';
  end if;

  if new.tags is null or cardinality(new.tags) > 20 then
    raise exception 'tags must be an array of at most 20 items.' using errcode = '23514';
  end if;
  for tag in select unnest(new.tags) loop
    if tag is null or length(tag) not between 1 and 60 or tag ~ '[[:cntrl:]]' then
      raise exception 'each tag must be 1 to 60 characters with no control characters.'
        using errcode = '23514';
    end if;
  end loop;

  if new.faq is null or jsonb_typeof(new.faq) <> 'array'
     or jsonb_array_length(new.faq) > 30 or pg_column_size(new.faq) > 131072 then
    raise exception 'faq must be an array of at most 30 items.' using errcode = '23514';
  end if;
  for item in select value from jsonb_array_elements(new.faq) loop
    if jsonb_typeof(item) <> 'object'
       or jsonb_typeof(item -> 'question') is distinct from 'string'
       or jsonb_typeof(item -> 'answer') is distinct from 'string'
       or length(btrim(item ->> 'question')) not between 1 and 300
       or length(btrim(item ->> 'answer')) not between 1 and 2000 then
      raise exception 'each faq item needs a question (1-300 chars) and an answer (1-2000 chars).'
        using errcode = '23514';
    end if;
  end loop;

  if new.reference_links is null or jsonb_typeof(new.reference_links) <> 'array'
     or jsonb_array_length(new.reference_links) > 50
     or pg_column_size(new.reference_links) > 131072 then
    raise exception 'reference_links must be an array of at most 50 items.'
      using errcode = '23514';
  end if;
  for item in select value from jsonb_array_elements(new.reference_links) loop
    if jsonb_typeof(item) <> 'object'
       or jsonb_typeof(item -> 'label') is distinct from 'string'
       or jsonb_typeof(item -> 'url') is distinct from 'string'
       or length(btrim(item ->> 'label')) not between 1 and 300
       or not public.blog_url_is_valid(item ->> 'url') then
      raise exception 'each reference_links item needs a label (1-300 chars) and an https:// or site-relative url.'
        using errcode = '23514';
    end if;
  end loop;

  return new;
end
$$;

drop trigger if exists trg_blog_posts_validate_content on public.blog_posts;
create trigger trg_blog_posts_validate_content
  before insert or update on public.blog_posts
  for each row execute function public.blog_posts_validate_content();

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

  -- Scheduling integrity for direct PostgREST writes too, checked on
  -- EVERY authenticated insert/update, not only on transitions, so an
  -- edit cannot quietly move a scheduled date into the past or
  -- future-date a published post. Consequences, deliberately:
  --   * editing a scheduled post after its due time (before promotion
  --     ran) fails until it is published or rescheduled to the future;
  --   * a legacy published row with published_at null (still publicly
  --     readable) must be given a date on its next authenticated edit;
  --     the app does this automatically on save. The views-increment
  --     path above is exempt, so counting views never needs a date.
  -- Promotion (publish_due_blog_posts) runs with no JWT subject and is
  -- exempt above; it only promotes scheduled rows whose published_at is
  -- set and due, so promoted rows satisfy the published rule anyway.
  if tg_op in ('INSERT', 'UPDATE') then
    if new.status = 'scheduled'
       and (new.published_at is null or new.published_at <= now()) then
      raise exception 'A scheduled post needs a published_at in the future. Publish it or reschedule it.'
        using errcode = '23514';
    end if;
    if new.status = 'published'
       and (new.published_at is null
            or new.published_at > now() + interval '1 minute') then
      raise exception 'A published post needs a published_at that is set and not in the future; use scheduled for a future date.'
        using errcode = '23514';
    end if;
  end if;

  v_role := public.blog_current_role();

  if tg_op = 'INSERT' then
    -- Server timestamps only: a client-supplied created_at must not
    -- future-date (or backdate) a post in listings.
    new.created_at := now();
    new.updated_at := now();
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
    if v_role = 'super_admin' and old.status = 'trash' then
      return old;
    end if;
    if v_role = 'super_admin' then
      raise exception 'Move the post to Trash first, then delete it permanently from Trash.'
        using errcode = '42501';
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

-- Trash-first is enforced in RLS as well as the guard trigger: even a
-- Publisher cannot delete a live post through direct PostgREST calls.
create policy blog_posts_publisher_delete on public.blog_posts
  for delete to authenticated
  using (public.blog_is_publisher() and status = 'trash');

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
  title text check (title is null or length(title) <= 300),
  status text check (status is null or status in
    ('draft','in_review','approved','scheduled','published','archived','trash')),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object')
    check (pg_column_size(snapshot) <= 1048576),
  -- Server time only: a BEFORE INSERT trigger forces created_at to
  -- now(), and seq is a generated identity a client cannot supply.
  -- Pruning orders by seq (insertion order), so a direct PostgREST
  -- insert dated year 9999 cannot poison the history and prune out
  -- legitimate versions.
  created_at timestamptz not null default now(),
  seq bigint generated always as identity
);

-- For a table an earlier draft created without seq. Existing rows get
-- sequence values in physical order; future-dated rows are clamped
-- below, before the immutability trigger exists.
alter table public.blog_post_versions
  add column if not exists seq bigint generated always as identity;
-- Dropped first so a re-run can still clamp; recreated below.
drop trigger if exists trg_blog_post_versions_guard on public.blog_post_versions;
update public.blog_post_versions set created_at = now()
 where created_at > now();

-- Same caps as named constraints, for a table an earlier draft created.
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'blog_post_versions_snapshot_size_check'
                    and conrelid = 'public.blog_post_versions'::regclass) then
    alter table public.blog_post_versions
      add constraint blog_post_versions_snapshot_size_check
      check (pg_column_size(snapshot) <= 1048576);
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'blog_post_versions_status_check'
                    and conrelid = 'public.blog_post_versions'::regclass) then
    alter table public.blog_post_versions
      add constraint blog_post_versions_status_check
      check (status is null or status in
        ('draft','in_review','approved','scheduled','published','archived','trash'));
  end if;
end
$$;

-- A versions table from an earlier draft must not already hold unsafe
-- snapshots: abort rather than keep a poisoned history. (On a fresh
-- table this is a no-op.)
do $$
begin
  if exists (
    select 1 from public.blog_post_versions v
     where (v.snapshot ? 'blocks'
            and not public.blog_blocks_are_valid(v.snapshot -> 'blocks'))
        or not public.blog_url_is_valid(nullif(v.snapshot ->> 'cover_image', ''))
        or not public.blog_url_is_valid(nullif(v.snapshot ->> 'cta_url', ''))
        or not public.blog_url_is_valid(nullif(v.snapshot ->> 'author_avatar_url', ''))
        or not public.blog_url_is_valid(nullif(v.snapshot ->> 'author_url', ''))
        or not public.blog_url_is_valid(nullif(v.snapshot ->> 'canonical_url', ''))
        or not public.blog_url_is_valid(nullif(v.snapshot ->> 'og_image_url', ''))
  ) then
    raise exception 'blog_post_versions already contains snapshots with unsafe block or URL content. Inspect and remove those rows by hand, then re-run this migration.'
      using errcode = '23514';
  end if;
end
$$;

create unique index if not exists blog_post_versions_seq_key
  on public.blog_post_versions (seq);
create index if not exists blog_post_versions_post_seq_idx
  on public.blog_post_versions (post_id, seq desc);
create index if not exists blog_post_versions_post_created_idx
  on public.blog_post_versions (post_id, created_at desc);

alter table public.blog_post_versions enable row level security;

-- Read: a Publisher reads every version. An Editor reads versions they
-- created, plus versions of posts in a status Editors may edit
-- (draft/in_review/archived). An Editor therefore cannot read a
-- Publisher's unpublished edits to a live published post.
drop policy if exists blog_post_versions_editor_select on public.blog_post_versions;
create policy blog_post_versions_editor_select on public.blog_post_versions
  for select to authenticated
  using (
    public.blog_is_publisher()
    or (
      public.blog_is_editor_or_publisher()
      and (
        created_by = auth.uid()
        or exists (
          select 1 from public.blog_posts bp
           where bp.id = blog_post_versions.post_id
             and bp.status in ('draft', 'in_review', 'archived')
        )
      )
    )
  );

-- Insert: as yourself, and an Editor only for a post in a status
-- Editors may edit, so an Editor cannot spam versions onto a live post
-- and prune out a Publisher's history. A Publisher may insert for any.
drop policy if exists blog_post_versions_editor_insert on public.blog_post_versions;
create policy blog_post_versions_editor_insert on public.blog_post_versions
  for insert to authenticated
  with check (
    created_by = auth.uid()
    and (
      public.blog_is_publisher()
      or (
        public.blog_is_editor_or_publisher()
        and exists (
          select 1 from public.blog_posts bp
           where bp.id = blog_post_versions.post_id
             and bp.status in ('draft', 'in_review', 'archived')
        )
      )
    )
  );

-- No UPDATE policy: versions are immutable. Delete is Publisher, or the
-- creator pruning their own autosaves. The prune trigger below keeps
-- the latest 50 per post regardless of who asks.
drop policy if exists blog_post_versions_delete on public.blog_post_versions;
create policy blog_post_versions_delete on public.blog_post_versions
  for delete to authenticated
  using (
    public.blog_is_publisher()
    or (public.blog_is_editor_or_publisher() and created_by = auth.uid())
  );

revoke all on public.blog_post_versions from anon;
-- Column-level INSERT: authenticated clients cannot supply id,
-- created_at or seq at all (the guard trigger below also forces
-- server values for writers that bypass column grants). No UPDATE
-- grant: versions are immutable.
revoke insert, update on public.blog_post_versions from authenticated;
grant select, delete on public.blog_post_versions to authenticated;
grant insert (post_id, created_by, source, title, status, snapshot)
  on public.blog_post_versions to authenticated;

-- Version guard for every writer, including direct PostgREST and
-- service-role: server-generated id and timestamp (client values are
-- ignored, never trusted), immutable rows, snapshot blocks and URL
-- fields validated like a manual save, and created_by pinned to the
-- caller when there is one. Together with seq-ordered pruning below,
-- no client can future-date a version to survive pruning while
-- legitimate history is deleted.
create or replace function public.blog_post_versions_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'Blog post versions are immutable.' using errcode = '42501';
  end if;
  new.id := gen_random_uuid();
  new.created_at := now();
  if auth.uid() is not null and new.created_by is distinct from auth.uid() then
    raise exception 'created_by must be the signed-in user.' using errcode = '42501';
  end if;
  if (select count(*) from jsonb_object_keys(new.snapshot)) > 50 then
    raise exception 'Version snapshot has too many fields.' using errcode = '23514';
  end if;
  if new.snapshot ? 'blocks'
     and not public.blog_blocks_are_valid(new.snapshot -> 'blocks') then
    raise exception 'Version snapshot contains an unsupported block type/property or a link/media URL that is not https:// or site-relative (never //host, javascript:, data:, http: or credential URLs).'
      using errcode = '23514';
  end if;
  if not public.blog_url_is_valid(nullif(new.snapshot ->> 'cover_image', ''))
     or not public.blog_url_is_valid(nullif(new.snapshot ->> 'cta_url', ''))
     or not public.blog_url_is_valid(nullif(new.snapshot ->> 'author_avatar_url', ''))
     or not public.blog_url_is_valid(nullif(new.snapshot ->> 'author_url', ''))
     or not public.blog_url_is_valid(nullif(new.snapshot ->> 'canonical_url', ''))
     or not public.blog_url_is_valid(nullif(new.snapshot ->> 'og_image_url', '')) then
    raise exception 'Version snapshot URL fields must be empty, an https:// URL, or a site-relative /path (never //host, javascript:, data:, http: or credential URLs).'
      using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function public.blog_post_versions_guard() from public;

drop trigger if exists trg_blog_post_versions_guard on public.blog_post_versions;
create trigger trg_blog_post_versions_guard
  before insert or update on public.blog_post_versions
  for each row execute function public.blog_post_versions_guard();

-- Spam bound in the database, not only in the app: every insert prunes
-- the post back to its latest 50 versions by insertion sequence (seq),
-- never by a client-supplied timestamp, whoever created the older
-- ones. Security definer so an Editor's autosave can prune rows the
-- delete policy would not let them touch. Insert itself is already
-- limited by policy to Editors/Publishers with created_by = auth.uid(),
-- and each snapshot is capped at 1 MiB above, so storage per post is
-- bounded at about 50 MiB worst case and far less in practice.
create or replace function public.blog_post_versions_prune()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.blog_post_versions v
   where v.post_id = new.post_id
     and v.id not in (
       select id from public.blog_post_versions
        where post_id = new.post_id
        order by seq desc
        limit 50
     );
  return new;
end
$$;

revoke all on function public.blog_post_versions_prune() from public;

drop trigger if exists trg_blog_post_versions_prune on public.blog_post_versions;
create trigger trg_blog_post_versions_prune
  after insert on public.blog_post_versions
  for each row execute function public.blog_post_versions_prune();

-- ---------------------------------------------------------------------
-- 7. Slug redirects (old slug -> current slug, for 301s on the blog)
-- ---------------------------------------------------------------------
create table if not exists public.blog_slug_redirects (
  id uuid primary key default gen_random_uuid(),
  post_id uuid references public.blog_posts(id) on delete cascade,
  old_slug text not null unique
    check (old_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(old_slug) <= 200),
  new_slug text not null
    check (new_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(new_slug) <= 200),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (old_slug <> new_slug)
);

create index if not exists blog_slug_redirects_new_slug_idx
  on public.blog_slug_redirects (new_slug);

-- Same strict slug checks as named constraints, for a table an earlier
-- draft created with the looser pattern.
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'blog_slug_redirects_old_slug_check'
                    and conrelid = 'public.blog_slug_redirects'::regclass) then
    alter table public.blog_slug_redirects
      add constraint blog_slug_redirects_old_slug_check
      check (old_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(old_slug) <= 200);
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'blog_slug_redirects_new_slug_check'
                    and conrelid = 'public.blog_slug_redirects'::regclass) then
    alter table public.blog_slug_redirects
      add constraint blog_slug_redirects_new_slug_check
      check (new_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(new_slug) <= 200);
  end if;
end
$$;

alter table public.blog_slug_redirects enable row level security;

-- Public read is only for redirects whose target is a live, due,
-- published post, which is the only case the public blog may 301.
-- Redirects to drafts or scheduled posts stay invisible to anon, so
-- they cannot leak an unpublished slug. Editors/Publishers read all
-- rows through the editor policy below (needed to flatten chains and
-- clear stale rows).
drop policy if exists blog_slug_redirects_public_read on public.blog_slug_redirects;
create policy blog_slug_redirects_public_read on public.blog_slug_redirects
  for select to anon, authenticated
  using (
    exists (
      select 1 from public.blog_posts bp
       where bp.slug = blog_slug_redirects.new_slug
         and bp.status = 'published'
         and (bp.published_at is null or bp.published_at <= now())
    )
  );

drop policy if exists blog_slug_redirects_editor_select on public.blog_slug_redirects;
create policy blog_slug_redirects_editor_select on public.blog_slug_redirects
  for select to authenticated
  using (public.blog_is_editor_or_publisher());

-- Insert: Editors/Publishers, as themselves, only for a target post
-- that exists (and matches post_id when one is given, which the app
-- always gives), and never from a slug a post currently owns, so a
-- redirect cannot shadow a live or draft article. This also makes
-- cycles uncreatable through RLS alone: new_slug is always a post slug
-- and old_slug never is. The trigger below is the backstop for writes
-- that bypass RLS.
drop policy if exists blog_slug_redirects_editor_insert on public.blog_slug_redirects;
create policy blog_slug_redirects_editor_insert on public.blog_slug_redirects
  for insert to authenticated
  with check (
    public.blog_is_editor_or_publisher()
    and created_by = auth.uid()
    and not exists (
      select 1 from public.blog_posts bp
       where bp.slug = blog_slug_redirects.old_slug
    )
    and exists (
      select 1 from public.blog_posts bp
       where bp.slug = blog_slug_redirects.new_slug
         and (blog_slug_redirects.post_id is null
              or bp.id = blog_slug_redirects.post_id)
    )
  );

-- Update/delete: the creator, or a Publisher for any row. An Editor
-- cannot rewrite or remove another editor's redirects, and cannot
-- reassign created_by. The same target/old-slug rules apply on update,
-- which the app's chain-flattening satisfies (it retargets rows to the
-- post's new live slug).
drop policy if exists blog_slug_redirects_editor_update on public.blog_slug_redirects;
create policy blog_slug_redirects_editor_update on public.blog_slug_redirects
  for update to authenticated
  using (
    public.blog_is_publisher()
    or (public.blog_is_editor_or_publisher() and created_by = auth.uid())
  )
  with check (
    public.blog_is_editor_or_publisher()
    and (public.blog_is_publisher() or created_by = auth.uid())
    and not exists (
      select 1 from public.blog_posts bp
       where bp.slug = blog_slug_redirects.old_slug
    )
    and exists (
      select 1 from public.blog_posts bp
       where bp.slug = blog_slug_redirects.new_slug
         and (blog_slug_redirects.post_id is null
              or bp.id = blog_slug_redirects.post_id)
    )
  );

drop policy if exists blog_slug_redirects_publisher_delete on public.blog_slug_redirects;
drop policy if exists blog_slug_redirects_delete on public.blog_slug_redirects;
create policy blog_slug_redirects_delete on public.blog_slug_redirects
  for delete to authenticated
  using (
    public.blog_is_publisher()
    or (public.blog_is_editor_or_publisher() and created_by = auth.uid())
  );

-- Cycle backstop for any writer, including service-role: following
-- new_slug -> old_slug links from the proposed target must never come
-- back to the proposed old_slug. Bounded walk; the table is small.
create or replace function public.blog_slug_redirects_no_cycle()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_slug text := new.new_slug;
  v_next text;
  v_hops integer := 0;
begin
  loop
    if v_slug = new.old_slug then
      raise exception 'Slug redirect % -> % would create a cycle.', new.old_slug, new.new_slug
        using errcode = '23514';
    end if;
    select r.new_slug into v_next
      from public.blog_slug_redirects r
     where r.old_slug = v_slug
       and (tg_op = 'INSERT' or r.id <> new.id);
    exit when v_next is null;
    v_slug := v_next;
    v_hops := v_hops + 1;
    if v_hops > 50 then
      raise exception 'Slug redirect chain from % is too long or cyclic.', new.new_slug
        using errcode = '23514';
    end if;
  end loop;
  return new;
end
$$;

revoke all on function public.blog_slug_redirects_no_cycle() from public;

drop trigger if exists trg_blog_slug_redirects_no_cycle on public.blog_slug_redirects;
create trigger trg_blog_slug_redirects_no_cycle
  before insert or update on public.blog_slug_redirects
  for each row execute function public.blog_slug_redirects_no_cycle();

revoke insert, update, delete on public.blog_slug_redirects from anon;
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
  'Autosave/manual-save snapshots of blog_posts editor state. Immutable; id and created_at are server-generated (client values ignored); snapshot capped at 1 MiB with validated blocks/URLs; latest 50 kept per post by insertion sequence (seq), never by client timestamps.';
comment on table public.blog_slug_redirects is
  'Old blog slug -> current slug. Public read only when the target is published and due; the public blog should 301 old_slug to /blog/new_slug in that case.';
comment on column public.blog_posts.views_count is
  'Raw view increments via increment_blog_post_views(slug) RPC. Not unique visitors; can be inflated by anon callers.';
comment on column public.blog_posts.status is
  'Workflow: draft, in_review, approved, scheduled (future published_at), published, archived, trash. admin=Editor, super_admin=Publisher.';
