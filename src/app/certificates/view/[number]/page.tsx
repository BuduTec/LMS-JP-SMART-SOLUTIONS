import Link from 'next/link';
import { notFound } from 'next/navigation';
import { createAdminClient } from '@/lib/supabase/server';
import { CertificateDocument } from '@/components/certificates/CertificateDocument';
import { PrintCertificateButton } from '@/components/certificates/PrintCertificateButton';

export const dynamic = 'force-dynamic';

export default async function CertificateViewPage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  const certificateId = decodeURIComponent(number).trim().toUpperCase();
  const supabase = await createAdminClient();
  const { data: cert } = await supabase
    .from('certificates')
    .select('*, student:profiles(full_name), course:courses(title, duration_text, learning_objectives)')
    .eq('certificate_number', certificateId)
    .maybeSingle();

  if (!cert || cert.is_valid !== true || cert.revoked_at) notFound();

  const serialRaw = (cert as { serial_number?: number | null }).serial_number;
  const serial = serialRaw ? String(serialRaw).padStart(3, '0') : null;

  return (
    <main className="min-h-screen bg-slate-100 py-8 px-4 print:bg-white print:p-0">
      <div className="max-w-6xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
          <Link href={`/certificates/verify/${cert.certificate_number}`} className="text-sm font-semibold text-jpblue">
            Verify this certificate
          </Link>
          <PrintCertificateButton />
        </div>
        <CertificateDocument
          data={{
            studentName: cert.student?.full_name || 'Name not recorded',
            courseTitle: cert.course?.title || 'Course',
            durationText: cert.course?.duration_text,
            topics: cert.course?.learning_objectives,
            issuedAt: cert.issued_at,
            serial,
            certificateId: cert.certificate_number,
          }}
        />
      </div>
    </main>
  );
}
