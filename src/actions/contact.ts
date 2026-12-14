'use server';

import { headers } from 'next/headers';
import { createAdminClient } from '@/lib/supabase/server';
import { checkRateLimit } from '@/lib/rate-limit';
import { normalizeAndValidateEmail, sendContactMessageEmail } from '@/lib/email';

const RECIPIENTS = ['academy@jpsmartsolutions.com', 'info@jpsmartsolutions.com'];

export async function submitContactMessage(formData: FormData) {
  // Honeypot: real visitors never fill this hidden field.
  if (String(formData.get('website') || '').trim()) {
    return { error: 'Your message could not be sent. Please try again.' };
  }
  const name = String(formData.get('name') || '').trim().slice(0, 120);
  const email = normalizeAndValidateEmail(String(formData.get('email') || ''));
  const phone = String(formData.get('phone') || '').trim().slice(0, 40) || null;
  const courseInterest =
    String(formData.get('courseInterest') || '').trim().slice(0, 160) || null;
  const message = String(formData.get('message') || '').trim().slice(0, 5000);

  if (name.length < 2) return { error: 'Please enter your name.' };
  if (!email) return { error: 'Please enter a valid email address.' };
  if (message.length < 10) return { error: 'Please write a message of at least 10 characters.' };

  const h = await headers();
  const ip = (h.get('x-forwarded-for') || h.get('x-real-ip') || 'unknown')
    .split(',')[0]
    .trim()
    .slice(0, 64);
  const limit = await checkRateLimit(`contact:${ip}:${email}`, 5, 3600);
  if (!limit.allowed) return { error: limit.message };
  // IP-only cap too, so rotating sender emails cannot bypass the limit.
  const ipLimit = await checkRateLimit(`contact-ip:${ip}`, 10, 3600);
  if (!ipLimit.allowed) return { error: ipLimit.message };

  let admin;
  try {
    admin = await createAdminClient();
  } catch {
    return { error: 'Messaging is unavailable right now. Please use WhatsApp or email info@jpsmartsolutions.com.' };
  }

  const { data: saved, error: saveError } = await admin
    .from('contact_messages')
    .insert({ name, email, phone, course_interest: courseInterest, message })
    .select('id')
    .single();
  if (saveError || !saved?.id) {
    console.error('[contact] save failed:', saveError?.code, saveError?.message);
    return { error: 'Your message could not be saved. Please use WhatsApp or email info@jpsmartsolutions.com.' };
  }

  const results = await Promise.all(
    RECIPIENTS.map((to) =>
      sendContactMessageEmail({ to, name, email, phone, courseInterest, message, messageId: saved.id })
    )
  );
  const sent = results.some((r) => r.success);
  await admin
    .from('contact_messages')
    .update({ email_status: sent ? 'sent' : 'failed' })
    .eq('id', saved.id);

  if (!sent) {
    return {
      error:
        'Your message was saved, but email delivery failed. Please also reach us on WhatsApp so we do not miss it.',
    };
  }
  return { success: true };
}
