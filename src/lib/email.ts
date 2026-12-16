import { SITE_CONFIG } from '@/lib/constants';
import { escapeHtml, sanitizeHref } from '@/lib/format';
import { createAdminClient } from '@/lib/supabase/server';

const RESEND_API_URL = 'https://api.resend.com/emails';
const RESEND_TIMEOUT_MS = 10_000;
const PENDING_STALE_MS = 60_000;
const EMAIL_RE = /^[^\s@<>,"'\\]+@[^\s@<>,"'\\]+\.[^\s@<>,"'\\]{2,}$/;

export type EmailTemplateName =
  | 'welcome'
  | 'enrolment'
  | 'payment_confirmation'
  | 'assessment_result'
  | 'certificate_issued'
  | 'admin_manual_enrolment'
  | 'admin_payment_notification'
  | 'security_alert'
  | 'contact_message';

export type SendEmailResult =
  | { success: true; id: string | null; deduplicated?: boolean }
  | { success: false; error: string; status?: number };

export interface EmailDeliveryOptions {
  userId?: string | null;
  eventKey?: string;
  replyTo?: string;
}

const ADMIN_NOTIFICATION_EMAIL = 'academy@jpsmartsolutions.com';

interface EmailPayload {
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  idempotencyKey?: string;
}

function cleanHeaderText(value: string): string {
  return (value || '').replace(/[\r\n\x00-\x1f\x7f<>"]+/g, ' ').trim();
}

function cleanSubject(subject: string): string {
  return (subject || '').replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim();
}

export function normalizeAndValidateEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 320) return null;
  if (/[\r\n\x00-\x1f\x7f]/.test(trimmed)) return null;
  if (!EMAIL_RE.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

function sanitizeIdempotencyKey(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[^a-zA-Z0-9:._-]/g, '_').slice(0, 256);
  return cleaned || undefined;
}

function maskEmailForLog(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const prefix = local.length > 2 ? `${local.slice(0, 2)}***` : '***';
  return `${prefix}@${domain}`;
}

export async function sendEmail({
  to,
  subject,
  html,
  replyTo,
  idempotencyKey,
}: EmailPayload): Promise<SendEmailResult> {
  const validTo = normalizeAndValidateEmail(to);
  if (!validTo) {
    console.error('[email] Rejected send attempt: invalid recipient address');
    return { success: false, error: 'Invalid recipient email address' };
  }

  const safeSubject = cleanSubject(subject);
  if (!safeSubject) {
    console.error('[email] Rejected send attempt: empty email subject');
    return { success: false, error: 'Email subject is required' };
  }

  if (!html || typeof html !== 'string' || !html.trim()) {
    console.error('[email] Rejected send attempt: empty email body');
    return { success: false, error: 'Email HTML body is required' };
  }

  const fromEmail = normalizeAndValidateEmail(
    process.env.RESEND_FROM_EMAIL || 'academy@jpsmartsolutions.com'
  );
  if (!fromEmail) {
    console.error('[email] Invalid RESEND_FROM_EMAIL configuration');
    return { success: false, error: 'Invalid sender email configuration' };
  }
  const fromName = cleanHeaderText(
    process.env.RESEND_FROM_NAME || 'JP Smart Solutions Academy'
  );

  const validReplyTo =
    normalizeAndValidateEmail(replyTo ?? SITE_CONFIG.contact.supportEmail) ||
    fromEmail;

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    const logFn = process.env.NODE_ENV === 'production' ? console.error : console.warn;
    logFn(
      `[email] RESEND_API_KEY is not configured; email not sent (to=${maskEmailForLog(validTo)}, subject="${safeSubject}")`
    );
    return { success: false, error: 'RESEND_API_KEY is not configured' };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  const safeIdem = sanitizeIdempotencyKey(idempotencyKey);
  if (safeIdem) {
    headers['Idempotency-Key'] = safeIdem;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS);

  try {
    const res = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        from: fromName ? `${fromName} <${fromEmail}>` : fromEmail,
        to: [validTo],
        reply_to: validReplyTo,
        subject: safeSubject,
        html,
      }),
      signal: controller.signal,
    });

    const rawBody = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const apiMsg =
        (parsed && typeof parsed.message === 'string' && parsed.message) ||
        (parsed && typeof parsed.error === 'string' && parsed.error) ||
        `Resend HTTP ${res.status}`;
      console.error(
        `[email] Resend rejected email (status=${res.status}, to=${maskEmailForLog(validTo)}, subject="${safeSubject}"): ${apiMsg}`
      );
      return { success: false, error: apiMsg, status: res.status };
    }

    const messageId =
      parsed && typeof parsed.id === 'string' ? parsed.id : null;
    return { success: true, id: messageId };
  } catch (err: unknown) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    const message = isTimeout
      ? `Resend request timed out after ${RESEND_TIMEOUT_MS}ms`
      : err instanceof Error
        ? err.message
        : 'Unexpected email delivery error';
    console.error(
      `[email] Delivery failed (to=${maskEmailForLog(validTo)}, subject="${safeSubject}"): ${message}`
    );
    return { success: false, error: message };
  } finally {
    clearTimeout(timeout);
  }
}

function isMissingTableOrConfigError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  // Only genuine missing-table / not-configured codes. The old fallback
  // (any message mentioning 'email_deliveries') masked real failures —
  // e.g. RLS denial 42501 — as "table unavailable" (12 Dec 2026).
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    error.code === 'SUPABASE_NOT_CONFIGURED'
  );
}

async function deliverTrackedEmail(params: {
  template: EmailTemplateName;
  to: string;
  subject: string;
  html: string;
  options?: EmailDeliveryOptions;
}): Promise<SendEmailResult> {
  const validTo = normalizeAndValidateEmail(params.to);
  if (!validTo) {
    console.error(`[email] Skipped ${params.template}: invalid recipient email`);
    return { success: false, error: 'Invalid recipient email address' };
  }

  const eventKey = params.options?.eventKey?.trim();
  const userId = params.options?.userId ?? null;
  const replyTo = params.options?.replyTo;

  if (!eventKey) {
    try {
      return await sendEmail({
        to: validTo,
        subject: params.subject,
        html: params.html,
        replyTo,
      });
    } catch (err) {
      console.error(`[email] Unexpected ${params.template} send failure:`, err);
      return { success: false, error: 'Unexpected email delivery error' };
    }
  }

  let deliveryRowId: string | null = null;
  let adminSupabase: Awaited<ReturnType<typeof createAdminClient>> | null = null;

  try {
    adminSupabase = await createAdminClient();
    const { data: inserted, error: insertError } = await adminSupabase
      .from('email_deliveries')
      .insert({
        event_key: eventKey,
        user_id: userId,
        recipient_email: validTo,
        template: params.template,
        status: 'pending',
        attempts: 1,
      })
      .select('id')
      .single();

    if (!insertError && inserted?.id) {
      deliveryRowId = inserted.id;
    } else if (insertError?.code === '23505') {
      const { data: existing } = await adminSupabase
        .from('email_deliveries')
        .select('id, status, attempts, updated_at')
        .eq('event_key', eventKey)
        .maybeSingle();

      if (existing) {
        if (existing.status === 'sent') {
          return { success: true, id: null, deduplicated: true };
        }

        const updatedMs = new Date(existing.updated_at).getTime();
        const isFreshPending =
          existing.status === 'pending' &&
          Number.isFinite(updatedMs) &&
          Date.now() - updatedMs < PENDING_STALE_MS;

        if (isFreshPending) {
          return { success: true, id: null, deduplicated: true };
        }

        const { data: claimedRetry } = await adminSupabase
          .from('email_deliveries')
          .update({
            status: 'pending',
            attempts: (existing.attempts || 1) + 1,
            error_message: null,
            recipient_email: validTo,
          })
          .eq('id', existing.id)
          .eq('status', existing.status)
          .eq('attempts', existing.attempts)
          .select('id')
          .maybeSingle();

        if (!claimedRetry) {
          return { success: true, id: null, deduplicated: true };
        }
        deliveryRowId = claimedRetry.id;
      }
    } else if (isMissingTableOrConfigError(insertError)) {
      console.warn(
        `[email] email_deliveries table unavailable for ${params.template}; sending with Resend Idempotency-Key`
      );
    } else if (insertError) {
      console.warn(
        `[email] Could not record email_deliveries row (code=${insertError.code ?? 'unknown'}: ${insertError.message}); proceeding with send`
      );
    }
  } catch (err) {
    console.warn('[email] Failed to check email_deliveries dedup; proceeding with send:', err);
  }

  let result: SendEmailResult;
  try {
    result = await sendEmail({
      to: validTo,
      subject: params.subject,
      html: params.html,
      replyTo,
      idempotencyKey: eventKey,
    });
  } catch (err) {
    console.error(`[email] Unexpected ${params.template} send failure:`, err);
    result = { success: false, error: 'Unexpected email delivery error' };
  }

  if (deliveryRowId && adminSupabase) {
    try {
      if (result.success) {
        await adminSupabase
          .from('email_deliveries')
          .update({
            status: 'sent',
            provider_id: result.id,
            error_message: null,
          })
          .eq('id', deliveryRowId);
      } else {
        await adminSupabase
          .from('email_deliveries')
          .update({
            status: 'failed',
            error_message: result.error.slice(0, 500),
          })
          .eq('id', deliveryRowId);
      }
    } catch (updateErr) {
      console.error('[email] Failed to update email_deliveries status:', updateErr);
    }
  }

  return result;
}

function getBaseUrl(): string {
  const configured = SITE_CONFIG.url?.trim();
  return configured ? configured.replace(/\/+$/, '') : 'https://academy.jpsmartsolutions.com';
}

function buildActionUrl(path: string): string {
  const safePath = sanitizeHref(path) || '/';
  if (safePath.startsWith('http://') || safePath.startsWith('https://')) {
    return safePath;
  }
  return `${getBaseUrl()}${safePath}`;
}

// Brand styled email wrapper
function getEmailTemplate(contentHtml: string) {
  const baseUrl = escapeHtml(getBaseUrl());
  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: 'Helvetica Neue', Arial, sans-serif; background-color: #F3F7FC; margin: 0; padding: 24px; color: #071525; }
          .container { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #E1EBF5; overflow: hidden; }
          .header { background: linear-gradient(135deg, #071525 0%, #0b2d55 55%, #0B63CE 100%); padding: 32px 24px; text-align: center; }
          .header h1 { color: #ffffff; margin: 0; font-size: 20px; font-weight: 800; letter-spacing: 0.5px; }
          .header p { color: #14B8D4; margin: 4px 0 0 0; font-size: 12px; font-weight: 700; text-transform: uppercase; }
          .body { padding: 32px 28px; line-height: 1.6; font-size: 14px; }
          .footer { background: #071525; padding: 24px; text-align: center; font-size: 11px; color: #8898AA; }
          .footer a { color: #14B8D4; text-decoration: none; }
          .btn { display: inline-block; background-color: #0B63CE; color: #ffffff; padding: 12px 28px; border-radius: 999px; text-decoration: none; font-weight: bold; font-size: 13px; margin-top: 16px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>JP SMART SOLUTIONS</h1>
            <p>Engineering Academy</p>
          </div>
          <div class="body">
            ${contentHtml}
          </div>
          <div class="footer">
            &copy; ${new Date().getFullYear()} JP SMART SOLUTIONS LTD. Port Harcourt, Rivers State, Nigeria.<br>
            Support: <a href="mailto:${escapeHtml(SITE_CONFIG.contact.supportEmail)}">${escapeHtml(SITE_CONFIG.contact.supportEmail)}</a> | Phone: ${escapeHtml(SITE_CONFIG.contact.phone)} | <a href="${baseUrl}">Visit Academy</a>
          </div>
        </div>
      </body>
    </html>
  `;
}

export async function sendWelcomeEmail(
  to: string,
  name: string,
  options?: EmailDeliveryOptions
): Promise<SendEmailResult> {
  const safeName = escapeHtml(name || 'Engineer');
  const coursesUrl = escapeHtml(buildActionUrl('/courses'));
  const content = `
    <h2>Welcome to JP Smart Solutions Academy, ${safeName}!</h2>
    <p>Thank you for creating your account. You now have access to Nigeria's specialized technical training portal for ETAP software, power system analysis, and solar PV engineering.</p>
    <p>Get started by browsing our available curricula or exploring lesson previews:</p>
    <div style="text-align: center; margin: 24px 0;">
      <a href="${coursesUrl}" class="btn">Explore Course Catalogue</a>
    </div>
  `;
  return deliverTrackedEmail({
    template: 'welcome',
    to,
    subject: 'Welcome to JP Smart Solutions Academy',
    html: getEmailTemplate(content),
    options,
  });
}

export async function sendEnrolmentEmail(
  to: string,
  name: string,
  courseName: string,
  options?: EmailDeliveryOptions & { courseId?: string }
): Promise<SendEmailResult> {
  const safeName = escapeHtml(name || 'Student');
  const safeCourse = escapeHtml(courseName || 'your course');
  const targetPath =
    options?.courseId && /^[0-9a-f-]{36}$/i.test(options.courseId)
      ? `/student/courses/${options.courseId}`
      : '/student/dashboard';
  const portalUrl = escapeHtml(buildActionUrl(targetPath));
  const content = `
    <h2>Enrolment Confirmed!</h2>
    <p>Dear ${safeName},</p>
    <p>Your enrolment in <strong>${safeCourse}</strong> has been successfully activated.</p>
    <p>You can now access high-definition lesson masterclasses, download calculation files, and test your engineering skills.</p>
    <div style="text-align: center; margin: 24px 0;">
      <a href="${portalUrl}" class="btn">Open Your Course</a>
    </div>
  `;
  return deliverTrackedEmail({
    template: 'enrolment',
    to,
    subject: `Enrolment Confirmed: ${cleanSubject(courseName || 'Course')}`,
    html: getEmailTemplate(content),
    options,
  });
}

export async function sendPaymentConfirmation(
  to: string,
  name: string,
  courseName: string,
  amount: number,
  reference: string,
  currency: string = 'NGN',
  options?: EmailDeliveryOptions
): Promise<SendEmailResult> {
  const safeName = escapeHtml(name || 'Student');
  const safeCourse = escapeHtml(courseName || 'your course');
  const safeReference = escapeHtml(reference);
  const safeCurrency = escapeHtml((currency || 'NGN').toUpperCase());
  const formattedAmount = escapeHtml(
    new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(amount)
  );
  const dashboardUrl = escapeHtml(buildActionUrl('/student/dashboard'));
  const content = `
    <h2>Payment Receipt</h2>
    <p>Dear ${safeName},</p>
    <p>We have successfully verified your payment of <strong>${safeCurrency} ${formattedAmount}</strong> for <strong>${safeCourse}</strong>.</p>
    <p><strong>Transaction Reference:</strong> <code>${safeReference}</code></p>
    <div style="text-align: center; margin: 24px 0;">
      <a href="${dashboardUrl}" class="btn">Access Your Course</a>
    </div>
  `;
  return deliverTrackedEmail({
    template: 'payment_confirmation',
    to,
    subject: `Payment Receipt: ${cleanSubject(courseName || 'Course')} (Ref: ${cleanSubject(reference)})`,
    html: getEmailTemplate(content),
    options,
  });
}

export async function sendAssessmentResult(
  to: string,
  name: string,
  courseName: string,
  score: number,
  passed: boolean,
  options?: EmailDeliveryOptions & { assessmentTitle?: string; resultsPath?: string }
): Promise<SendEmailResult> {
  const safeName = escapeHtml(name || 'Student');
  const safeCourse = escapeHtml(courseName || 'Course Assessment');
  const safeAssessmentTitle = options?.assessmentTitle
    ? escapeHtml(options.assessmentTitle)
    : null;
  const safeScore = escapeHtml(String(score));
  const statusText = passed ? 'Passed' : 'Needs Review';
  const resultsUrl = escapeHtml(
    buildActionUrl(options?.resultsPath || '/student/assessments')
  );
  const labelHtml = safeAssessmentTitle
    ? `<strong>${safeAssessmentTitle}</strong> (${safeCourse})`
    : `<strong>${safeCourse}</strong>`;
  const content = `
    <h2>Assessment Result: ${statusText}</h2>
    <p>Dear ${safeName},</p>
    <p>Your assessment submission for ${labelHtml} has been graded.</p>
    <p><strong>Your Final Score:</strong> ${safeScore}%</p>
    <p>${passed ? 'Congratulations on mastering this assessment!' : 'You may review the course lessons and retake the assessment when ready.'}</p>
    <div style="text-align: center; margin: 24px 0;">
      <a href="${resultsUrl}" class="btn">View Assessment Breakdown</a>
    </div>
  `;
  return deliverTrackedEmail({
    template: 'assessment_result',
    to,
    subject: `Assessment Result: ${cleanSubject(options?.assessmentTitle || courseName || 'Assessment')} - ${safeScore}%`,
    html: getEmailTemplate(content),
    options,
  });
}

export async function sendCertificateIssuedEmail(
  to: string,
  name: string,
  courseName: string,
  certificateNumber: string,
  options?: EmailDeliveryOptions
): Promise<SendEmailResult> {
  const safeName = escapeHtml(name || 'Student');
  const safeCourse = escapeHtml(courseName || 'your course');
  const safeCertNumber = escapeHtml(certificateNumber);
  const verifyUrl = escapeHtml(
    buildActionUrl(`/certificates/view/${encodeURIComponent(certificateNumber)}`)
  );
  const content = `
    <h2>Certificate Issued!</h2>
    <p>Dear ${safeName},</p>
    <p>Congratulations on completing <strong>${safeCourse}</strong> and meeting all assessment requirements.</p>
    <p>Your verified certificate has been issued with credential number <code>${safeCertNumber}</code>.</p>
    <div style="text-align: center; margin: 24px 0;">
      <a href="${verifyUrl}" class="btn">View / Download Certificate</a>
    </div>
  `;
  return deliverTrackedEmail({
    template: 'certificate_issued',
    to,
    subject: `Certificate Issued: ${cleanSubject(courseName || 'Course')} (#${cleanSubject(certificateNumber)})`,
    html: getEmailTemplate(content),
    options,
  });
}

function formatAdminTimestamp(timestampIso?: string): string {
  const date = timestampIso ? new Date(timestampIso) : new Date();
  if (Number.isNaN(date.getTime())) return 'Unavailable';
  return `${date.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

export async function sendAdminManualEnrolmentEmail(
  params: {
    studentName: string;
    studentEmail?: string | null;
    courseTitle: string;
    enrolmentType: 'New Manual Enrolment' | 'Manual Reactivation';
    timestampIso?: string;
  },
  options?: EmailDeliveryOptions
): Promise<SendEmailResult> {
  const safeStudentName = escapeHtml(params.studentName || 'Student');
  const validStudentEmail = normalizeAndValidateEmail(params.studentEmail);
  const safeStudentEmail = escapeHtml(validStudentEmail || 'Not provided');
  const safeCourse = escapeHtml(params.courseTitle || 'Course');
  const safeType = escapeHtml(params.enrolmentType);
  const safeTimestamp = escapeHtml(formatAdminTimestamp(params.timestampIso));
  const adminUrl = escapeHtml(buildActionUrl('/admin/enrolments'));

  const content = `
    <h2>Admin Notice: ${safeType}</h2>
    <p>A manual course enrolment has been processed on the academy portal.</p>
    <p>
      <strong>Student:</strong> ${safeStudentName} (${safeStudentEmail})<br>
      <strong>Course:</strong> ${safeCourse}<br>
      <strong>Enrolment Type:</strong> ${safeType}<br>
      <strong>Timestamp:</strong> ${safeTimestamp}
    </p>
    <div style="text-align: center; margin: 24px 0;">
      <a href="${adminUrl}" class="btn">Open Admin Enrolments</a>
    </div>
  `;

  return deliverTrackedEmail({
    template: 'admin_manual_enrolment',
    to: ADMIN_NOTIFICATION_EMAIL,
    subject: `[Admin] ${cleanSubject(params.enrolmentType)}: ${cleanSubject(params.courseTitle || 'Course')} — ${cleanSubject(params.studentName || 'Student')}`,
    html: getEmailTemplate(content),
    options: {
      ...options,
      replyTo: validStudentEmail || SITE_CONFIG.contact.supportEmail,
    },
  });
}

export async function sendAdminPaymentNotificationEmail(
  params: {
    studentName: string;
    studentEmail?: string | null;
    courseTitle: string;
    amount: number;
    currency: string;
    reference: string;
    paymentId?: string;
    timestampIso?: string;
  },
  options?: EmailDeliveryOptions
): Promise<SendEmailResult> {
  const safeStudentName = escapeHtml(params.studentName || 'Student');
  const validStudentEmail = normalizeAndValidateEmail(params.studentEmail);
  const safeStudentEmail = escapeHtml(validStudentEmail || 'Not provided');
  const safeCourse = escapeHtml(params.courseTitle || 'Course');
  const safeCurrency = escapeHtml((params.currency || 'NGN').toUpperCase());
  const formattedAmount = escapeHtml(
    new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(params.amount)
  );
  const safeReference = escapeHtml(params.reference);
  const safePaymentId = params.paymentId ? escapeHtml(params.paymentId) : null;
  const safeTimestamp = escapeHtml(formatAdminTimestamp(params.timestampIso));
  const adminUrl = escapeHtml(buildActionUrl('/admin/payments'));

  const content = `
    <h2>Admin Notice: Verified Payment &amp; Enrolment</h2>
    <p>A student payment has been verified and course enrolment is now active.</p>
    <p>
      <strong>Student:</strong> ${safeStudentName} (${safeStudentEmail})<br>
      <strong>Course:</strong> ${safeCourse}<br>
      <strong>Amount Paid:</strong> ${safeCurrency} ${formattedAmount}<br>
      <strong>Payment Reference:</strong> <code>${safeReference}</code><br>
      ${safePaymentId ? `<strong>Payment ID:</strong> <code>${safePaymentId}</code><br>` : ''}
      <strong>Timestamp:</strong> ${safeTimestamp}
    </p>
    <div style="text-align: center; margin: 24px 0;">
      <a href="${adminUrl}" class="btn">Open Admin Payments</a>
    </div>
  `;

  return deliverTrackedEmail({
    template: 'admin_payment_notification',
    to: ADMIN_NOTIFICATION_EMAIL,
    subject: `[Admin] Payment Verified: ${cleanSubject((params.currency || 'NGN').toUpperCase())} ${formattedAmount} — ${cleanSubject(params.courseTitle || 'Course')}`,
    html: getEmailTemplate(content),
    options: {
      ...options,
      replyTo: validStudentEmail || SITE_CONFIG.contact.supportEmail,
    },
  });
}

export async function sendSecurityAlertEmail(params:{title:string;detail:string}, options?:EmailDeliveryOptions):Promise<SendEmailResult>{
  const content=`<h2>Security Alert: ${escapeHtml(params.title)}</h2><p>${escapeHtml(params.detail)}</p><p>Timestamp: ${escapeHtml(formatAdminTimestamp())}</p><p>Review Audit Logs in the Academy admin console. Do not reply with passwords or codes.</p>`;
  return deliverTrackedEmail({template:'security_alert',to:process.env.SECURITY_ALERT_EMAIL||ADMIN_NOTIFICATION_EMAIL,subject:`[Security] ${cleanSubject(params.title)}`,html:getEmailTemplate(content),options});
}

export async function sendContactMessageEmail(params: {
  to: string;
  name: string;
  email: string;
  phone?: string | null;
  courseInterest?: string | null;
  message: string;
  messageId: string;
}): Promise<SendEmailResult> {
  const rows: Array<[string, string]> = [
    ['Name', params.name],
    ['Email', params.email],
    ['Phone / WhatsApp', params.phone || 'Not provided'],
    ['Course of interest', params.courseInterest || 'General Inquiry'],
  ];
  const content = `
    <h2>New Academy Contact Message</h2>
    ${rows.map(([k, v]) => `<p><strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}</p>`).join('')}
    <p><strong>Message:</strong></p>
    <p>${escapeHtml(params.message).replace(/\n/g, '<br>')}</p>
    <p style="color:#607086;font-size:12px;">Reply directly to this email to reach the sender. Reference: ${escapeHtml(params.messageId)}</p>
  `;
  return deliverTrackedEmail({
    template: 'contact_message',
    to: params.to,
    subject: `Academy contact: ${cleanSubject(params.courseInterest || 'General Inquiry')} - ${cleanSubject(params.name)}`,
    html: getEmailTemplate(content),
    options: {
      replyTo: params.email,
      eventKey: `contact:${params.messageId}:${params.to}`,
    },
  });
}
