import { createAdminClient } from '@/lib/supabase/server';
import { buildCertificatePdf } from '@/lib/certificate-pdf';

export const dynamic = 'force-dynamic';

/**
 * Real PDF download for a certificate. Replaces the old
 * window.print() button, which silently did nothing in mobile
 * in-app browsers (WhatsApp/Gmail webviews).
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ number: string }> },
) {
  const { number } = await params;
  let certificateId: string;
  try {
    certificateId = decodeURIComponent(number).trim().toUpperCase();
  } catch {
    return new Response('Certificate not found', { status: 404 });
  }
  const supabase = await createAdminClient();
  const { data: cert } = await supabase
    .from('certificates')
    .select('*, student:profiles(full_name), course:courses(title, duration_text, learning_objectives)')
    .eq('certificate_number', certificateId)
    .maybeSingle();

  if (!cert || cert.is_valid !== true || cert.revoked_at) {
    return new Response('Certificate not found', { status: 404 });
  }

  const pdf = buildCertificatePdf({
    studentName: cert.student?.full_name || 'Name not recorded',
    courseTitle: cert.course?.title || 'Course',
    durationText: cert.course?.duration_text,
    topics: cert.course?.learning_objectives,
    issuedAt: cert.issued_at,
    certificateId: cert.certificate_number,
  });

  return new Response(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${cert.certificate_number}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
