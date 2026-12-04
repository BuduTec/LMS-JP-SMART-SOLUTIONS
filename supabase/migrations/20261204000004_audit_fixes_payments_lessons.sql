-- Audit fixes (4 Dec 2026) — payments insert, anonymous soft-delete,
-- anon lesson reads. See security-audit-2026-12-04.md (Critical/High).
-- Applied live 4 Dec 2026; record only — do not re-run blindly.

-- 1. Tighten payments_own_insert (CRITICAL): a student may only insert a
--    payment row for themselves with status 'pending'. There is no way to
--    insert a 'successful' row. Successful payments are written only by
--    the verify/webhook paths via the service role.
drop policy if exists payments_own_insert on public.payments;
create policy payments_own_insert on public.payments
  for insert
  with check ((student_id = auth.uid()) and (status = 'pending'));

-- 2. Anonymous soft-delete NULL bug (HIGH): in soft_delete_post and
--    soft_delete_reply the guard `v_author_id <> auth.uid()` evaluates to
--    NULL (not true) when auth.uid() is NULL, so the guard was skipped for
--    anonymous callers and the SECURITY DEFINER function deleted the row.
--    An explicit NULL guard closes it; EXECUTE is restricted so anon
--    cannot call them at all.
create or replace function public.soft_delete_post(p_post_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_course_id uuid; v_author_id uuid;
begin
  if auth.uid() is null then return false; end if;
  select course_id, author_id into v_course_id, v_author_id from public.community_posts where id = p_post_id;
  if not found then return false; end if;
  if v_author_id <> auth.uid() and not is_course_moderator(v_course_id) then return false; end if;
  update public.community_posts set deleted_at = now() where id = p_post_id;
  return true;
end;
$function$;

create or replace function public.soft_delete_reply(p_reply_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_course_id uuid; v_author_id uuid;
begin
  if auth.uid() is null then return false; end if;
  select p.course_id, r.author_id into v_course_id, v_author_id from public.community_replies r join public.community_posts p on p.id = r.post_id where r.id = p_reply_id;
  if not found then return false; end if;
  if v_author_id <> auth.uid() and not is_course_moderator(v_course_id) then return false; end if;
  update public.community_replies set deleted_at = now() where id = p_reply_id;
  return true;
end;
$function$;

revoke execute on function public.soft_delete_post(uuid) from public;
revoke execute on function public.soft_delete_post(uuid) from anon;
grant execute on function public.soft_delete_post(uuid) to authenticated, service_role;
revoke execute on function public.soft_delete_reply(uuid) from public;
revoke execute on function public.soft_delete_reply(uuid) from anon;
grant execute on function public.soft_delete_reply(uuid) to authenticated, service_role;

-- 3. Paid lesson content world-readable (HIGH): lessons_public_published_course
--    granted full-row SELECT to anyone with the anon key. Restrict it to
--    preview lessons only. Enrolled students and admins still read full
--    lessons via lessons_preview_public (is_enrolled / is_admin).
drop policy if exists lessons_public_published_course on public.lessons;
create policy lessons_public_published_course on public.lessons
  for select
  using ((is_preview = true) and (is_published = true) and (exists (select 1 from (modules m join courses c on ((c.id = m.course_id))) where ((m.id = lessons.module_id) and (c.status = 'published'::text) and (m.is_published = true)))));
