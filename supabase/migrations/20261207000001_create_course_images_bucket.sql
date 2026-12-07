-- Course image uploads (7 Dec 2026) — public Supabase Storage bucket
-- "course-images" for admin-uploaded course cover images.
-- Images are uploaded server-side via the service role (createAdminClient)
-- in src/actions/admin.ts and the public URL is stored on courses.image_url;
-- the public course card (src/components/CourseCard.tsx) renders image_url.
-- Uploads go through the service role and bypass RLS, so no INSERT policy
-- is needed — and none is granted. Size/MIME validation lives in the
-- server action (image/*, max 5 MB), not in the bucket.
-- Applied live 7 Dec 2026; record only — do not re-run blindly.

-- 1. Create the public bucket (idempotent).
insert into storage.buckets (id, name, public)
values ('course-images', 'course-images', true)
on conflict (id) do update set public = true;

-- 2. Public read: anyone (including anonymous visitors) may read objects
--    in this bucket, so course images render on the public catalogue.
drop policy if exists "course_images_public_read" on storage.objects;
create policy "course_images_public_read"
  on storage.objects for select
  using (bucket_id = 'course-images');
