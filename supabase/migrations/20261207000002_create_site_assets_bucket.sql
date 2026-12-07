-- Site assets (7 Dec 2026) — public Supabase Storage bucket
-- "site-assets" for brand assets served to every visitor (the JP Smart
-- Solutions logo and favicon). These are static brand files, not
-- user-uploaded content, so they live in their own bucket rather than
-- in "course-images" (admin-uploaded course covers).
-- Files are uploaded server-side via the service role (createAdminClient)
-- and the public URL is referenced from src/lib/constants.ts (BRAND).
-- Uploads go through the service role and bypass RLS, so no INSERT policy
-- is needed — and none is granted. No size/MIME validation lives in the
-- bucket; the files are fixed brand assets uploaded once by an operator.
-- Applied live 7 Dec 2026; record only — do not re-run blindly.

-- 1. Create the public bucket (idempotent).
insert into storage.buckets (id, name, public)
values ('site-assets', 'site-assets', true)
on conflict (id) do update set public = true;

-- 2. Public read: anyone (including anonymous visitors) may read objects
--    in this bucket, so the logo and favicon render on every page.
drop policy if exists "site_assets_public_read" on storage.objects;
create policy "site_assets_public_read"
  on storage.objects for select
  using (bucket_id = 'site-assets');
