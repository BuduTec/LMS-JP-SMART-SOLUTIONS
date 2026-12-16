'use client';
export function PrintCertificateButton() {
  return <button onClick={() => window.print()} className="btn-primary text-xs py-2 px-5 font-bold print:hidden">Download / Print PDF</button>;
}
