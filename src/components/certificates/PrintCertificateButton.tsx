/**
 * Real PDF file download. The previous window.print() button
 * silently did nothing in mobile in-app browsers (WhatsApp/Gmail
 * webviews), so students on phones could not download anything.
 */
export function PrintCertificateButton({ certificateId }: { certificateId: string }) {
  return (
    <a
      href={`/certificates/view/${encodeURIComponent(certificateId)}/download`}
      download={`${certificateId}.pdf`}
      className="btn-primary text-xs py-2 px-5 font-bold print:hidden"
    >
      Download PDF
    </a>
  );
}
