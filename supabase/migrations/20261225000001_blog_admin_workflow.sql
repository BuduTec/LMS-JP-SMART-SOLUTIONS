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
-- reference_links; malformed tags/faq/reference items; text fields
-- over the app caps; URL fields that are not https:// with a public
-- host or site-relative (/path, never //host, credentials, or
-- private/localhost destinations); a BlockNote body outside the
-- editor shape or with unsafe link/media URLs; a body over 1 MiB; or
-- (section 6) a stored version snapshot outside the strict editor
-- shape. It never silently demotes a status or wipes a field.
-- Fix the listed rows by hand and re-run. After a successful run the
-- content-validation trigger keeps new writes inside those rules, so a
-- re-run passes the same preflight. Writers outside this app (the blog
-- project, service-role jobs) must also use https:// (public host) or
-- site-relative URLs and lowercase hyphenated slugs, or their writes
-- will be rejected.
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
-- REDIRECTS: written only by the slug-rename trigger; authenticated
-- clients have no write grant on blog_slug_redirects, so a redirect
-- cannot be fabricated through direct PostgREST calls. Chains are
-- flattened on rename and public read follows the whole chain to a
-- published, due post.
--
-- VERSIONS: strict snapshot shape, server id/timestamp, rate-limited
-- (1 per post per user per 10s, 240 per user per hour), retention
-- latest 50 by insertion sequence plus latest 20 non-autosave.
--
-- SCHEDULING: status='scheduled' with a future published_at. Promotion to
-- published happens via publish_due_blog_posts(), which revalidates
-- each due post at publish time and leaves a post that no longer
-- validates scheduled (with a NOTICE) instead of publishing it or
-- blocking the rest. It is called by (in order of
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
-- null, an https:// URL with a public host, or a site-relative path
-- with a single leading slash. Protocol-relative (//host),
-- javascript:, data:, http:, credential URLs (user:pass@host),
-- backslashes, whitespace, control characters and markup delimiters
-- are rejected, and so are private/reserved destinations: localhost,
-- *.local / *.internal / *.intranet / *.home / *.lan / *.corp /
-- *.onion, single-label intranet names, and private, loopback,
-- link-local (169.254.169.254 metadata), CGNAT, benchmarking,
-- documentation, multicast and reserved IP literals in dotted, short
-- (127.1), integer (2130706433), hex (0x7f000001), octal-looking or
-- IPv6 (including IPv4-mapped) form. A stored cover/OG/canonical/
-- media/link URL therefore cannot point a reader, crawler or
-- server-side fetcher at a private network. A public hostname that
-- resolves privately (DNS rebinding) cannot be detected by a string
-- rule; anything fetching these URLs server-side must resolve and
-- pin-check. Mirrors isValidBlogUrl() in src/lib/blog-admin.ts.
create or replace function public.blog_ipv4_is_public(p_parts integer[])
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(array_length(p_parts, 1), 0) = 4
     and p_parts[1] between 1 and 223
     and p_parts[2] between 0 and 255
     and p_parts[3] between 0 and 255
     and p_parts[4] between 0 and 255
     and p_parts[1] not in (10, 127)
     and not (p_parts[1] = 100 and p_parts[2] between 64 and 127)
     and not (p_parts[1] = 169 and p_parts[2] = 254)
     and not (p_parts[1] = 172 and p_parts[2] between 16 and 31)
     and not (p_parts[1] = 192 and p_parts[2] = 0 and p_parts[3] in (0, 2))
     and not (p_parts[1] = 192 and p_parts[2] = 88 and p_parts[3] = 99)
     and not (p_parts[1] = 192 and p_parts[2] = 168)
     and not (p_parts[1] = 198 and p_parts[2] in (18, 19))
     and not (p_parts[1] = 198 and p_parts[2] = 51 and p_parts[3] = 100)
     and not (p_parts[1] = 203 and p_parts[2] = 0 and p_parts[3] = 113)
$$;

create or replace function public.blog_host_is_public(p_host text)
returns boolean
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_host text := regexp_replace(lower(coalesce(p_host, '')), '\.$', '');
  v_inner text;
  v_labels text[];
  v_label text;
  v_first integer;
  v_mapped text[];
begin
  if v_host = '' or length(v_host) > 253 then
    return false;
  end if;

  if left(v_host, 1) = '[' then
    if right(v_host, 1) <> ']' then
      return false;
    end if;
    v_inner := substring(v_host from 2 for length(v_host) - 2);
    if v_inner !~ '^[0-9a-f:.]+$' or position(':' in v_inner) = 0 then
      return false;
    end if;
    if v_inner in ('::', '::1') then
      return false;
    end if;
    v_first := case
      when left(v_inner, 2) = '::' then 0
      else ('x' || lpad(split_part(v_inner, ':', 1), 4, '0'))::bit(16)::integer
    end;
    if (v_first & 65472) = 65152 then return false; end if; -- fe80::/10
    if (v_first & 65024) = 64512 then return false; end if; -- fc00::/7
    if (v_first & 65280) = 65280 then return false; end if; -- ff00::/8
    if v_inner like '2001:db8:%' or v_inner = '2001:db8::' then
      return false;
    end if;
    v_mapped := regexp_match(v_inner, '^(?:::ffff:|64:ff9b::)(\d+)\.(\d+)\.(\d+)\.(\d+)$');
    if v_mapped is not null then
      return public.blog_ipv4_is_public(
        array[v_mapped[1]::integer, v_mapped[2]::integer,
              v_mapped[3]::integer, v_mapped[4]::integer]);
    end if;
    v_mapped := regexp_match(v_inner, '^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$');
    if v_mapped is not null then
      v_first := ('x' || lpad(v_mapped[1], 4, '0'))::bit(16)::integer;
      return public.blog_ipv4_is_public(array[
        v_first >> 8, v_first & 255,
        (('x' || lpad(v_mapped[2], 4, '0'))::bit(16)::integer) >> 8,
        (('x' || lpad(v_mapped[2], 4, '0'))::bit(16)::integer) & 255]);
    end if;
    if v_inner like '::ffff:%' or v_inner like '64:ff9b:%' then
      return false;
    end if;
    return true;
  end if;

  if position(':' in v_host) > 0 or position('@' in v_host) > 0
     or position('_' in v_host) > 0 then
    return false;
  end if;
  v_labels := string_to_array(v_host, '.');

  -- Numeric forms are IP encodings browsers resolve; only a canonical
  -- public dotted quad is accepted.
  if not exists (
    select 1 from unnest(v_labels) as label
     where label !~ '^(0x[0-9a-f]+|[0-9]+)$'
  ) then
    if array_length(v_labels, 1) <> 4 then
      return false;
    end if;
    foreach v_label in array v_labels loop
      if left(v_label, 2) = '0x'
         or (length(v_label) > 1 and left(v_label, 1) = '0') then
        return false;
      end if;
    end loop;
    return public.blog_ipv4_is_public(
      array[v_labels[1]::integer, v_labels[2]::integer,
            v_labels[3]::integer, v_labels[4]::integer]);
  end if;

  if array_length(v_labels, 1) < 2 then
    return false; -- single-label intranet name
  end if;
  foreach v_label in array v_labels loop
    if v_label !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' then
      return false;
    end if;
  end loop;
  if v_labels[array_length(v_labels, 1)] ~ '^[0-9]+$' then
    return false;
  end if;
  if v_labels[array_length(v_labels, 1)] in (
    'localhost', 'local', 'internal', 'intranet', 'home', 'lan',
    'corp', 'onion'
  ) then
    return false;
  end if;
  return true;
end
$$;

create or replace function public.blog_url_is_valid(p_url text)
returns boolean
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_match text[];
begin
  if p_url is null then
    return true;
  end if;
  if length(p_url) not between 1 and 1000
     or p_url ~ '[[:space:][:cntrl:]<>"]'
     or position('\' in p_url) > 0 then
    return false;
  end if;
  if p_url ~ '^/([^/].*)?$' then
    return true;
  end if;
  v_match := regexp_match(
    p_url,
    '^https://(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:([0-9]{1,5}))?([/?#].*)?$');
  if v_match is null then
    return false;
  end if;
  if v_match[3] is not null
     and v_match[3]::integer not between 1 and 65535 then
    return false;
  end if;
  return public.blog_host_is_public(v_match[1]);
end
$$;

-- Clean short text: length cap, no control characters except tab and
-- newlines (author bio is multiline). Mirrors isCleanShortString().
create or replace function public.blog_text_is_clean(p_value text, p_max integer)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_value is not null
     and length(p_value) <= p_max
     and regexp_replace(p_value, E'[\t\n\r]', '', 'g') !~ '[[:cntrl:]]'
$$;

revoke all on function public.blog_ipv4_is_public(integer[]) from public;
revoke all on function public.blog_host_is_public(text) from public;
revoke all on function public.blog_url_is_valid(text) from public;
revoke all on function public.blog_text_is_clean(text, integer) from public;
grant execute on function public.blog_ipv4_is_public(integer[])
  to anon, authenticated, service_role;
grant execute on function public.blog_host_is_public(text)
  to anon, authenticated, service_role;
grant execute on function public.blog_url_is_valid(text)
  to anon, authenticated, service_role;
grant execute on function public.blog_text_is_clean(text, integer)
  to anon, authenticated, service_role;

-- BlockNote document validation for direct writes. This is a
-- structural mirror of validateBlogBlocks() in src/lib/blog-admin.ts,
-- not a generic JSON walk: only the default BlockNote block types,
-- only the props each type may carry (with the same value rules),
-- inline content only where the editor puts it (text/link nodes, no
-- link inside a link), table content only in the table shape, media
-- and divider blocks with no content, bounded depth (11 list levels),
-- block count (2000) and inline/table node count (20000), and every
-- link/media URL https:// with a public host or site-relative.
-- Helpers return a node count, or -1 when invalid.
create or replace function public.blog_block_props_are_valid(
  p_type text, p_props jsonb)
returns boolean
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_allowed text[];
  v_key text;
  v_value jsonb;
begin
  v_allowed := case p_type
    when 'paragraph' then array['backgroundColor','textColor','textAlignment']
    when 'heading' then array['backgroundColor','textColor','textAlignment','level','isToggleable']
    when 'quote' then array['backgroundColor','textColor']
    when 'bulletListItem' then array['backgroundColor','textColor','textAlignment']
    when 'numberedListItem' then array['backgroundColor','textColor','textAlignment','start']
    when 'checkListItem' then array['backgroundColor','textColor','textAlignment','checked']
    when 'toggleListItem' then array['backgroundColor','textColor','textAlignment']
    when 'codeBlock' then array['language']
    when 'table' then array['textColor']
    when 'image' then array['textAlignment','backgroundColor','name','url','caption','previewWidth']
    when 'video' then array['textAlignment','backgroundColor','name','url','caption','previewWidth']
    when 'audio' then array['backgroundColor','name','url','caption']
    when 'file' then array['backgroundColor','name','url','caption']
    when 'divider' then array[]::text[]
    when 'tableCell' then array['colspan','rowspan','backgroundColor','textColor','textAlignment']
    else null
  end;
  if v_allowed is null or jsonb_typeof(p_props) <> 'object' then
    return false;
  end if;
  for v_key, v_value in select key, value from jsonb_each(p_props) loop
    if not (v_key = any (v_allowed)) then
      return false;
    end if;
    if v_key in ('backgroundColor', 'textColor') then
      if coalesce(v_value #>> '{}', '') not in (
        'default','gray','brown','red','orange','yellow','green',
        'blue','purple','pink') then
        return false;
      end if;
    elsif v_key = 'textAlignment' then
      if coalesce(v_value #>> '{}', '') not in
         ('left','center','right','justify') then
        return false;
      end if;
    elsif v_key = 'level' then
      if jsonb_typeof(v_value) <> 'number'
         or (v_value #>> '{}')::numeric <> trunc((v_value #>> '{}')::numeric)
         or (v_value #>> '{}')::numeric not between 1 and 6 then
        return false;
      end if;
    elsif v_key in ('isToggleable', 'checked') then
      if jsonb_typeof(v_value) <> 'boolean' then
        return false;
      end if;
    elsif v_key = 'start' then
      if jsonb_typeof(v_value) <> 'number'
         or (v_value #>> '{}')::numeric <> trunc((v_value #>> '{}')::numeric)
         or (v_value #>> '{}')::numeric not between 0 and 100000 then
        return false;
      end if;
    elsif v_key in ('colspan', 'rowspan') then
      if jsonb_typeof(v_value) <> 'number'
         or (v_value #>> '{}')::numeric <> trunc((v_value #>> '{}')::numeric)
         or (v_value #>> '{}')::numeric not between 1 and 50 then
        return false;
      end if;
    elsif v_key = 'previewWidth' then
      if jsonb_typeof(v_value) <> 'number'
         or (v_value #>> '{}')::numeric <= 0
         or (v_value #>> '{}')::numeric > 10000 then
        return false;
      end if;
    elsif v_key = 'language' then
      if jsonb_typeof(v_value) <> 'string'
         or (v_value #>> '{}') !~ '^[A-Za-z0-9+#.-]{0,50}$' then
        return false;
      end if;
    elsif v_key = 'url' then
      -- Empty is a media placeholder the editor itself creates.
      if jsonb_typeof(v_value) <> 'string'
         or not public.blog_url_is_valid(nullif(v_value #>> '{}', '')) then
        return false;
      end if;
    elsif v_key in ('name', 'caption') then
      if jsonb_typeof(v_value) <> 'string'
         or not public.blog_text_is_clean(v_value #>> '{}', 1000) then
        return false;
      end if;
    end if;
  end loop;
  return true;
end
$$;

create or replace function public.blog_inline_node_count(
  p_content jsonb, p_inside_link boolean)
returns integer
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_total integer := 0;
  v_child integer;
  v_node jsonb;
  v_key text;
  v_value jsonb;
begin
  if jsonb_typeof(p_content) = 'string' then
    if length(p_content #>> '{}') > 100000 then
      return -1;
    end if;
    return 0;
  end if;
  if jsonb_typeof(p_content) <> 'array' then
    return -1;
  end if;
  for v_node in select value from jsonb_array_elements(p_content) loop
    v_total := v_total + 1;
    if v_total > 20000 or jsonb_typeof(v_node) <> 'object' then
      return -1;
    end if;
    if v_node ->> 'type' = 'text' then
      if exists (select 1 from jsonb_object_keys(v_node) as k
                  where k not in ('type','text','styles')) then
        return -1;
      end if;
      if jsonb_typeof(v_node -> 'text') is distinct from 'string'
         or length(v_node ->> 'text') > 100000 then
        return -1;
      end if;
      if v_node ? 'styles' then
        if jsonb_typeof(v_node -> 'styles') <> 'object' then
          return -1;
        end if;
        for v_key, v_value in
          select key, value from jsonb_each(v_node -> 'styles')
        loop
          if v_key in ('textColor', 'backgroundColor') then
            if coalesce(v_value #>> '{}', '') not in (
              'default','gray','brown','red','orange','yellow','green',
              'blue','purple','pink') then
              return -1;
            end if;
          elsif v_key in ('bold','italic','underline','strike','code') then
            if jsonb_typeof(v_value) <> 'boolean' then
              return -1;
            end if;
          else
            return -1;
          end if;
        end loop;
      end if;
    elsif v_node ->> 'type' = 'link' then
      if p_inside_link then
        return -1;
      end if;
      if exists (select 1 from jsonb_object_keys(v_node) as k
                  where k not in ('type','href','content')) then
        return -1;
      end if;
      if jsonb_typeof(v_node -> 'href') is distinct from 'string'
         or coalesce(v_node ->> 'href', '') = ''
         or not public.blog_url_is_valid(v_node ->> 'href') then
        return -1;
      end if;
      if not (v_node ? 'content') then
        return -1;
      end if;
      v_child := public.blog_inline_node_count(v_node -> 'content', true);
      if v_child < 0 then
        return -1;
      end if;
      v_total := v_total + v_child;
    else
      return -1;
    end if;
    if v_total > 20000 then
      return -1;
    end if;
  end loop;
  return v_total;
end
$$;

create or replace function public.blog_table_node_count(p_content jsonb)
returns integer
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_total integer := 0;
  v_child integer;
  v_row jsonb;
  v_cell jsonb;
  v_width jsonb;
begin
  if jsonb_typeof(p_content) <> 'object'
     or p_content ->> 'type' is distinct from 'tableContent'
     or exists (select 1 from jsonb_object_keys(p_content) as k
                 where k not in ('type','columnWidths','headerRows',
                                 'headerCols','rows')) then
    return -1;
  end if;
  if p_content ? 'columnWidths' then
    if jsonb_typeof(p_content -> 'columnWidths') <> 'array'
       or jsonb_array_length(p_content -> 'columnWidths') > 50 then
      return -1;
    end if;
    for v_width in
      select value from jsonb_array_elements(p_content -> 'columnWidths')
    loop
      if jsonb_typeof(v_width) not in ('null', 'number')
         or (jsonb_typeof(v_width) = 'number'
             and ((v_width #>> '{}')::numeric < 0
                  or (v_width #>> '{}')::numeric > 10000)) then
        return -1;
      end if;
    end loop;
  end if;
  if (p_content ? 'headerRows'
      and (jsonb_typeof(p_content -> 'headerRows') <> 'number'
           or (p_content ->> 'headerRows')::numeric
              <> trunc((p_content ->> 'headerRows')::numeric)
           or (p_content ->> 'headerRows')::numeric not between 0 and 500))
     or (p_content ? 'headerCols'
      and (jsonb_typeof(p_content -> 'headerCols') <> 'number'
           or (p_content ->> 'headerCols')::numeric
              <> trunc((p_content ->> 'headerCols')::numeric)
           or (p_content ->> 'headerCols')::numeric not between 0 and 500)) then
    return -1;
  end if;
  if jsonb_typeof(p_content -> 'rows') is distinct from 'array'
     or jsonb_array_length(p_content -> 'rows') > 500 then
    return -1;
  end if;
  for v_row in select value from jsonb_array_elements(p_content -> 'rows') loop
    if jsonb_typeof(v_row) <> 'object'
       or exists (select 1 from jsonb_object_keys(v_row) as k
                   where k <> 'cells')
       or jsonb_typeof(v_row -> 'cells') is distinct from 'array'
       or jsonb_array_length(v_row -> 'cells') > 50 then
      return -1;
    end if;
    for v_cell in select value from jsonb_array_elements(v_row -> 'cells') loop
      v_total := v_total + 1;
      if v_total > 20000 then
        return -1;
      end if;
      if jsonb_typeof(v_cell) in ('array', 'string') then
        v_child := public.blog_inline_node_count(v_cell, false);
      elsif jsonb_typeof(v_cell) = 'object'
            and v_cell ->> 'type' = 'tableCell' then
        if exists (select 1 from jsonb_object_keys(v_cell) as k
                    where k not in ('type','props','content'))
           or (v_cell ? 'props'
               and not public.blog_block_props_are_valid(
                     'tableCell', v_cell -> 'props'))
           or not (v_cell ? 'content') then
          return -1;
        end if;
        v_child := public.blog_inline_node_count(v_cell -> 'content', false);
      else
        return -1;
      end if;
      if v_child < 0 then
        return -1;
      end if;
      v_total := v_total + v_child;
      if v_total > 20000 then
        return -1;
      end if;
    end loop;
  end loop;
  return v_total;
end
$$;

-- Returns {"blocks": n, "nodes": n}, or null when invalid.
create or replace function public.blog_block_list_stats(
  p_blocks jsonb, p_depth integer)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_blocks integer := 0;
  v_nodes integer := 0;
  v_child integer;
  v_sub jsonb;
  v_block jsonb;
  v_type text;
begin
  if p_depth > 10 or jsonb_typeof(p_blocks) <> 'array' then
    return null;
  end if;
  for v_block in select value from jsonb_array_elements(p_blocks) loop
    v_blocks := v_blocks + 1;
    if v_blocks > 2000 or jsonb_typeof(v_block) <> 'object' then
      return null;
    end if;
    if exists (select 1 from jsonb_object_keys(v_block) as k
                where k not in ('id','type','props','content','children')) then
      return null;
    end if;
    if v_block ? 'id'
       and (jsonb_typeof(v_block -> 'id') is distinct from 'string'
            or length(v_block ->> 'id') not between 1 and 100
            or (v_block ->> 'id') ~ '[[:space:][:cntrl:]]') then
      return null;
    end if;
    v_type := v_block ->> 'type';
    if v_type is null or v_type not in (
      'paragraph','heading','quote','bulletListItem','numberedListItem',
      'checkListItem','toggleListItem','codeBlock','table','image',
      'video','audio','file','divider') then
      return null;
    end if;
    if v_block ? 'props'
       and not public.blog_block_props_are_valid(v_type, v_block -> 'props') then
      return null;
    end if;
    if v_type = 'table' then
      v_child := public.blog_table_node_count(v_block -> 'content');
      if v_child < 0 then
        return null;
      end if;
      v_nodes := v_nodes + v_child;
    elsif v_type in ('image','video','audio','file','divider') then
      if v_block ? 'content'
         and jsonb_typeof(v_block -> 'content') <> 'null' then
        return null;
      end if;
    elsif v_block ? 'content' then
      v_child := public.blog_inline_node_count(v_block -> 'content', false);
      if v_child < 0 then
        return null;
      end if;
      v_nodes := v_nodes + v_child;
    end if;
    if v_nodes > 20000 then
      return null;
    end if;
    if v_block ? 'children' then
      if jsonb_typeof(v_block -> 'children') <> 'array' then
        return null;
      end if;
      v_sub := public.blog_block_list_stats(v_block -> 'children', p_depth + 1);
      if v_sub is null then
        return null;
      end if;
      v_blocks := v_blocks + (v_sub ->> 'blocks')::integer;
      v_nodes := v_nodes + (v_sub ->> 'nodes')::integer;
      if v_blocks > 2000 or v_nodes > 20000 then
        return null;
      end if;
    end if;
  end loop;
  return jsonb_build_object('blocks', v_blocks, 'nodes', v_nodes);
end
$$;

create or replace function public.blog_blocks_are_valid(p_blocks jsonb)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(
    jsonb_typeof(p_blocks) = 'array'
    and jsonb_array_length(p_blocks) between 1 and 2000
    and public.blog_block_list_stats(p_blocks, 0) is not null, false)
$$;

-- The previous generic walker, if an earlier draft created it, is
-- superseded by the structural validator above.
drop function if exists public.blog_block_node_count(jsonb, integer);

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

revoke all on function public.blog_block_props_are_valid(text, jsonb) from public;
revoke all on function public.blog_inline_node_count(jsonb, boolean) from public;
revoke all on function public.blog_table_node_count(jsonb) from public;
revoke all on function public.blog_block_list_stats(jsonb, integer) from public;
revoke all on function public.blog_blocks_are_valid(jsonb) from public;
revoke all on function public.blog_body_blocks_are_valid(text) from public;
grant execute on function public.blog_block_props_are_valid(text, jsonb)
  to anon, authenticated, service_role;
grant execute on function public.blog_inline_node_count(jsonb, boolean)
  to anon, authenticated, service_role;
grant execute on function public.blog_table_node_count(jsonb)
  to anon, authenticated, service_role;
grant execute on function public.blog_block_list_stats(jsonb, integer)
  to anon, authenticated, service_role;
grant execute on function public.blog_blocks_are_valid(jsonb)
  to anon, authenticated, service_role;
grant execute on function public.blog_body_blocks_are_valid(text)
  to anon, authenticated, service_role;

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
                           or (select count(*) from jsonb_object_keys(item)) <> 2
                           or not (item ? 'question' and item ? 'answer')
                           or jsonb_typeof(item -> 'question') is distinct from 'string'
                           or jsonb_typeof(item -> 'answer') is distinct from 'string'
                           or length(btrim(item ->> 'question')) not between 1 and 300
                           or length(btrim(item ->> 'answer')) not between 1 and 2000)))
      or (jsonb_typeof(p.reference_links) = 'array' and (
            jsonb_array_length(p.reference_links) > 50
            or pg_column_size(p.reference_links) > 131072
            or exists (select 1 from jsonb_array_elements(p.reference_links) item
                        where jsonb_typeof(item) <> 'object'
                           or (select count(*) from jsonb_object_keys(item)) <> 2
                           or not (item ? 'label' and item ? 'url')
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
      '%s row(s) with a cover/CTA/avatar/author/canonical/OG URL that is not https:// with a public host or site-relative (/path). Fix by hand; http:, javascript:, data:, //host, credentials and private/localhost destinations are rejected.',
      v_count);
  end if;

  select count(*) into v_count from public.blog_posts p
   where not public.blog_text_is_clean(coalesce(p.title, ''), 300)
      or not public.blog_text_is_clean(coalesce(p.excerpt, ''), 600)
      or not public.blog_text_is_clean(coalesce(p.category, ''), 120)
      or not public.blog_text_is_clean(coalesce(p.author, ''), 160)
      or not public.blog_text_is_clean(coalesce(p.cover_alt, ''), 300)
      or not public.blog_text_is_clean(coalesce(p.seo_title, ''), 300)
      or not public.blog_text_is_clean(coalesce(p.seo_description, ''), 600)
      or not public.blog_text_is_clean(coalesce(p.series, ''), 160)
      or not public.blog_text_is_clean(coalesce(p.cta_label, ''), 120)
      or not public.blog_text_is_clean(coalesce(p.author_title, ''), 160)
      or not public.blog_text_is_clean(coalesce(p.author_bio, ''), 1000)
      or not public.blog_text_is_clean(coalesce(p.focus_keyword, ''), 120)
      or not public.blog_text_is_clean(coalesce(p.og_title, ''), 300)
      or not public.blog_text_is_clean(coalesce(p.og_description, ''), 600)
      or (p.series_order is not null
          and p.series_order not between 0 and 100000);
  if v_count > 0 then
    v_problems := v_problems || format(
      '%s row(s) with a text field over the app cap (title 300, excerpt/seo_description/og_description 600, category/cta_label/focus_keyword 120, author/series/author_title 160, cover_alt/seo_title/og_title 300, author_bio 1000, series_order 0-100000) or containing control characters. Fix by hand.',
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
      '%s row(s) with a BlockNote body outside the editor shape (unknown block types/props, malformed inline/table content, excess depth/count) or a link/media URL that is not https:// with a public host or site-relative (never //host, javascript:, data:, http:, credential or private/localhost URLs). Fix the article body by hand; this migration does not rewrite content.',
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
update public.blog_posts set title = '' where title is null;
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

-- Nulls were normalised above; pin the columns the app and triggers
-- treat as always present so a direct write cannot null them out.
alter table public.blog_posts
  alter column title set not null,
  alter column status set not null,
  alter column tags set not null,
  alter column faq set not null,
  alter column reference_links set not null,
  alter column noindex set not null,
  alter column views_count set not null,
  alter column created_at set not null,
  alter column updated_at set not null;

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
      check (series_order is null or series_order between 0 and 100000);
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

  if not public.blog_text_is_clean(coalesce(new.title, ''), 300)
     or not public.blog_text_is_clean(coalesce(new.excerpt, ''), 600)
     or not public.blog_text_is_clean(coalesce(new.category, ''), 120)
     or not public.blog_text_is_clean(coalesce(new.author, ''), 160)
     or not public.blog_text_is_clean(coalesce(new.cover_alt, ''), 300)
     or not public.blog_text_is_clean(coalesce(new.seo_title, ''), 300)
     or not public.blog_text_is_clean(coalesce(new.seo_description, ''), 600)
     or not public.blog_text_is_clean(coalesce(new.series, ''), 160)
     or not public.blog_text_is_clean(coalesce(new.cta_label, ''), 120)
     or not public.blog_text_is_clean(coalesce(new.author_title, ''), 160)
     or not public.blog_text_is_clean(coalesce(new.author_bio, ''), 1000)
     or not public.blog_text_is_clean(coalesce(new.focus_keyword, ''), 120)
     or not public.blog_text_is_clean(coalesce(new.og_title, ''), 300)
     or not public.blog_text_is_clean(coalesce(new.og_description, ''), 600)
     or (new.series_order is not null
         and new.series_order not between 0 and 100000) then
    raise exception 'a text field exceeds its cap (title 300, excerpt/seo_description/og_description 600, category/cta_label/focus_keyword 120, author/series/author_title 160, cover_alt/seo_title/og_title 300, author_bio 1000, series_order 0-100000) or contains control characters.'
      using errcode = '23514';
  end if;

  if not public.blog_url_is_valid(new.cover_image)
     or not public.blog_url_is_valid(new.cta_url)
     or not public.blog_url_is_valid(new.author_avatar_url)
     or not public.blog_url_is_valid(new.author_url)
     or not public.blog_url_is_valid(new.canonical_url)
     or not public.blog_url_is_valid(new.og_image_url) then
    raise exception 'cover_image, cta_url, author_avatar_url, author_url, canonical_url and og_image_url must be null, an https:// URL with a public host, or a site-relative /path (never //host, javascript:, data:, http:, credential or private/localhost URLs).'
      using errcode = '23514';
  end if;

  if new.body is not null and pg_column_size(new.body) > 1048576 then
    raise exception 'body exceeds 1 MiB (1048576 bytes).' using errcode = '23514';
  end if;

  if not public.blog_body_blocks_are_valid(new.body) then
    raise exception 'body is outside the editor block shape or contains a link/media URL that is not https:// with a public host or site-relative (never //host, javascript:, data:, http:, credential or private/localhost URLs).'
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
       or (select count(*) from jsonb_object_keys(item)) <> 2
       or not (item ? 'question' and item ? 'answer')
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
       or (select count(*) from jsonb_object_keys(item)) <> 2
       or not (item ? 'label' and item ? 'url')
       or jsonb_typeof(item -> 'label') is distinct from 'string'
       or jsonb_typeof(item -> 'url') is distinct from 'string'
       or length(btrim(item ->> 'label')) not between 1 and 300
       or not public.blog_url_is_valid(item ->> 'url') then
      raise exception 'each reference_links item needs a label (1-300 chars) and an https:// (public host) or site-relative url.'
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
    -- Server-generated identity and timestamps only: a client-supplied
    -- id must not squat a chosen UUID, and created_at must not
    -- future-date (or backdate) a post in listings. The view counter
    -- and trash timestamp are system fields for every role.
    new.id := gen_random_uuid();
    new.created_at := now();
    new.updated_at := now();
    new.views_count := 0;
    new.trashed_at := null;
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
      -- Editors never set the publish date.
      new.published_at := null;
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

  -- UPDATE: identity, creation time and the view counter are pinned
  -- for every authenticated writer, so a direct PostgREST update
  -- cannot move a post in listings, re-key it, or inflate views. The
  -- views RPC path returned earlier; updated_at is server-set by its
  -- own trigger.
  new.id := old.id;
  new.created_at := old.created_at;
  new.views_count := old.views_count;
  if v_role = 'super_admin' then
    if old.status = 'trash' and new.status <> 'draft' then
      raise exception 'A trashed post must be restored to draft before any other change.'
        using errcode = '42501';
    end if;
    if new.status = 'trash' and old.status <> 'trash' then
      new.trashed_at := now();
    elsif new.status = 'trash' then
      new.trashed_at := old.trashed_at;
    else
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
-- Strict version-snapshot shape, mirroring validateBlogSnapshot() in
-- src/lib/blog-admin.ts: exactly the 29 editor fields, per-field type
-- and length caps (the same caps saveBlogPost applies), the URL rule
-- on every link field, strict tags/FAQ/references with exact item
-- keys, a valid workflow status and ISO publish date, and a fully
-- validated BlockNote body. Anything else is rejected on insert,
-- including direct PostgREST writes, so a snapshot can never store
-- fields the editor would load back unchecked on restore.
create or replace function public.blog_snapshot_is_valid(p_snapshot jsonb)
returns boolean
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_tag jsonb;
  v_field text;
  v_cap integer;
begin
  if jsonb_typeof(p_snapshot) <> 'object' then
    return false;
  end if;
  if (select count(*) from jsonb_object_keys(p_snapshot)) <> 29
     or exists (
       select 1 from jsonb_object_keys(p_snapshot) as k
        where k not in (
          'title','slug','excerpt','category','author','cover_image',
          'cover_alt','seo_title','seo_description','status',
          'published_at','tags','series','series_order','faq',
          'reference_links','cta_label','cta_url','author_title',
          'author_bio','author_avatar_url','author_url',
          'focus_keyword','canonical_url','noindex','og_title',
          'og_description','og_image_url','blocks')) then
    return false;
  end if;

  for v_field, v_cap in
    select * from (values
      ('title', 300), ('excerpt', 600), ('category', 120),
      ('author', 160), ('cover_alt', 300), ('seo_title', 300),
      ('seo_description', 600), ('series', 160), ('cta_label', 120),
      ('author_title', 160), ('author_bio', 1000),
      ('focus_keyword', 120), ('og_title', 300),
      ('og_description', 600)
    ) as caps(field, cap)
  loop
    if jsonb_typeof(p_snapshot -> v_field) is distinct from 'string'
       or not public.blog_text_is_clean(p_snapshot ->> v_field, v_cap) then
      return false;
    end if;
  end loop;

  foreach v_field in array array[
    'cover_image','cta_url','author_avatar_url','author_url',
    'canonical_url','og_image_url']
  loop
    if jsonb_typeof(p_snapshot -> v_field) is distinct from 'string'
       or length(p_snapshot ->> v_field) > 1000
       or not public.blog_url_is_valid(
            nullif(p_snapshot ->> v_field, '')) then
      return false;
    end if;
  end loop;

  if jsonb_typeof(p_snapshot -> 'slug') is distinct from 'string'
     or ((p_snapshot ->> 'slug') <> ''
         and ((p_snapshot ->> 'slug') !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
              or length(p_snapshot ->> 'slug') > 200)) then
    return false;
  end if;
  if coalesce(p_snapshot ->> 'status', '') not in (
    'draft','in_review','approved','scheduled','published','archived',
    'trash') then
    return false;
  end if;
  if jsonb_typeof(p_snapshot -> 'published_at') not in ('null', 'string') then
    return false;
  end if;
  if jsonb_typeof(p_snapshot -> 'published_at') = 'string' then
    if length(p_snapshot ->> 'published_at') > 40
       or (p_snapshot ->> 'published_at') !~
          '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$' then
      return false;
    end if;
    begin
      perform (p_snapshot ->> 'published_at')::timestamptz;
    exception when others then
      return false;
    end;
  end if;
  if jsonb_typeof(p_snapshot -> 'noindex') <> 'boolean' then
    return false;
  end if;
  if jsonb_typeof(p_snapshot -> 'series_order') not in ('null', 'number')
     or (jsonb_typeof(p_snapshot -> 'series_order') = 'number'
         and ((p_snapshot ->> 'series_order')::numeric
              <> trunc((p_snapshot ->> 'series_order')::numeric)
              or (p_snapshot ->> 'series_order')::numeric
                 not between 0 and 100000)) then
    return false;
  end if;

  if jsonb_typeof(p_snapshot -> 'tags') <> 'array'
     or jsonb_array_length(p_snapshot -> 'tags') > 20 then
    return false;
  end if;
  for v_tag in select value from jsonb_array_elements(p_snapshot -> 'tags') loop
    if jsonb_typeof(v_tag) <> 'string'
       or length(v_tag #>> '{}') not between 1 and 60
       or (v_tag #>> '{}') ~ '[[:cntrl:]]' then
      return false;
    end if;
  end loop;

  if jsonb_typeof(p_snapshot -> 'faq') <> 'array'
     or jsonb_array_length(p_snapshot -> 'faq') > 30
     or pg_column_size(p_snapshot -> 'faq') > 131072 then
    return false;
  end if;
  for v_item in select value from jsonb_array_elements(p_snapshot -> 'faq') loop
    if jsonb_typeof(v_item) <> 'object'
       or (select count(*) from jsonb_object_keys(v_item)) <> 2
       or not (v_item ? 'question' and v_item ? 'answer')
       or jsonb_typeof(v_item -> 'question') is distinct from 'string'
       or jsonb_typeof(v_item -> 'answer') is distinct from 'string'
       or length(btrim(v_item ->> 'question')) not between 1 and 300
       or length(btrim(v_item ->> 'answer')) not between 1 and 2000 then
      return false;
    end if;
  end loop;

  if jsonb_typeof(p_snapshot -> 'reference_links') <> 'array'
     or jsonb_array_length(p_snapshot -> 'reference_links') > 50
     or pg_column_size(p_snapshot -> 'reference_links') > 131072 then
    return false;
  end if;
  for v_item in
    select value from jsonb_array_elements(p_snapshot -> 'reference_links')
  loop
    if jsonb_typeof(v_item) <> 'object'
       or (select count(*) from jsonb_object_keys(v_item)) <> 2
       or not (v_item ? 'label' and v_item ? 'url')
       or jsonb_typeof(v_item -> 'label') is distinct from 'string'
       or jsonb_typeof(v_item -> 'url') is distinct from 'string'
       or length(btrim(v_item ->> 'label')) not between 1 and 300
       or coalesce(v_item ->> 'url', '') = ''
       or not public.blog_url_is_valid(v_item ->> 'url') then
      return false;
    end if;
  end loop;

  return coalesce(public.blog_blocks_are_valid(p_snapshot -> 'blocks'), false);
end
$$;

revoke all on function public.blog_snapshot_is_valid(jsonb) from public;
grant execute on function public.blog_snapshot_is_valid(jsonb)
  to anon, authenticated, service_role;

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

-- A versions table from an earlier draft must not already hold
-- snapshots outside the strict shape: abort rather than keep a
-- poisoned history. (On a fresh table this is a no-op.)
do $$
begin
  if exists (
    select 1 from public.blog_post_versions v
     where public.blog_snapshot_is_valid(v.snapshot) is not true
  ) then
    raise exception 'blog_post_versions already contains snapshots outside the strict editor shape (fields, caps, URLs or blocks). Inspect and remove those rows by hand, then re-run this migration.'
      using errcode = '23514';
  end if;
end
$$;

-- The list-display title/status always come from the snapshot itself;
-- normalise any earlier rows that disagree (guard dropped above).
update public.blog_post_versions
   set title = nullif(snapshot ->> 'title', ''),
       status = snapshot ->> 'status'
 where title is distinct from nullif(snapshot ->> 'title', '')
    or status is distinct from (snapshot ->> 'status');

create unique index if not exists blog_post_versions_seq_key
  on public.blog_post_versions (seq);
create index if not exists blog_post_versions_post_seq_idx
  on public.blog_post_versions (post_id, seq desc);
create index if not exists blog_post_versions_post_created_idx
  on public.blog_post_versions (post_id, created_at desc);
create index if not exists blog_post_versions_creator_created_idx
  on public.blog_post_versions (created_by, created_at desc);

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
-- creator pruning their own autosaves. The prune trigger below
-- keeps the latest 50 per post plus the latest 20 non-autosave
-- versions, regardless of who asks.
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
-- ignored, never trusted), immutable rows, the strict snapshot shape
-- (blog_snapshot_is_valid), list title/status pinned from the
-- snapshot, created_by pinned to the caller when there is one, and a
-- spam bound for authenticated writers: at most one version per post
-- per user every 10 seconds (the editor autosaves every 30) and at
-- most 240 per user per hour, whatever source label the client
-- claims. An advisory lock per post serialises concurrent inserts so
-- the rate check and the prune below cannot race. Together with
-- seq-ordered pruning, no client can future-date a version to survive
-- pruning or flood the history to push legitimate versions out.
-- Service-role writers (no JWT subject) are the operator's own jobs
-- and are exempt from the rate bound only.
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
  if public.blog_snapshot_is_valid(new.snapshot) is not true then
    raise exception 'Version snapshot is outside the strict editor shape: exactly the editor fields with their caps, https:// (public host) or site-relative URLs, and a valid BlockNote body.'
      using errcode = '23514';
  end if;
  new.title := nullif(new.snapshot ->> 'title', '');
  new.status := new.snapshot ->> 'status';
  perform pg_advisory_xact_lock(
    hashtextextended('blog_post_versions:' || new.post_id::text, 0));
  if auth.uid() is not null then
    if exists (
      select 1 from public.blog_post_versions v
       where v.post_id = new.post_id
         and v.created_by = auth.uid()
         and v.created_at > now() - interval '10 seconds'
    ) then
      raise exception 'Versions are limited to one per post every 10 seconds. Wait and save again.'
        using errcode = '23514';
    end if;
    if (select count(*) from public.blog_post_versions v
         where v.created_by = auth.uid()
           and v.created_at > now() - interval '1 hour') >= 240 then
      raise exception 'Version limit reached (240 per hour). Try again later.'
        using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;

revoke all on function public.blog_post_versions_guard() from public;

drop trigger if exists trg_blog_post_versions_guard on public.blog_post_versions;
create trigger trg_blog_post_versions_guard
  before insert or update on public.blog_post_versions
  for each row execute function public.blog_post_versions_guard();

-- Retention bound in the database, not only in the app: every insert
-- prunes the post back to its latest 50 versions by insertion
-- sequence (seq), never by a client-supplied timestamp, plus the
-- latest 20 non-autosave (manual_save/clone/restore) versions even
-- when autosaves have pushed them past 50, so an autosave flood
-- cannot prune out manual-save history. Security definer so an
-- Editor's autosave can prune rows the delete policy would not let
-- them touch. Insert itself is limited by policy to
-- Editors/Publishers with created_by = auth.uid(), rate-limited by
-- the guard above, and each snapshot is capped at 1 MiB, so storage
-- per post is bounded at about 70 MiB worst case and far less in
-- practice.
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
     )
     and v.id not in (
       select id from public.blog_post_versions
        where post_id = new.post_id
          and source <> 'autosave'
        order by seq desc
        limit 20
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
-- Redirects are written ONLY by the blog_posts_record_slug_redirect
-- trigger below, in the same transaction as the slug change that
-- justifies them. Authenticated clients have no INSERT/UPDATE/DELETE
-- grant or policy on this table, so neither an Editor nor a Publisher
-- can fabricate, retarget or delete a redirect through direct
-- PostgREST calls; the only way to create one is to actually rename a
-- post. Service-role writers remain the operator's own responsibility.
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

-- Backfill for rows an earlier draft may have left: a redirect whose
-- old_slug a post currently owns shadows that post and is stale, and
-- chains (A -> B -> C) are flattened to A -> C so every hop the
-- public blog needs is a direct row. Cycle-closing updates are
-- skipped; the guard trigger below rejects new cycles, and a
-- pre-existing cycle stays invisible to anon because its chain never
-- reaches a published post. Bounded loop; the table is small.
delete from public.blog_slug_redirects r
 where exists (
   select 1 from public.blog_posts bp where bp.slug = r.old_slug
 );
do $$
declare
  v_changed integer;
  v_rounds integer := 0;
begin
  loop
    update public.blog_slug_redirects r
       set new_slug = t.new_slug
      from public.blog_slug_redirects t
     where r.new_slug = t.old_slug
       and t.new_slug <> r.old_slug
       and r.new_slug <> t.new_slug;
    get diagnostics v_changed = row_count;
    v_rounds := v_rounds + 1;
    exit when v_changed = 0 or v_rounds >= 50;
  end loop;
end
$$;

alter table public.blog_slug_redirects enable row level security;

-- True when following redirects from p_old_slug (bounded, cycle-safe)
-- reaches a live, due, published post. Security definer so the
-- public-read policy can walk the whole chain: with a plain
-- target-is-published check, the first hop of a chain A -> B -> C
-- was invisible to anon and the old URL 404ed. Only the boolean is
-- exposed; redirects to drafts/scheduled posts stay invisible, so an
-- unpublished slug cannot leak through a chain either.
create or replace function public.blog_redirect_is_public(p_old_slug text)
returns boolean
language plpgsql
security definer
stable
set search_path = public, pg_temp
as $$
declare
  v_slug text := p_old_slug;
  v_next text;
  v_hops integer := 0;
begin
  loop
    if exists (
      select 1 from public.blog_posts bp
       where bp.slug = v_slug
         and bp.status = 'published'
         and (bp.published_at is null or bp.published_at <= now())
    ) then
      return v_hops > 0;
    end if;
    select r.new_slug into v_next
      from public.blog_slug_redirects r
     where r.old_slug = v_slug;
    if v_next is null then
      return false;
    end if;
    v_slug := v_next;
    v_hops := v_hops + 1;
    if v_hops > 50 then
      return false;
    end if;
  end loop;
end
$$;

revoke all on function public.blog_redirect_is_public(text) from public;
grant execute on function public.blog_redirect_is_public(text)
  to anon, authenticated, service_role;

drop policy if exists blog_slug_redirects_public_read on public.blog_slug_redirects;
create policy blog_slug_redirects_public_read on public.blog_slug_redirects
  for select to anon, authenticated
  using (public.blog_redirect_is_public(old_slug));

drop policy if exists blog_slug_redirects_editor_select on public.blog_slug_redirects;
create policy blog_slug_redirects_editor_select on public.blog_slug_redirects
  for select to authenticated
  using (public.blog_is_editor_or_publisher());

-- No write policies: drop any an earlier draft created. Writes happen
-- only through the security-definer record trigger below (and the
-- operator's service role).
drop policy if exists blog_slug_redirects_editor_insert on public.blog_slug_redirects;
drop policy if exists blog_slug_redirects_editor_update on public.blog_slug_redirects;
drop policy if exists blog_slug_redirects_publisher_delete on public.blog_slug_redirects;
drop policy if exists blog_slug_redirects_delete on public.blog_slug_redirects;

revoke insert, update, delete on public.blog_slug_redirects
  from anon, authenticated;
grant select on public.blog_slug_redirects to anon, authenticated;

-- Guard for the writers that remain (record trigger, service role):
-- server-generated id/created_at on insert, pinned id/created_at/
-- created_by on update, and no cycles. Following new_slug -> old_slug
-- links from the proposed target must never come back to the proposed
-- old_slug. Bounded walk; the table is small.
create or replace function public.blog_slug_redirects_guard()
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
  if tg_op = 'INSERT' then
    new.id := gen_random_uuid();
    new.created_at := now();
    if auth.uid() is not null then
      new.created_by := auth.uid();
    end if;
  else
    new.id := old.id;
    new.created_at := old.created_at;
    new.created_by := old.created_by;
  end if;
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

revoke all on function public.blog_slug_redirects_guard() from public;

drop trigger if exists trg_blog_slug_redirects_no_cycle on public.blog_slug_redirects;
drop trigger if exists trg_blog_slug_redirects_guard on public.blog_slug_redirects;
create trigger trg_blog_slug_redirects_guard
  before insert or update on public.blog_slug_redirects
  for each row execute function public.blog_slug_redirects_guard();
drop function if exists public.blog_slug_redirects_no_cycle();

-- An Editor may not claim a slug another post's redirect starts from,
-- by creating a post with it or renaming onto it: that would shadow
-- or destroy a live redirect. A Publisher may claim it (the record
-- trigger then removes the stale redirect), and renaming a post back
-- to its own former slug is always allowed. Service-role writes are
-- exempt, as with the workflow guard.
create or replace function public.blog_posts_slug_claim_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.slug = old.slug then
    return new;
  end if;
  if public.blog_current_role() = 'super_admin' then
    return new;
  end if;
  if exists (
    select 1 from public.blog_slug_redirects r
     where r.old_slug = new.slug
       and r.post_id is distinct from new.id
  ) then
    raise exception 'Slug "%" was previously used by another post and redirects to it. Choose a different slug, or ask a Publisher (super_admin) to release it.', new.slug
      using errcode = '42501';
  end if;
  return new;
end
$$;

revoke all on function public.blog_posts_slug_claim_guard() from public;

drop trigger if exists trg_blog_posts_slug_claim_guard on public.blog_posts;
create trigger trg_blog_posts_slug_claim_guard
  before insert or update of slug on public.blog_posts
  for each row execute function public.blog_posts_slug_claim_guard();

-- Record renames atomically with the post write: clear a redirect
-- starting at the claimed slug, flatten every chain that pointed at
-- the old slug onto the new slug, then upsert old -> new. Because
-- this runs as the trigger owner, it works for Editors renaming
-- drafts while direct redirect writes stay impossible for everyone.
create or replace function public.blog_posts_record_slug_redirect()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    delete from public.blog_slug_redirects where old_slug = new.slug;
    return new;
  end if;
  if new.slug = old.slug then
    return new;
  end if;
  delete from public.blog_slug_redirects where old_slug = new.slug;
  update public.blog_slug_redirects
     set new_slug = new.slug
   where new_slug = old.slug;
  insert into public.blog_slug_redirects
    (post_id, old_slug, new_slug, created_by)
  values (new.id, old.slug, new.slug, auth.uid())
  on conflict (old_slug) do update
    set new_slug = excluded.new_slug,
        post_id = excluded.post_id,
        created_by = excluded.created_by;
  return new;
end
$$;

revoke all on function public.blog_posts_record_slug_redirect() from public;

drop trigger if exists trg_blog_posts_record_slug_redirect on public.blog_posts;
create trigger trg_blog_posts_record_slug_redirect
  after insert or update of slug on public.blog_posts
  for each row execute function public.blog_posts_record_slug_redirect();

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

-- Promotion revalidates every due post at publish time: each row is
-- promoted in its own subtransaction, so the content-validation
-- trigger (slug, field caps, URL rule, BlockNote shape, tags/FAQ/
-- references) runs against the row as stored now, not as it was when
-- scheduled. A post that no longer validates (rules tightened since
-- scheduling, or a service-role write that predates a rule) stays
-- scheduled and is reported by NOTICE with its id and the reason,
-- instead of either going live unchecked or aborting promotion for
-- every other due post. An advisory lock keeps concurrent callers
-- (pg_cron plus the HTTP endpoint plus lazy promotion) from racing.
create or replace function public.publish_due_blog_posts()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer := 0;
  v_post record;
begin
  if not pg_try_advisory_xact_lock(
    hashtextextended('publish_due_blog_posts', 0)) then
    return 0;
  end if;
  for v_post in
    select id, slug from public.blog_posts
     where status = 'scheduled'
       and published_at is not null
       and published_at <= now()
     order by published_at, id
  loop
    begin
      update public.blog_posts
         set status = 'published'
       where id = v_post.id
         and status = 'scheduled'
         and published_at is not null
         and published_at <= now();
      if found then
        v_count := v_count + 1;
      end if;
    exception when others then
      raise notice 'publish_due_blog_posts: post % (%) left scheduled, revalidation failed: %',
        v_post.id, v_post.slug, sqlerrm;
    end;
  end loop;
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
  'Autosave/manual-save snapshots of blog_posts editor state. Immutable; id and created_at are server-generated (client values ignored); strict snapshot shape capped at 1 MiB; rate-limited per user; latest 50 kept per post by insertion sequence (seq) plus latest 20 non-autosave, never by client timestamps.';
comment on table public.blog_slug_redirects is
  'Old blog slug -> current slug, written only by the slug-rename trigger (no authenticated write grant). Public read only when the chain reaches a published, due post; the public blog should 301 old_slug to /blog/new_slug in that case.';
comment on column public.blog_posts.views_count is
  'Raw view increments via increment_blog_post_views(slug) RPC. Not unique visitors; can be inflated by anon callers.';
comment on column public.blog_posts.status is
  'Workflow: draft, in_review, approved, scheduled (future published_at), published, archived, trash. admin=Editor, super_admin=Publisher.';
