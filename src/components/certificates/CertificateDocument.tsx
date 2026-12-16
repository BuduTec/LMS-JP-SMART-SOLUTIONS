import QRCode from 'qrcode';
import { CERT_HEADER, CERT_ORNAMENT, CERT_SEAL, CERT_SIGNATURE } from './certificate-assets';

export interface CertificateDocumentData {
  studentName: string;
  courseTitle: string;
  durationText?: string | null;
  topics?: string[] | null;
  issuedAt: string;
  serial: string | null;
  certificateId: string;
}

function ordinal(day: number) {
  if (day >= 11 && day <= 13) return `${day}th`;
  return `${day}${['th', 'st', 'nd', 'rd'][day % 10] || 'th'}`;
}

export function formatCertificateDate(value: string) {
  const d = new Date(value);
  const month = d.toLocaleDateString('en-GB', { month: 'long', timeZone: 'Africa/Lagos' });
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', year: 'numeric', timeZone: 'Africa/Lagos',
  }).formatToParts(d);
  const day = Number(parts.find((p) => p.type === 'day')?.value || d.getDate());
  const year = parts.find((p) => p.type === 'year')?.value || d.getFullYear();
  return `${ordinal(day)} of ${month}, ${year}`;
}

/**
 * Exact design/structure from Jesse Ekwe's sample certificate
 * (035-_Engr_Stephen.pdf): A4 landscape, blue notched border, JP header
 * block, gold ornament/title, seal, Director signature, RC + S/N.
 * Only the variable fields change.
 */
export async function CertificateDocument({ data }: { data: CertificateDocumentData }) {
  const verifyUrl = `https://academy.jpsmartsolutions.com/certificates/verify/${encodeURIComponent(data.certificateId)}`;
  const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
    errorCorrectionLevel: 'M', margin: 1, width: 320,
    color: { dark: '#111111', light: '#ffffff' },
  });
  const topics = (data.topics || []).map((t) => t.trim().replace(/\.+$/, '')).filter(Boolean).slice(0, 8);
  const duration = data.durationText?.trim();
  const showDuration = !!duration && !/self[- ]paced/i.test(duration);
  const recognition = showDuration
    ? `In recognition of their successful completion of the ${duration} training Program on`
    : 'In recognition of their successful completion of the training Program on';
  const topicList = topics.length > 1
    ? `${topics.slice(0, -1).join(', ')} and ${topics[topics.length - 1]}`
    : topics[0];
  const courseLine = topics.length
    ? `${data.courseTitle.replace(/\.+$/, '')}, with practical training in ${topicList}.`
    : `${data.courseTitle.replace(/\.+$/, '')}.`;
  const nameSize = data.studentName.length > 34 ? 2.1 : data.studentName.length > 26 ? 2.55 : 3.05;
  const courseSize = courseLine.length > 320 ? 1.25 : courseLine.length > 220 ? 1.42 : 1.62;

  return (
    <div className="cert-wrap">
      <style>{`
        .cert-wrap{container-type:inline-size;width:min(1122px,100%);margin:0 auto}
        .cert{position:relative;width:100%;aspect-ratio:842.25/595.5;background:#fff;color:#111;overflow:hidden;font-family:Arial,Helvetica,sans-serif}
        .cert-border{position:absolute;inset:2.2% 2.6%;border:.28cqw solid #0066d6}
        .cert-border:before,.cert-border:after{content:"";position:absolute;width:4.2cqw;height:4.2cqw;background:#fff;border:.28cqw solid #0066d6;border-radius:50%}
        .cert-border:before{top:-2.35cqw;left:-2.35cqw;border-top-color:transparent;border-left-color:transparent;transform:rotate(0deg)}
        .cert-border:after{bottom:-2.35cqw;right:-2.35cqw;border-bottom-color:transparent;border-right-color:transparent}
        .cert-corner{position:absolute;width:4.2cqw;height:4.2cqw;background:#fff;border:.28cqw solid #0066d6;border-radius:50%;z-index:2}
        .cert-corner.tr{top:.1%;right:.7%;border-top-color:transparent;border-right-color:transparent}
        .cert-corner.bl{bottom:.1%;left:.7%;border-bottom-color:transparent;border-left-color:transparent}
        .cert-header{position:absolute;top:3.9%;left:37.2%;width:25.6%;height:20.1%;object-fit:fill}
        .cert-date{position:absolute;top:9.7%;right:7.8%;font-size:1.75cqw;font-weight:600}
        .cert-ornament{position:absolute;top:26.2%;left:41.3%;width:17.3%}
        .cert-title{position:absolute;top:32.5%;left:0;right:0;text-align:center;color:#bd9a4a;font-family:Georgia,'Times New Roman',serif;font-style:italic;font-weight:700;font-size:4.1cqw;letter-spacing:.35cqw}
        .cert-awarded{position:absolute;top:43.8%;left:0;right:0;text-align:center;color:#777;font-size:1.9cqw}
        .cert-name{position:absolute;top:48.2%;left:5%;right:5%;text-align:center;font-weight:500;text-transform:uppercase;white-space:nowrap}
        .cert-name-line{position:absolute;top:54.6%;left:33%;right:33%;border-top:.14cqw solid #999}
        .cert-recognition{position:absolute;top:55.4%;left:6%;right:6%;text-align:center;color:#666;font-size:1.62cqw}
        .cert-course{position:absolute;top:59%;left:8.5%;right:8.5%;max-height:17%;overflow:hidden;text-align:center;color:#666;font-weight:700;line-height:1.45}
        .cert-rc{position:absolute;left:25.9%;bottom:13.1%;font-size:1.72cqw;font-weight:700;line-height:1.55}
        .cert-id{display:block;margin-top:.45cqw;font-size:.92cqw;font-weight:600;letter-spacing:.04cqw;color:#666;white-space:nowrap}
        .cert-seal{position:absolute;left:42%;bottom:9.5%;width:16%}
        .cert-sign{position:absolute;right:20%;bottom:16.5%;width:14.5%}
        .cert-sign-line{position:absolute;right:19.5%;bottom:15.6%;width:15.5%;border-top:.14cqw solid #666}
        .cert-director{position:absolute;right:23.2%;bottom:11.8%;color:#666;font-size:1.55cqw}
        .cert-qr{position:absolute;left:10.5%;bottom:9%;width:9.5%;text-align:center}
        .cert-qr img{width:100%;display:block}
        .cert-qr span{display:block;margin-top:.3cqw;font-size:.85cqw;font-weight:600;letter-spacing:.08cqw;color:#666}
        @media print{html,body{height:100%;overflow:hidden}body *{visibility:hidden}.cert-wrap,.cert-wrap *{visibility:visible}.cert-wrap{position:absolute;inset:0;width:100%}@page{size:A4 landscape;margin:0}}
      `}</style>
      <div className="cert" aria-label={`Certificate of Completion for ${data.studentName}`}>
        <div className="cert-border" />
        <div className="cert-corner tr" /><div className="cert-corner bl" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="cert-header" src={CERT_HEADER} alt="JP Smart Solutions Ltd" />
        <div className="cert-date">{formatCertificateDate(data.issuedAt)}</div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="cert-ornament" src={CERT_ORNAMENT} alt="" />
        <div className="cert-title">CERTIFICATE OF COMPLETION</div>
        <div className="cert-awarded">This certificate is awarded to</div>
        <div className="cert-name" style={{ fontSize: `${nameSize}cqw` }}>{data.studentName}</div>
        <div className="cert-name-line" />
        <div className="cert-recognition">{recognition}</div>
        <div className="cert-course" style={{ fontSize: `${courseSize}cqw` }}>{courseLine}</div>
        <div className="cert-qr">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qrDataUrl} alt={`QR code to verify certificate ${data.certificateId}`} />
          <span>SCAN TO VERIFY</span>
        </div>
        <div className="cert-rc">
          RC: 8590354
          {data.serial ? <><br />S/N. {data.serial}</> : null}
          <span className="cert-id">ID: {data.certificateId}</span>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="cert-seal" src={CERT_SEAL} alt="Course Completed seal" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="cert-sign" src={CERT_SIGNATURE} alt="Director signature" />
        <div className="cert-sign-line" />
        <div className="cert-director">Director</div>
      </div>
    </div>
  );
}
