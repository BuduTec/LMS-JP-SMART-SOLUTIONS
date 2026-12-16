'use server';

import { createClient, createAdminClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { generateSlug } from '@/lib/utils';
import { requireRole, requireCourseAccess } from '@/lib/roles';
import { isKnownAuditAction, writeAuditLog } from '@/lib/audit';
import { sendAdminManualEnrolmentEmail, sendEnrolmentEmail } from '@/lib/email';
import { requireStepUp } from '@/lib/security';
import { checkRateLimit } from '@/lib/rate-limit';
import { securityAlert } from '@/lib/security-alerts';

/**
 * Admin actions (Academy 2.0 Phase 1).
 *
 * - Database only: the old in-memory admin store (fake students, fake
 *   payments, fake metrics) is gone. A failed DB write returns an error;
 *   it is never silently swallowed while the UI pretends it worked.
 * - Every action checks the caller's role server-side first (audit H6).
 *   RLS policies are the backstop. Roles come only from profiles.role.
 */

/**
 * State returned by admin form actions wired with useActionState.
 * A single object type with optional fields (not a union) so forms can
 * read state.error / state.success without union-narrowing.
 */
export type FormActionState = { error?: string; success?: string };

/**
 * Exported audit-log action (audit fix, 4 Dec 2026).
 *
 * Previously this had NO role check: any signed-in user could call it
 * directly and insert arbitrary audit rows through the admin client.
 * Now only admin/super_admin may call it — the role check runs BEFORE
 * the write and THROWS for anyone else (it must not be swallowed by a
 * try/catch, or the direct caller would silently succeed).
 *
 * Server-side callers inside the app (moderation, announcements) must
 * NOT use this action: moderators and community managers are not always
 * admin/super_admin, and their audit rows are legitimate. They use the
 * internal `writeAuditLog` helper in src/lib/audit.ts instead.
 */
export async function createAuditLog(
  action: string,
  resourceType?: string,
  resourceId?: string,
  details?: Record<string, unknown>
): Promise<boolean> {
  const caller = await requireRole(['admin', 'super_admin']);
  if (!isKnownAuditAction(action)) {
    throw new Error('Invalid audit action.');
  }
  return writeAuditLog(caller.userId, action, resourceType, resourceId, details, {
    actorRole: caller.role,
    outcome: 'success',
  });
}

/**
 * Course image uploads (7 Dec 2026) — Supabase Storage bucket
 * "course-images" (public, see supabase/migrations/
 * 20261207000001_create_course_images_bucket.sql). Uploads run through the
 * service role so no storage INSERT policy is needed; the service role key
 * never leaves the server. Validation is image/* MIME and max 5 MB — anything
 * else returns a clear error and no file is stored. The returned public URL
 * is saved on courses.image_url, which the public course card renders.
 * Replacing an image leaves the old file in storage (orphaned); deletion
 * is intentionally not implemented.
 */
const COURSE_IMAGE_BUCKET = 'course-images';
const MAX_COURSE_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const COURSE_IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

async function uploadCourseImage(file: File): Promise<{ url: string } | { error: string }> {
  if (!file.type.startsWith('image/')) {
    return { error: 'Course image must be an image file (PNG, JPG, WebP, etc.).' };
  }
  if (file.size > MAX_COURSE_IMAGE_BYTES) {
    return { error: 'Course image must be 5 MB or smaller.' };
  }
  const nameParts = file.name.split('.');
  const fallbackExt =
    nameParts.length > 1
      ? nameParts.pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
      : 'jpg';
  const ext = COURSE_IMAGE_EXTENSIONS[file.type] ?? fallbackExt;
  const path = `${crypto.randomUUID()}.${ext}`;

  const admin = await createAdminClient();
  const { error } = await admin.storage.from(COURSE_IMAGE_BUCKET).upload(path, file, {
    contentType: file.type,
    cacheControl: '3600',
    upsert: false,
  });
  if (error) {
    return { error: error.message || 'Could not upload the course image.' };
  }
  const { data } = admin.storage.from(COURSE_IMAGE_BUCKET).getPublicUrl(path);
  return { url: data.publicUrl };
}

/**
 * Course pace ("Course format" on the admin course forms, migration
 * 20261209000002). Only 'live' and 'self_paced' are allowed; a missing
 * value means 'live' — every course created before this field existed
 * is a live course. Anything else is a tampered submission and is
 * rejected, not silently coerced.
 */
function parseCoursePace(value: unknown): { pace: 'live' | 'self_paced' } | { error: string } {
  if (value === null || value === undefined || value === '') return { pace: 'live' };
  if (value === 'live' || value === 'self_paced') return { pace: value };
  return { error: 'Invalid course format' };
}

/**
 * Parse an optional per-currency price from the admin course form
 * (migration 20261210000001). Empty means "no price in this currency"
 * (null). A provided value must be a finite number greater than 0 —
 * anything else is a mistyped or tampered submission and is rejected,
 * not silently coerced (the old code used parseFloat, which accepted
 * "150abc" as 150).
 */
const MAX_COURSE_PRICE: Record<'USD' | 'NGN', number> = {
  USD: 1_000_000,
  NGN: 1_000_000_000,
};

function parsePositiveDecimalAmount(
  value: unknown,
  label: string,
  maxAmount: number
): { amount: number | null } | { error: string } {
  if (value === null || value === undefined) return { amount: null };
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return { amount: null };
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
      return { error: `${label} must be a positive number with up to 2 decimal places` };
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { error: `${label} must be greater than zero` };
    }
    if (parsed > maxAmount) {
      return { error: `${label} cannot exceed ${maxAmount.toLocaleString('en-US')}` };
    }
    return { amount: Math.round(parsed * 100) / 100 };
  }
  const amount = Number(value);
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6
  ) {
    return { error: `${label} must be a positive number with up to 2 decimal places` };
  }
  if (amount > maxAmount) {
    return { error: `${label} cannot exceed ${maxAmount.toLocaleString('en-US')}` };
  }
  return { amount: Math.round(amount * 100) / 100 };
}

function parseCoursePrice(
  value: unknown,
  currency: 'USD' | 'NGN'
): { price: number | null } | { error: string } {
  const parsed = parsePositiveDecimalAmount(
    value,
    `${currency} sale price`,
    MAX_COURSE_PRICE[currency]
  );
  if ('error' in parsed) return { error: parsed.error };
  return { price: parsed.amount };
}

function parseCompareAtPrice(
  value: unknown,
  currency: 'USD' | 'NGN',
  salePrice: number | null
): { compareAt: number | null } | { error: string } {
  const parsed = parsePositiveDecimalAmount(
    value,
    `${currency} original (compare-at) price`,
    MAX_COURSE_PRICE[currency]
  );
  if ('error' in parsed) return { error: parsed.error };
  const amount = parsed.amount;
  if (amount === null) return { compareAt: null };
  if (salePrice === null) {
    return {
      error: `Set a ${currency} sale price before adding a ${currency} original (compare-at) price`,
    };
  }
  if (amount <= salePrice) {
    return {
      error: `${currency} original (compare-at) price must be greater than the ${currency} sale price`,
    };
  }
  return { compareAt: amount };
}

type CurrencyPriceSnapshot = {
  amount: number | null;
  compare_at_amount: number | null;
};

function buildCurrencySnapshot(
  rows: { currency: string; amount: number; compare_at_amount?: number | null }[] | null | undefined,
  legacyPrice: number | null | undefined,
  legacyCurrency: string | null | undefined
): { usd: CurrencyPriceSnapshot; ngn: CurrencyPriceSnapshot } {
  const usdRow = rows?.find((r) => r.currency === 'USD');
  const ngnRow = rows?.find((r) => r.currency === 'NGN');
  const hasRows = Boolean(usdRow || ngnRow);

  const usd: CurrencyPriceSnapshot = usdRow
    ? {
        amount: Number(usdRow.amount),
        compare_at_amount:
          usdRow.compare_at_amount !== null && usdRow.compare_at_amount !== undefined
            ? Number(usdRow.compare_at_amount)
            : null,
      }
    : !hasRows && legacyCurrency === 'USD' && legacyPrice !== null && legacyPrice !== undefined
      ? { amount: Number(legacyPrice), compare_at_amount: null }
      : { amount: null, compare_at_amount: null };

  const ngn: CurrencyPriceSnapshot = ngnRow
    ? {
        amount: Number(ngnRow.amount),
        compare_at_amount:
          ngnRow.compare_at_amount !== null && ngnRow.compare_at_amount !== undefined
            ? Number(ngnRow.compare_at_amount)
            : null,
      }
    : !hasRows && legacyCurrency === 'NGN' && legacyPrice !== null && legacyPrice !== undefined
      ? { amount: Number(legacyPrice), compare_at_amount: null }
      : { amount: null, compare_at_amount: null };

  return { usd, ngn };
}

function priceSnapshotsEqual(
  a: CurrencyPriceSnapshot,
  b: CurrencyPriceSnapshot
): boolean {
  return a.amount === b.amount && a.compare_at_amount === b.compare_at_amount;
}

/**
 * Derive the legacy single price/currency on courses from the
 * per-currency prices. USD is preferred when both are set, so existing
 * checkout and catalogue code (which only knows one price) keeps
 * showing dollars.
 */
function legacyCoursePrice(
  priceUSD: number | null,
  priceNGN: number | null
): { price: number | null; currency: string } {
  if (priceUSD !== null) return { price: priceUSD, currency: 'USD' };
  if (priceNGN !== null) return { price: priceNGN, currency: 'NGN' };
  return { price: null, currency: 'USD' };
}

/**
 * Write the per-currency prices for a course: upsert each provided price,
 * delete the row for a currency left blank (blank means "no price in this
 * currency"). Uses the caller's client, so RLS (course_prices_admin_all)
 * applies. Returns an error string on failure, null on success.
 */
async function requireAdmin() {
  return requireRole(['admin', 'super_admin']);
}

async function syncCoursePrices(
  supabase: Awaited<ReturnType<typeof createClient>>,
  courseId: string,
  priceUSD: number | null,
  priceNGN: number | null,
  compareAtUSD: number | null = null,
  compareAtNGN: number | null = null
): Promise<string | null> {
  await requireAdmin();
  const rows: {
    course_id: string;
    currency: string;
    amount: number;
    compare_at_amount: number | null;
  }[] = [];
  if (priceUSD !== null) {
    rows.push({
      course_id: courseId,
      currency: 'USD',
      amount: priceUSD,
      compare_at_amount: compareAtUSD,
    });
  }
  if (priceNGN !== null) {
    rows.push({
      course_id: courseId,
      currency: 'NGN',
      amount: priceNGN,
      compare_at_amount: compareAtNGN,
    });
  }
  if (rows.length > 0) {
    const { error } = await supabase
      .from('course_prices')
      .upsert(rows, { onConflict: 'course_id,currency' });
    if (error) return error.message || 'Could not save course prices';
  }
  for (const currency of ['USD', 'NGN'] as const) {
    const provided = currency === 'USD' ? priceUSD : priceNGN;
    if (provided === null) {
      const { error } = await supabase
        .from('course_prices')
        .delete()
        .eq('course_id', courseId)
        .eq('currency', currency);
      if (error) return error.message || 'Could not save course prices';
    }
  }
  return null;
}

/**
 * Create a course (admin / super_admin only).
 *
 * Wired with useActionState on the admin new-course form, so the signature
 * is (prevState, formData). On success it redirects to the course list;
 * on failure it returns { error } for the form to display.
 */
export async function createCourse(
  prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const caller = await requireRole(['admin', 'super_admin']);

  const rate = await checkRateLimit(
    `admin:course_write:${caller.userId}`,
    30,
    600
  );
  if (!rate.allowed) {
    await writeAuditLog(
      caller.userId,
      'create_course',
      'course',
      undefined,
      { reason: 'rate_limited' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return {
      error: rate.message || 'Too many requests. Please wait and try again.',
    };
  }

  const title = (formData.get('title') as string)?.trim();
  const shortDescription = (formData.get('shortDescription') as string)?.trim();
  const description = (formData.get('description') as string)?.trim();
  const categoryId = formData.get('categoryId') as string;
  // Per-currency prices (migrations 20261210000001 + 20261213000001):
  // each sale price optional, students choose currency at checkout; an
  // optional compare-at original price must exceed its sale price and is
  // display-only (charging always uses the sale price). The legacy single
  // price/currency below is derived from sale prices (USD preferred).
  const parsedUSD = parseCoursePrice(formData.get('priceUSD'), 'USD');
  if ('error' in parsedUSD) return { error: parsedUSD.error };
  const parsedNGN = parseCoursePrice(formData.get('priceNGN'), 'NGN');
  if ('error' in parsedNGN) return { error: parsedNGN.error };
  const parsedCompareUSD = parseCompareAtPrice(
    formData.get('compareAtUSD'),
    'USD',
    parsedUSD.price
  );
  if ('error' in parsedCompareUSD) return { error: parsedCompareUSD.error };
  const parsedCompareNGN = parseCompareAtPrice(
    formData.get('compareAtNGN'),
    'NGN',
    parsedNGN.price
  );
  if ('error' in parsedCompareNGN) return { error: parsedCompareNGN.error };
  const { price, currency } = legacyCoursePrice(parsedUSD.price, parsedNGN.price);
  const durationText = (formData.get('durationText') as string)?.trim() || null;
  const instructorName = (formData.get('instructorName') as string)?.trim() || null;
  const mode = (formData.get('mode') as string) || 'Online';
  const difficultyLevel = (formData.get('difficultyLevel') as any) || 'intermediate';
  const parsedPace = parseCoursePace(formData.get('pace'));
  if ('error' in parsedPace) return { error: parsedPace.error };
  // Student discussion ("talk") for the course community. Default OFF:
  // an unchecked checkbox sends nothing, so talk stays off unless the
  // admin explicitly turns it on. Every new course gets its community
  // automatically — there is no separate "create community" step.
  const talkEnabled = formData.get('talkEnabled') === 'on';

  if (!title) return { error: 'Course title is required' };

  // Optional course image: validate + upload to Supabase Storage and store
  // the public URL on the new course. No file = image_url stays null.
  let imageUrl: string | null = null;
  const imageFile = formData.get('image');
  if (imageFile instanceof File && imageFile.size > 0) {
    const uploaded = await uploadCourseImage(imageFile);
    if ('error' in uploaded) return { error: uploaded.error };
    imageUrl = uploaded.url;
  }

  const supabase = await createClient();
  const slug = generateSlug(title) + '-' + Math.random().toString(36).substring(2, 6);

  const { data: course, error } = await supabase
    .from('courses')
    .insert({
      title,
      slug,
      short_description: shortDescription,
      description,
      category_id: categoryId || null,
      price,
      currency,
      duration_text: durationText,
      instructor_name: instructorName,
      mode,
      pace: parsedPace.pace,
      difficulty_level: difficultyLevel,
      talk_enabled: talkEnabled,
      image_url: imageUrl,
      status: 'draft',
    })
    .select('id')
    .single();

  if (error || !course) {
    await writeAuditLog(caller.userId, 'create_course', 'course', undefined,
      { title, slug, reason: error?.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: error?.message || 'Could not create the course' };
  }

  // Per-currency prices. If the price write fails, roll the course back:
  // a course without its prices would charge the wrong amount.
  const priceError = await syncCoursePrices(
    supabase,
    course.id,
    parsedUSD.price,
    parsedNGN.price,
    parsedCompareUSD.compareAt,
    parsedCompareNGN.compareAt
  );
  if (priceError) {
    await supabase.from('courses').delete().eq('id', course.id);
    await writeAuditLog(caller.userId, 'create_course', 'course', course.id,
      { title, slug, reason: priceError },
      { outcome: 'failure', actorRole: caller.role });
    return { error: priceError };
  }

  await writeAuditLog(caller.userId, 'create_course', 'course', course.id,
    { title, slug, pace: parsedPace.pace, mode, difficulty_level: difficultyLevel, pricing: { legacy_price: price, legacy_currency: currency, usd: { amount: parsedUSD.price, compare_at_amount: parsedCompareUSD.compareAt }, ngn: { amount: parsedNGN.price, compare_at_amount: parsedCompareNGN.compareAt } } },
    { outcome: 'success', actorRole: caller.role });

  revalidatePath('/');
  revalidatePath('/admin/courses');
  revalidatePath('/admin/dashboard');
  revalidatePath('/courses');
  redirect('/admin/courses');
}

/**
 * Update a course (admin / super_admin only, or its instructor).
 *
 * Wired with useActionState on the admin edit-course form, so the signature
 * is (courseId, prevState, formData) — the edit page binds courseId first.
 * Returns { error } on failure and { success } on success for the form
 * to display.
 */
export async function updateCourse(
  courseId: string,
  prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const caller = await requireCourseAccess(courseId);
  const isAdminCaller = caller.role === 'admin' || caller.role === 'super_admin';

  const hasRestrictedPrice =
    (formData.get('priceUSD') !== null && String(formData.get('priceUSD')).trim() !== '') ||
    (formData.get('priceNGN') !== null && String(formData.get('priceNGN')).trim() !== '') ||
    (formData.get('compareAtUSD') !== null && String(formData.get('compareAtUSD')).trim() !== '') ||
    (formData.get('compareAtNGN') !== null && String(formData.get('compareAtNGN')).trim() !== '');
  const hasRestrictedStatus =
    formData.get('status') !== null && String(formData.get('status')).trim() !== '';
  const hasRestrictedTalk = formData.has('talkEnabled');
  const hasRestrictedInstructor = formData.has('instructorId');

  if (!isAdminCaller && (hasRestrictedPrice || hasRestrictedStatus || hasRestrictedTalk || hasRestrictedInstructor)) {
    await writeAuditLog(caller.userId, 'course.updated', 'course', courseId,
      { attempted_fields: { price: hasRestrictedPrice, status: hasRestrictedStatus, talk_enabled: hasRestrictedTalk, instructor_id: hasRestrictedInstructor }, reason: 'instructor_restricted_fields' },
      { outcome: 'denied', actorRole: caller.role });
    return {
      error:
        'Only administrators can change course pricing, publication status, discussion settings, or instructor assignment.',
    };
  }

  const title = (formData.get('title') as string)?.trim();
  const shortDescription = (formData.get('shortDescription') as string)?.trim();
  const description = (formData.get('description') as string)?.trim();
  const categoryId = formData.get('categoryId') as string;
  const durationText = (formData.get('durationText') as string)?.trim() || null;
  const instructorName = (formData.get('instructorName') as string)?.trim() || null;
  const mode = formData.get('mode') as string;
  const difficultyLevel = formData.get('difficultyLevel') as any;
  const parsedPace = parseCoursePace(formData.get('pace'));
  if ('error' in parsedPace) return { error: parsedPace.error };

  if (!title) return { error: 'Course title is required' };

  let adminFields: {
    price: number | null;
    currency: string;
    status: string;
    talk_enabled: boolean;
  } | null = null;
  let parsedPriceUSD: number | null = null;
  let parsedPriceNGN: number | null = null;
  let parsedCompareAtUSD: number | null = null;
  let parsedCompareAtNGN: number | null = null;
  let previousPrices: {
    usd: CurrencyPriceSnapshot;
    ngn: CurrencyPriceSnapshot;
  } | null = null;
  let pricingChanged = false;

  if (isAdminCaller) {
    const rate = await checkRateLimit(
      `admin:course_write:${caller.userId}`,
      30,
      600
    );
    if (!rate.allowed) {
      await writeAuditLog(
        caller.userId,
        'course.updated',
        'course',
        courseId,
        { reason: 'rate_limited' },
        { outcome: 'denied', actorRole: caller.role }
      );
      return {
        error: rate.message || 'Too many requests. Please wait and try again.',
      };
    }

    // Per-currency sale + compare-at prices: admin-only. requireRole /
    // requireCourseAccess already enforce MFA (AAL2) for privileged
    // roles on main, so no weaker if-enrolled check is added here.
    const parsedUSD = parseCoursePrice(formData.get('priceUSD'), 'USD');
    if ('error' in parsedUSD) return { error: parsedUSD.error };
    const parsedNGN = parseCoursePrice(formData.get('priceNGN'), 'NGN');
    if ('error' in parsedNGN) return { error: parsedNGN.error };
    const parsedCompareUSD = parseCompareAtPrice(
      formData.get('compareAtUSD'),
      'USD',
      parsedUSD.price
    );
    if ('error' in parsedCompareUSD) return { error: parsedCompareUSD.error };
    const parsedCompareNGN = parseCompareAtPrice(
      formData.get('compareAtNGN'),
      'NGN',
      parsedNGN.price
    );
    if ('error' in parsedCompareNGN) return { error: parsedCompareNGN.error };
    parsedPriceUSD = parsedUSD.price;
    parsedPriceNGN = parsedNGN.price;
    parsedCompareAtUSD = parsedCompareUSD.compareAt;
    parsedCompareAtNGN = parsedCompareNGN.compareAt;

    const supabaseForPricing = await createClient();
    const { data: existingCoursePricing } = await supabaseForPricing
      .from('courses')
      .select('price, currency, course_prices(currency, amount, compare_at_amount)')
      .eq('id', courseId)
      .maybeSingle();
    previousPrices = buildCurrencySnapshot(
      (
        existingCoursePricing as {
          course_prices?: {
            currency: string;
            amount: number;
            compare_at_amount?: number | null;
          }[];
        } | null
      )?.course_prices,
      existingCoursePricing?.price,
      existingCoursePricing?.currency
    );
    pricingChanged =
      !priceSnapshotsEqual(previousPrices.usd, {
        amount: parsedPriceUSD,
        compare_at_amount: parsedCompareAtUSD,
      }) ||
      !priceSnapshotsEqual(previousPrices.ngn, {
        amount: parsedPriceNGN,
        compare_at_amount: parsedCompareAtNGN,
      });
    const { price, currency } = legacyCoursePrice(parsedPriceUSD, parsedPriceNGN);
    const status = formData.get('status') as any;
    if (status && !['draft', 'coming_soon', 'published', 'archived'].includes(status)) {
      return { error: 'Invalid course status' };
    }
    const talkEnabled = formData.get('talkEnabled') === 'on';
    adminFields = {
      price,
      currency,
      status: status || 'draft',
      talk_enabled: talkEnabled,
    };
  }

  let instructorIdField: { instructor_id: string | null } | undefined;
  if (isAdminCaller && formData.has('instructorId')) {
    const rawInstructorId = String(formData.get('instructorId') ?? '').trim();
    if (!rawInstructorId) {
      instructorIdField = { instructor_id: null };
    } else {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawInstructorId)) {
        return { error: 'Invalid instructor account.' };
      }
      const supabaseForInstructor = await createClient();
      const { data: instructorProfile, error: instructorError } = await supabaseForInstructor
        .from('profiles')
        .select('id, role, is_active')
        .eq('id', rawInstructorId)
        .maybeSingle();
      if (instructorError || !instructorProfile || instructorProfile.is_active === false || !['instructor', 'admin', 'super_admin'].includes(instructorProfile.role)) {
        await writeAuditLog(caller.userId, 'course.instructor_assigned', 'course', courseId,
          { instructor_id: rawInstructorId, reason: 'invalid_instructor' },
          { outcome: 'denied', actorRole: caller.role });
        return { error: 'Assigned instructor must be an active instructor or admin account.' };
      }
      instructorIdField = { instructor_id: rawInstructorId };
    }
  }

  // Optional replacement image: validate + upload, and set image_url to the
  // new public URL. No new file = keep the existing image_url (it is not
  // included in the update, so the stored value is untouched).
  let imageUrl: string | undefined;
  const imageFile = formData.get('image');
  if (imageFile instanceof File && imageFile.size > 0) {
    const uploaded = await uploadCourseImage(imageFile);
    if ('error' in uploaded) return { error: uploaded.error };
    imageUrl = uploaded.url;
  }

  const supabase = await createClient();
  let query = supabase
    .from('courses')
    .update({
      title,
      short_description: shortDescription,
      description,
      category_id: categoryId || null,
      duration_text: durationText,
      instructor_name: instructorName,
      mode: mode || 'Online',
      pace: parsedPace.pace,
      difficulty_level: difficultyLevel,
      ...(adminFields ?? {}),
      ...(instructorIdField ?? {}),
      ...(imageUrl !== undefined ? { image_url: imageUrl } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', courseId);

  if (!isAdminCaller) {
    query = query.eq('instructor_id', caller.userId);
  }

  const { data: updatedCourse, error } = await query.select('id').maybeSingle();

  if (error) {
    await writeAuditLog(caller.userId, 'course.updated', 'course', courseId,
      { title, reason: error.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: error.message || 'Could not update the course' };
  }
  if (!updatedCourse) {
    await writeAuditLog(caller.userId, 'course.updated', 'course', courseId,
      { title, reason: isAdminCaller ? 'course_not_found' : 'not_own_course' },
      { outcome: 'denied', actorRole: caller.role });
    return {
      error: isAdminCaller
        ? 'Course not found'
        : 'You can only manage your own courses.',
    };
  }

  if (isAdminCaller) {
    // Per-currency prices. If this write fails the course row already has
    // the new fallback price, so checkout keeps working — but the form
    // reports the error so the admin retries the save.
    const priceError = await syncCoursePrices(
      supabase,
      courseId,
      parsedPriceUSD,
      parsedPriceNGN,
      parsedCompareAtUSD,
      parsedCompareAtNGN
    );
    if (priceError) {
      await writeAuditLog(caller.userId, 'course.updated', 'course', courseId,
        { title, reason: priceError, partial_update: true },
        { outcome: 'failure', actorRole: caller.role });
      return { error: priceError };
    }
  }

  await writeAuditLog(caller.userId, 'course.updated', 'course', courseId,
    {
      updated_fields: { title, category_id: categoryId || null, duration_text: durationText, instructor_name: instructorName, mode: mode || 'Online', pace: parsedPace.pace, difficulty_level: difficultyLevel, ...(adminFields ? { status: adminFields.status, price: adminFields.price, currency: adminFields.currency, talk_enabled: adminFields.talk_enabled, price_usd: parsedPriceUSD, price_ngn: parsedPriceNGN, compare_at_usd: parsedCompareAtUSD, compare_at_ngn: parsedCompareAtNGN } : {}), ...(imageUrl !== undefined ? { image_updated: true } : {}) },
      ...(isAdminCaller && pricingChanged && previousPrices
        ? {
            price_changes: {
              usd: {
                before: previousPrices.usd,
                after: {
                  amount: parsedPriceUSD,
                  compare_at_amount: parsedCompareAtUSD,
                },
              },
              ngn: {
                before: previousPrices.ngn,
                after: {
                  amount: parsedPriceNGN,
                  compare_at_amount: parsedCompareAtNGN,
                },
              },
            },
          }
        : {}),
    },
    { outcome: 'success', actorRole: caller.role });

  if (instructorIdField) {
    await writeAuditLog(caller.userId, 'course.instructor_assigned', 'course', courseId,
      { instructor_id: instructorIdField.instructor_id },
      { outcome: 'success', actorRole: caller.role });
  }

  revalidatePath('/');
  revalidatePath('/admin/courses');
  revalidatePath(`/admin/courses/${courseId}`);
  revalidatePath('/admin/dashboard');
  revalidatePath('/instructor/courses');
  revalidatePath(`/instructor/courses/${courseId}`);
  revalidatePath('/courses');
  return { success: 'Course updated' };
}

export async function publishCourse(courseId: string, publish: boolean) {
  const auditAction = publish ? 'course.published' : 'course.unpublished';
  let caller: Awaited<ReturnType<typeof requireAdmin>>;
  try {
    caller = await requireAdmin();
  } catch (err) {
    // No denied audit row here: unauthenticated callers could otherwise
    // flood audit_logs through the service role (log poisoning).
    return { error: err instanceof Error ? err.message : 'Permission denied' };
  }

  const supabase = await createClient();
  const { data: beforeCourse } = await supabase
    .from('courses').select('status').eq('id', courseId).maybeSingle();
  const { data: updatedCourse, error } = await supabase
    .from('courses')
    .update({
      status: publish ? 'published' : 'draft',
      updated_at: new Date().toISOString(),
    })
    .eq('id', courseId)
    .select('id')
    .maybeSingle();

  if (error) {
    await writeAuditLog(caller.userId, auditAction, 'course', courseId,
      { reason: error.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: error.message || 'Could not change the course status' };
  }
  if (!updatedCourse) {
    await writeAuditLog(caller.userId, auditAction, 'course', courseId,
      { reason: 'course_not_found' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: 'Course not found' };
  }
  await writeAuditLog(caller.userId, auditAction, 'course', courseId,
    { changes: { status: { before: beforeCourse?.status ?? null, after: publish ? 'published' : 'draft' } } },
    { outcome: 'success', actorRole: caller.role });

  revalidatePath('/admin/courses');
  revalidatePath(`/admin/courses/${courseId}`);
  revalidatePath('/admin/dashboard');
  revalidatePath('/courses');
  return { success: publish ? 'Course published live.' : 'Course moved to draft.' };
}

export async function deleteCourse(courseId: string) {
  const caller = await requireRole(['admin', 'super_admin']);
  await requireStepUp(caller.userId);

  const supabase = await createClient();
  const { data: beforeCourse } = await supabase
    .from('courses').select('title, slug').eq('id', courseId).maybeSingle();
  const { data: deletedCourse, error } = await supabase
    .from('courses').delete().eq('id', courseId).select('id').maybeSingle();

  if (error) {
    await writeAuditLog(caller.userId, 'course.deleted', 'course', courseId,
      { reason: error.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: error.message || 'Could not delete the course' };
  }
  if (!deletedCourse) {
    await writeAuditLog(caller.userId, 'course.deleted', 'course', courseId,
      { reason: 'course_not_found' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: 'Course not found' };
  }
  await writeAuditLog(caller.userId, 'course.deleted', 'course', courseId,
    { title: beforeCourse?.title ?? null, slug: beforeCourse?.slug ?? null },
    { outcome: 'success', actorRole: caller.role });

  revalidatePath('/admin/courses');
  revalidatePath('/admin/dashboard');
}

export async function createCategory(formData: FormData): Promise<FormActionState> {
  let caller: Awaited<ReturnType<typeof requireRole>>;
  try {
    caller = await requireRole(['admin', 'super_admin']);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Permission denied' };
  }

  const name = (formData.get('name') as string)?.trim();
  const description = (formData.get('description') as string)?.trim();
  if (!name) return { error: 'Category name is required' };

  const supabase = await createClient();
  const { data: createdCategory, error } = await supabase.from('categories').insert({
    name,
    slug: generateSlug(name),
    description: description || null,
  }).select('id').single();

  if (error || !createdCategory) {
    await writeAuditLog(caller.userId, 'category.created', 'category', undefined,
      { name, reason: error?.code === '23505' ? 'duplicate_name' : error?.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role });
    if (error.code === '23505') {
      return { error: `A category named "${name}" already exists` };
    }
    return { error: error.message || 'Could not create the category' };
  }
  await writeAuditLog(caller.userId, 'category.created', 'category', createdCategory.id,
    { name }, { outcome: 'success', actorRole: caller.role });

  revalidatePath('/admin/categories');
  revalidatePath('/admin/courses');
  return { success: `Category "${name}" added.` };
}

export async function createCategoryAction(
  _prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  return createCategory(formData);
}

/**
 * Enrol a student in a course manually (admin / super_admin only).
 *
 * Returns { success } / { error } so the calling form can tell the admin
 * what happened: previously this returned nothing on success, so an
 * enrolment that had worked looked exactly like one that had failed
 * (9 Dec 2026 — three manual enrolments succeeded with no feedback at
 * all). A re-grant used to succeed silently too (upsert on conflict);
 * it now returns a readable "already enrolled" error instead.
 */
export async function createManualEnrolment(
  studentId: string,
  courseId: string,
  notes?: string
): Promise<FormActionState> {
  const caller = await requireRole(['admin', 'super_admin']);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Names for the confirmation message — and a readable failure if the
  // ids no longer point at a real student or course.
  const [{ data: student }, { data: course }] = await Promise.all([
    supabase.from('profiles').select('id, full_name, email').eq('id', studentId).maybeSingle(),
    supabase.from('courses').select('id, title, status').eq('id', courseId).maybeSingle(),
  ]);
  const studentName = student?.full_name || student?.email;
  if (!student || !studentName) {
    return { error: 'That student no longer exists. Pick a student from the list and try again.' };
  }
  if (!course) {
    return { error: 'That course no longer exists. Pick a course from the list and try again.' };
  }

  const { data: existing } = await supabase
    .from('enrolments')
    .select('id, is_active')
    .eq('student_id', studentId)
    .eq('course_id', courseId)
    .maybeSingle();
  if (existing && existing.is_active) {
    return { error: `${studentName} is already enrolled in "${course.title}".` };
  }
  if (existing && !existing.is_active) {
    // A revoked enrolment is reactivated instead of erroring (security
    // fix, 11 Dec 2026): revocation is reversible by an admin, so a
    // refunded student who re-pays can be restored without a new row.
    // Service role: migration 20261216000001 removes enrolments_admin_write,
    // so a user-scoped write would be RLS-denied (0 rows) after it applies.
    const adminSupabase = await createAdminClient();
    const { data: reactivatedRow, error: reactivateError } = await adminSupabase
      .from('enrolments')
      .update({
        is_active: true,
        notes: notes || 'Manual administrative enrolment (reactivated)',
      })
      .eq('id', existing.id)
      .eq('is_active', false)
      .select('id')
      .maybeSingle();
    if (reactivateError) {
      await writeAuditLog(caller.userId, 'enrolment.reactivated', 'enrolment', existing.id,
        { student_id: studentId, course_id: courseId, course_title: course.title, reason: reactivateError.message || 'db_error' },
        { outcome: 'failure', actorRole: caller.role });
      return { error: reactivateError.message || 'Could not reactivate the enrolment' };
    }
    if (!reactivatedRow) {
      await writeAuditLog(caller.userId, 'enrolment.reactivated', 'enrolment', existing.id,
        { student_id: studentId, course_id: courseId, course_title: course.title, reason: 'already_active_race' },
        { outcome: 'failure', actorRole: caller.role });
      return { error: `${studentName} is already enrolled in "${course.title}".` };
    }
    await writeAuditLog(caller.userId, 'enrolment.reactivated', 'enrolment', existing.id,
      { student_id: studentId, course_id: courseId, course_title: course.title, notes: notes || 'Manual administrative enrolment (reactivated)', changes: { is_active: { before: existing.is_active, after: true } } },
      { outcome: 'success', actorRole: caller.role });
    const reactivatedAtIso = new Date().toISOString();
    const emailTasks: Promise<unknown>[] = [
      sendAdminManualEnrolmentEmail(
        {
          studentName,
          studentEmail: student.email,
          courseTitle: course.title,
          enrolmentType: 'Manual Reactivation',
          timestampIso: reactivatedAtIso,
        },
        {
          userId: studentId,
          eventKey: `admin:enrolment:manual:${existing.id}:reactivated:${reactivatedAtIso}`,
        }
      ).then((res) => {
        if (!res.success) {
          console.error('[admin] Failed to send admin reactivation email:', res.error);
        }
      }),
    ];
    if (student.email) {
      emailTasks.push(
        sendEnrolmentEmail(student.email, studentName, course.title, {
          userId: studentId,
          courseId,
          eventKey: `enrolment:manual:${existing.id}:reactivated:${reactivatedAtIso}`,
        }).then((emailRes) => {
          if (!emailRes.success) {
            console.error('[admin] Failed to send reactivation enrolment email:', emailRes.error);
          }
        })
      );
    }
    await Promise.all(emailTasks);
    revalidatePath('/admin/enrolments');
    revalidatePath('/admin/students');
    revalidatePath('/admin/dashboard');
    return { success: `Reactivated ${studentName}'s enrolment in "${course.title}".` };
  }

  const enrolledAtIso = new Date().toISOString();
  const adminSupabase = await createAdminClient();
  const { data: insertedEnrolment, error } = await adminSupabase
    .from('enrolments')
    .insert({
      student_id: studentId,
      course_id: courseId,
      enrolled_by: user?.id,
      notes: notes || 'Manual administrative enrolment',
      is_active: true,
      enrolled_at: enrolledAtIso,
    })
    .select('id, enrolled_at')
    .single();

  if (error || !insertedEnrolment) {
    await writeAuditLog(caller.userId, 'enrolment.granted', 'enrolment', undefined,
      { student_id: studentId, course_id: courseId, course_title: course.title, reason: error?.code === '23505' ? 'already_enrolled' : error?.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role });
    // Race with a simultaneous grant of the same seat: the unique
    // (student_id, course_id) constraint rejects the second insert.
    if (error?.code === '23505') {
      return { error: `${studentName} is already enrolled in "${course.title}".` };
    }
    return { error: error?.message || 'Could not create the enrolment' };
  }

  await writeAuditLog(caller.userId, 'enrolment.granted', 'enrolment', insertedEnrolment.id,
    { student_id: studentId, course_id: courseId, course_title: course.title, notes: notes || 'Manual administrative enrolment', changes: { is_active: { before: null, after: true } } },
    { outcome: 'success', actorRole: caller.role });

  const emailTasks: Promise<unknown>[] = [
    sendAdminManualEnrolmentEmail(
      {
        studentName,
        studentEmail: student.email,
        courseTitle: course.title,
        enrolmentType: 'New Manual Enrolment',
        timestampIso: insertedEnrolment.enrolled_at || enrolledAtIso,
      },
      {
        userId: studentId,
        eventKey: `admin:enrolment:manual:${insertedEnrolment.id}`,
      }
    ).then((res) => {
      if (!res.success) {
        console.error('[admin] Failed to send admin manual enrolment email:', res.error);
      }
    }),
  ];
  if (student.email) {
    emailTasks.push(
      sendEnrolmentEmail(student.email, studentName, course.title, {
        userId: studentId,
        courseId,
        eventKey: `enrolment:manual:${insertedEnrolment.id}`,
      }).then((emailRes) => {
        if (!emailRes.success) {
          console.error('[admin] Failed to send manual enrolment email:', emailRes.error);
        }
      })
    );
  }
  await Promise.all(emailTasks);

  revalidatePath('/admin/enrolments');
  revalidatePath('/admin/students');
  revalidatePath('/admin/dashboard');

  const unpublishedWarning =
    course.status === 'published'
      ? ''
      : ` Note: "${course.title}" is ${course.status === 'coming_soon' ? 'coming soon' : course.status}, not published yet, so the student cannot see it until it is published.`;
  return { success: `Enrolled ${studentName} in "${course.title}".${unpublishedWarning}` };
}

/**
 * Grant a manual enrolment from the admin enrolments page form.
 *
 * Wired with useActionState on the form, so the signature is
 * (prevState, formData) and the form can show the confirmation (or the
 * error) inline instead of silently re-rendering the page.
 */
export async function grantManualEnrolment(
  prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const studentId = (formData.get('studentId') as string)?.trim();
  const courseId = (formData.get('courseId') as string)?.trim();
  const notes = (formData.get('notes') as string)?.trim();
  if (!studentId || !courseId) {
    return { error: 'Select a student and a course first.' };
  }
  return createManualEnrolment(studentId, courseId, notes || undefined);
}

export async function deactivateStudent(studentId: string, isActive: boolean) {
  let caller: Awaited<ReturnType<typeof requireRole>>;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Permission denied' };
  }
  const { toggleUserActiveAction } = await import('@/actions/admin-ops');
  const result = await toggleUserActiveAction(studentId, isActive);
  if (!result.error) {
    await securityAlert(isActive ? 'user-reactivated' : 'user-deactivated', isActive ? 'Account reactivated' : 'Account deactivated', `An admin ${isActive ? 'reactivated' : 'deactivated'} a user account.`, caller.userId, caller.role);
  }
  return result;
}

/**
 * Revoke an enrolment (security fix, 11 Dec 2026 — risk 8).
 *
 * The public refunds page offers a full refund within 7 days, but until
 * now there was no way to take the access back: a refunded student kept
 * the course, the videos and the certificate eligibility. Revoking sets
 * the enrolment inactive (is_enrolled() and every access gate then deny
 * it immediately) and revokes that student's certificates for the course.
 * The money refund itself is processed separately in Admin Payments.
 */
export async function revokeEnrolment(
  prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const caller = await requireRole(['admin', 'super_admin']);
  try { await requireStepUp(caller.userId); } catch (e) { return { error: e instanceof Error ? e.message : 'Step-up required' }; }
  const enrolmentId = (formData.get('enrolmentId') as string)?.trim();
  const reason = (formData.get('reason') as string)?.trim() || 'Revoked by admin';
  if (!enrolmentId) {
    return { error: 'No enrolment selected.' };
  }

  const supabase = await createClient();
  const { data: enrolment } = await supabase
    .from('enrolments')
    .select('id, student_id, course_id, is_active, student:profiles!enrolments_student_id_fkey(full_name, email), course:courses(title)')
    .eq('id', enrolmentId)
    .maybeSingle();
  if (!enrolment) {
    return { error: 'That enrolment no longer exists.' };
  }
  if (!enrolment.is_active) {
    return { error: 'That enrolment is already revoked.' };
  }

  // Service role + row check: after migration 20261216000001 drops
  // enrolments_admin_write, a user-scoped update matches 0 rows with NO
  // error, which would falsely report success (and revoke certificates)
  // while the enrolment stayed active.
  const adminSupabase = await createAdminClient();
  const { data: revokedRow, error } = await adminSupabase
    .from('enrolments')
    .update({ is_active: false })
    .eq('id', enrolmentId)
    .eq('is_active', true)
    .select('id')
    .maybeSingle();
  if (error || !revokedRow) {
    await writeAuditLog(caller.userId, 'enrolment.revoked', 'enrolment', enrolmentId,
      { student_id: enrolment.student_id, course_id: enrolment.course_id, reason: error?.message || 'already_revoked_race' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: error?.message || 'That enrolment is already revoked.' };
  }

  // Revoke the student's certificates for this course, if any.
  const { error: certError } = await adminSupabase
    .from('certificates')
    .update({
      is_valid: false,
      revoked_at: new Date().toISOString(),
      revocation_reason: reason,
    })
    .eq('student_id', enrolment.student_id)
    .eq('course_id', enrolment.course_id)
    .eq('is_valid', true);

  const studentName =
    (enrolment.student as unknown as { full_name?: string | null; email?: string } | null)
      ?.full_name ||
    (enrolment.student as unknown as { email?: string } | null)?.email ||
    'The student';
  const courseTitle =
    (enrolment.course as unknown as { title?: string } | null)?.title || 'the course';

  await writeAuditLog(caller.userId, 'enrolment.revoked', 'enrolment', enrolmentId,
    { student_id: enrolment.student_id, course_id: enrolment.course_id, course_title: courseTitle, reason, certificate_revocation_error: certError?.message ?? null, changes: { is_active: { before: enrolment.is_active, after: false } } },
    { outcome: 'success', actorRole: caller.role });

  revalidatePath('/admin/enrolments');
  revalidatePath('/admin/students');
  revalidatePath('/admin/dashboard');

  return {
    success: `Revoked ${studentName}'s enrolment in "${courseTitle}". Their certificates for this course are revoked too.`,
  };
}

const ALLOWED_PLATFORM_SETTINGS_KEYS = new Set([
  'academy_name',
  'academy_description',
  'support_email',
  'support_phone',
  'maintenance_mode',
  'certificates_enabled',
  'quizzes_enabled',
  'assignments_enabled',
  'discussions_enabled',
  'communities_enabled',
  'live_classes_enabled',
  'coupons_enabled',
  'announcements_enabled',
  'drip_content_enabled',
  'instructor_accounts_enabled',
  'prerequisites_enabled',
  'ratings_enabled',
  'reviews_enabled',
]);

export async function updatePlatformSettings(
  data: Record<string, unknown>
): Promise<FormActionState> {
  const caller = await requireRole(['super_admin']);
  try { await requireStepUp(caller.userId); } catch (e) { return { error: e instanceof Error ? e.message : 'Step-up required' }; }

  const TEXT_SETTINGS_KEYS = new Set([
    'academy_name',
    'academy_description',
    'support_email',
    'support_phone',
  ]);
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data || {})) {
    if (!ALLOWED_PLATFORM_SETTINGS_KEYS.has(key)) continue;
    if (TEXT_SETTINGS_KEYS.has(key)) {
      if (value !== null && typeof value !== 'string') {
        return { error: `Invalid value for ${key}.` };
      }
      sanitized[key] = value;
    } else {
      // Every remaining allowlisted key is a boolean feature flag.
      if (typeof value !== 'boolean') {
        return { error: `Invalid value for ${key}.` };
      }
      sanitized[key] = value;
    }
  }
  if (
    typeof sanitized.support_email === 'string' &&
    sanitized.support_email.trim() !== '' &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sanitized.support_email.trim())
  ) {
    return { error: 'Support email is not a valid email address.' };
  }

  if (Object.keys(sanitized).length === 0) {
    return { error: 'No valid settings fields provided.' };
  }

  if ('academy_name' in sanitized) {
    const name = String(sanitized.academy_name ?? '').trim();
    if (!name) return { error: 'Academy brand name is required.' };
    sanitized.academy_name = name;
  }

  const supabase = await createClient();
  const { data: updatedSettings, error } = await supabase
    .from('platform_settings')
    .update({
      ...sanitized,
      updated_at: new Date().toISOString(),
      updated_by: caller.userId,
    })
    .eq('id', 1)
    .select('id')
    .maybeSingle();

  if (error) {
    await writeAuditLog(caller.userId, 'update_platform_settings', 'platform_settings', '1',
      { attempted_keys: Object.keys(sanitized), reason: error.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: error.message || 'Could not update platform settings' };
  }
  if (!updatedSettings) {
    await writeAuditLog(caller.userId, 'update_platform_settings', 'platform_settings', '1',
      { attempted_keys: Object.keys(sanitized), reason: 'settings_row_not_found' },
      { outcome: 'failure', actorRole: caller.role });
    return { error: 'Platform settings row not found; nothing was saved.' };
  }

  await writeAuditLog(
    caller.userId,
    'update_platform_settings',
    'platform_settings',
    '1',
    sanitized,
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/');
  revalidatePath('/admin/settings');
  revalidatePath('/admin/settings/features');
  revalidatePath('/admin/audit-logs');
  return { success: 'Platform settings saved.' };
}

export async function saveGeneralSettingsAction(
  _prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  try {
    const academyName = String(formData.get('academyName') ?? '').trim();
    const supportEmail = String(formData.get('supportEmail') ?? '').trim() || null;
    const supportPhone = String(formData.get('supportPhone') ?? '').trim() || null;
    const maintenanceMode = formData.get('maintenanceMode') === 'on';

    return await updatePlatformSettings({
      academy_name: academyName,
      support_email: supportEmail,
      support_phone: supportPhone,
      maintenance_mode: maintenanceMode,
    });
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'Only super administrators can update platform settings.',
    };
  }
}

export async function toggleFeatureFlagAction(
  key: string,
  nextValue: boolean,
  _prevState: FormActionState
): Promise<FormActionState> {
  try {
    const res = await updatePlatformSettings({ [key]: nextValue });
    if (res.error) return res;
    return {
      success: nextValue ? 'Feature enabled.' : 'Feature disabled.',
    };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'Only super administrators can toggle platform features.',
    };
  }
}


/**
 * Course slideshow slides (14 Dec 2026, migration 20261214000004).
 * Cover (courses.image_url) is slide 1; these actions manage the extra
 * slides in course_images. Uploads store the original file bytes in the
 * course-images bucket — no resize, no recompression — and the public
 * slideshow renders them unoptimized, so quality is preserved end to end.
 */
function revalidateCourseSlides(courseId: string) {
  revalidatePath('/');
  revalidatePath('/courses');
  revalidatePath(`/admin/courses/${courseId}`);
}

export async function addCourseSlide(
  courseId: string,
  prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const caller = await requireRole(['admin', 'super_admin']);
  const file = formData.get('slideImage');
  if (!(file instanceof File) || file.size === 0) {
    return { error: 'Choose an image file for the new slide.' };
  }
  // Slides are photos: raster formats only (no SVG/scriptable uploads).
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'].includes(file.type)) {
    return { error: 'Slide must be a PNG, JPG, WebP, GIF or AVIF image.' };
  }
  const supabase = await createClient();
  const { data: course } = await supabase
    .from('courses').select('id').eq('id', courseId).maybeSingle();
  if (!course) return { error: 'Course not found.' };
  const { count } = await supabase
    .from('course_images').select('id', { count: 'exact', head: true })
    .eq('course_id', courseId);
  if ((count ?? 0) >= 10) return { error: 'A course can have at most 10 extra slides.' };
  const uploaded = await uploadCourseImage(file);
  if ('error' in uploaded) return { error: uploaded.error };

  const { data: last } = await supabase
    .from('course_images')
    .select('sort_order')
    .eq('course_id', courseId)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle();
  const { error } = await supabase.from('course_images').insert({
    course_id: courseId,
    image_url: uploaded.url,
    sort_order: (last?.sort_order ?? 0) + 1,
  });
  if (error) {
    const marker = `/storage/v1/object/public/${COURSE_IMAGE_BUCKET}/`;
    const idx = uploaded.url.indexOf(marker);
    if (idx >= 0) {
      const admin = await createAdminClient();
      await admin.storage.from(COURSE_IMAGE_BUCKET)
        .remove([decodeURIComponent(uploaded.url.slice(idx + marker.length))]);
    }
    return { error: error.message || 'Could not add the slide.' };
  }
  await writeAuditLog(caller.userId, 'course.updated', 'course', courseId,
    { slide_added: true }, { outcome: 'success', actorRole: caller.role });
  revalidateCourseSlides(courseId);
  return { success: 'Slide added' };
}

export async function removeCourseSlide(
  courseId: string,
  slideId: string
): Promise<FormActionState> {
  const caller = await requireRole(['admin', 'super_admin']);
  const supabase = await createClient();
  const { data: slide } = await supabase
    .from('course_images')
    .select('id, image_url')
    .eq('id', slideId)
    .eq('course_id', courseId)
    .maybeSingle();
  if (!slide) return { error: 'Slide not found.' };
  const { error } = await supabase
    .from('course_images')
    .delete()
    .eq('id', slideId)
    .eq('course_id', courseId);
  if (error) return { error: error.message || 'Could not remove the slide.' };

  // Best-effort storage cleanup for files in our own bucket, only when
  // nothing else references the same URL (cover or another slide).
  const [{ data: cover }, { count: otherSlides }] = await Promise.all([
    supabase.from('courses').select('image_url').eq('id', courseId).maybeSingle(),
    supabase.from('course_images').select('id', { count: 'exact', head: true })
      .eq('image_url', slide.image_url),
  ]);
  const marker = `/storage/v1/object/public/${COURSE_IMAGE_BUCKET}/`;
  const markerIndex = slide.image_url.indexOf(marker);
  if (markerIndex >= 0 && cover?.image_url !== slide.image_url && (otherSlides ?? 0) === 0) {
    const path = decodeURIComponent(slide.image_url.slice(markerIndex + marker.length));
    const admin = await createAdminClient();
    await admin.storage.from(COURSE_IMAGE_BUCKET).remove([path]);
  }
  await writeAuditLog(caller.userId, 'course.updated', 'course', courseId,
    { slide_removed: true }, { outcome: 'success', actorRole: caller.role });
  revalidateCourseSlides(courseId);
  return { success: 'Slide removed' };
}

export async function moveCourseSlide(
  courseId: string,
  slideId: string,
  direction: 'up' | 'down'
): Promise<FormActionState> {
  const caller = await requireRole(['admin', 'super_admin']);
  if (direction !== 'up' && direction !== 'down') return { error: 'Invalid direction.' };
  const supabase = await createClient();
  const { data: slides } = await supabase
    .from('course_images')
    .select('id, sort_order')
    .eq('course_id', courseId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  if (!slides) return { error: 'Could not load slides.' };
  const index = slides.findIndex((slide) => slide.id === slideId);
  const swapWith = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || swapWith < 0 || swapWith >= slides.length) {
    return { error: 'Slide is already at that end.' };
  }
  // Renumber the whole list in the new order (1..n) so duplicate or
  // gapped sort_order values can never make the order ambiguous.
  const reordered = [...slides];
  [reordered[index], reordered[swapWith]] = [reordered[swapWith], reordered[index]];
  for (let i = 0; i < reordered.length; i++) {
    const { error } = await supabase
      .from('course_images')
      .update({ sort_order: i + 1, updated_at: new Date().toISOString() })
      .eq('id', reordered[i].id)
      .eq('course_id', courseId);
    if (error) return { error: error.message || 'Could not reorder slides.' };
  }
  await writeAuditLog(caller.userId, 'course.updated', 'course', courseId,
    { slide_reordered: true }, { outcome: 'success', actorRole: caller.role });
  revalidateCourseSlides(courseId);
  return { success: 'Slide order updated' };
}
