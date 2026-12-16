import { deflateSync, inflateSync } from 'zlib';
import QRCode from 'qrcode';
import {
  CERT_HEADER,
  CERT_ORNAMENT,
  CERT_SEAL,
  CERT_SIGNATURE,
} from '@/components/certificates/certificate-assets';
import {
  formatCertificateDate,
  type CertificateDocumentData,
} from '@/components/certificates/CertificateDocument';

/**
 * Server-generated A4 landscape PDF of the certificate.
 *
 * The Download button used to rely on window.print(), which silently
 * does nothing in several mobile in-app browsers (WhatsApp/Gmail
 * webviews), so students on phones could not download anything.
 * This renders the same layout as CertificateDocument (positions are
 * the CSS percentages/cqw sizes from that component, mapped onto an
 * A4 landscape page) as a real PDF file download.
 *
 * No PDF library is bundled: the file is assembled directly with the
 * standard Helvetica/Times fonts, the extracted PNG artwork embedded
 * as image XObjects, and the QR code drawn as vector modules.
 */

const PAGE_W = 841.89; // A4 landscape, pt
const PAGE_H = 595.28;
const CQW = PAGE_W / 100; // 1cqw in the CSS layout

// Glyph widths (per 1000em) for ASCII 32-126, metric-compatible with
// the PDF standard fonts used below (Helvetica, Helvetica-Bold,
// Times-BoldItalic), so centering/wrapping matches what renders.
const WIDTHS: Record<string, number[]> = {
  F1: '278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584'.split(',').map(Number),
  F2: '278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584'.split(',').map(Number),
  F3: '250,389,555,500,500,833,778,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,832,667,667,667,722,667,667,722,778,389,500,667,611,889,722,722,611,722,667,556,611,722,667,889,667,611,611,333,278,333,570,500,333,500,500,444,500,444,333,500,556,278,278,500,278,778,556,500,500,500,389,389,278,556,444,667,500,444,389,348,220,348,570'.split(',').map(Number),
};

function textWidth(font: string, size: number, text: string, letterSpacing = 0): number {
  const widths = WIDTHS[font];
  let total = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    total += code >= 32 && code <= 126 ? widths[code - 32] : 556;
  }
  return (total / 1000) * size + letterSpacing * Math.max(0, text.length - 1);
}

function escapePdfText(text: string): string {
  // WinAnsi-safe: keep Latin-1, replace anything else, escape syntax.
  return text
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '-')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

interface DecodedPng {
  width: number;
  height: number;
  rgb: Buffer;
  alpha: Buffer | null;
}

function decodePng(dataUri: string): DecodedPng {
  const buf = Buffer.from(dataUri.split(',')[1], 'base64');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 2;
  const idat: Buffer[] = [];
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const rowOut = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? rowOut[x - channels] : 0;
      const up = prev ? prev[x] : 0;
      const upLeft = prev && x >= channels ? prev[x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      rowOut[x] = (rowIn[x] + predictor) & 0xff;
    }
  }
  if (channels === 3) return { width, height, rgb: pixels, alpha: null };
  const rgb = Buffer.alloc(width * height * 3);
  const alpha = Buffer.alloc(width * height);
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = pixels[i * 4];
    rgb[i * 3 + 1] = pixels[i * 4 + 1];
    rgb[i * 3 + 2] = pixels[i * 4 + 2];
    alpha[i] = pixels[i * 4 + 3];
  }
  return { width, height, rgb, alpha };
}

const n = (v: number) => Number(v.toFixed(2)).toString();
const xPct = (pct: number) => (pct / 100) * PAGE_W;
const yTopPct = (pct: number) => PAGE_H - (pct / 100) * PAGE_H; // PDF y of a CSS top %
const yBottomPct = (pct: number) => (pct / 100) * PAGE_H; // PDF y of a CSS bottom %

function wrapText(font: string, size: number, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && textWidth(font, size, candidate) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export function buildCertificatePdf(data: CertificateDocumentData): Buffer {
  const verifyUrl = `https://academy.jpsmartsolutions.com/certificates/verify/${encodeURIComponent(data.certificateId)}`;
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
  const name = data.studentName.toUpperCase();
  const nameSize = (name.length > 34 ? 2.1 : name.length > 26 ? 2.55 : 3.05) * CQW;
  const courseSize = (courseLine.length > 320 ? 1.25 : courseLine.length > 220 ? 1.42 : 1.62) * CQW;

  const images = {
    Im1: decodePng(CERT_HEADER),
    Im2: decodePng(CERT_ORNAMENT),
    Im3: decodePng(CERT_SEAL),
    Im4: decodePng(CERT_SIGNATURE),
  };

  const ops: string[] = [];
  const text = (
    font: string,
    size: number,
    color: string,
    value: string,
    x: number,
    baselineY: number,
    letterSpacing = 0,
  ) => {
    ops.push(
      `BT /${font} ${n(size)} Tf ${color} ${n(letterSpacing)} Tc 1 0 0 1 ${n(x)} ${n(baselineY)} Tm (${escapePdfText(value)}) Tj ET`,
    );
  };
  const centered = (
    font: string,
    size: number,
    color: string,
    value: string,
    topPct: number,
    letterSpacing = 0,
  ) => {
    const w = textWidth(font, size, value, letterSpacing);
    text(font, size, color, value, (PAGE_W - w) / 2, yTopPct(topPct) - size * 0.85, letterSpacing);
  };
  const image = (nameKey: string, x: number, yBottom: number, w: number, h: number) => {
    ops.push(`q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(yBottom)} cm /${nameKey} Do Q`);
  };

  // White page + blue notched border (CSS .cert-border + corners).
  ops.push(`1 1 1 rg 0 0 ${n(PAGE_W)} ${n(PAGE_H)} re f`);
  const bx = xPct(2.6);
  const by = yBottomPct(2.2);
  const bw = xPct(94.8);
  const bh = (95.6 / 100) * PAGE_H;
  ops.push(`0 0.4 0.839 RG ${n(0.28 * CQW)} w ${n(bx)} ${n(by)} ${n(bw)} ${n(bh)} re S`);
  const cornerR = 2.1 * CQW;
  const k = 0.5523 * cornerR;
  const notch = (cx: number, cy: number, sx: number, sy: number) => {
    // White disc over the square corner, then the quarter arc.
    ops.push(`1 1 1 rg ${n(cx - cornerR)} ${n(cy - cornerR)} ${n(cornerR * 2)} ${n(cornerR * 2)} re f`);
    ops.push(
      `0 0.4 0.839 RG ${n(0.28 * CQW)} w ` +
        `${n(cx + sx * cornerR)} ${n(cy)} m ` +
        `${n(cx + sx * cornerR)} ${n(cy + sy * k)} ${n(cx + sx * k)} ${n(cy + sy * cornerR)} ${n(cx)} ${n(cy + sy * cornerR)} c S`,
    );
  };
  notch(bx, by + bh, 1, -1);
  notch(bx + bw, by + bh, -1, -1);
  notch(bx, by, 1, 1);
  notch(bx + bw, by, -1, 1);

  // Header artwork, date, ornament, title.
  image('Im1', xPct(37.2), yTopPct(3.9) - (20.1 / 100) * PAGE_H, xPct(25.6), (20.1 / 100) * PAGE_H);
  const dateText = formatCertificateDate(data.issuedAt);
  const dateSize = 1.75 * CQW;
  text('F2', dateSize, '0.07 0.07 0.07 rg', dateText,
    PAGE_W - xPct(7.8) - textWidth('F2', dateSize, dateText), yTopPct(9.7) - dateSize * 0.85);
  const ornW = xPct(17.3);
  image('Im2', xPct(41.3), yTopPct(26.2) - (ornW * 50) / 406, ornW, (ornW * 50) / 406);
  centered('F3', 4.1 * CQW, '0.741 0.604 0.29 rg', 'CERTIFICATE OF COMPLETION', 32.5, 0.35 * CQW);

  centered('F1', 1.9 * CQW, '0.467 0.467 0.467 rg', 'This certificate is awarded to', 43.8);
  centered('F1', nameSize, '0.07 0.07 0.07 rg', name, 48.2);
  ops.push(`0.6 0.6 0.6 RG ${n(0.14 * CQW)} w ${n(xPct(33))} ${n(yTopPct(54.6))} m ${n(xPct(67))} ${n(yTopPct(54.6))} l S`);
  centered('F1', 1.62 * CQW, '0.4 0.4 0.4 rg', recognition, 55.4);

  const courseLines = wrapText('F2', courseSize, courseLine, xPct(83)).slice(0, 4);
  courseLines.forEach((line, i) => {
    const w = textWidth('F2', courseSize, line);
    text('F2', courseSize, '0.4 0.4 0.4 rg', line, (PAGE_W - w) / 2,
      yTopPct(59) - courseSize * 0.85 - i * courseSize * 1.45);
  });

  // QR code (vector modules) + label, bottom-left.
  const qr = QRCode.create(verifyUrl, { errorCorrectionLevel: 'M' });
  const modules = qr.modules;
  const qrSize = xPct(9.5);
  const qrX = xPct(10.5);
  const qrY = yBottomPct(9) + 1.6 * CQW; // leave room for the label under it
  const cell = qrSize / modules.size;
  ops.push('0.07 0.07 0.07 rg');
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.data[row * modules.size + col]) {
        ops.push(
          `${n(qrX + col * cell)} ${n(qrY + qrSize - (row + 1) * cell)} ${n(cell + 0.2)} ${n(cell + 0.2)} re f`,
        );
      }
    }
  }
  const qrLabel = 'SCAN TO VERIFY';
  const qrLabelSize = 0.85 * CQW;
  text('F2', qrLabelSize, '0.4 0.4 0.4 rg', qrLabel,
    qrX + (qrSize - textWidth('F2', qrLabelSize, qrLabel, 0.08 * CQW)) / 2,
    yBottomPct(9) + 0.4 * CQW, 0.08 * CQW);

  // RC + unique ID, seal, signature, Director.
  const rcSize = 1.72 * CQW;
  const idSize = 0.92 * CQW;
  const rcBaseline = yBottomPct(13.1) + idSize * 1.55 + rcSize * 0.3;
  text('F2', rcSize, '0.07 0.07 0.07 rg', 'RC: 8590354', xPct(25.9), rcBaseline);
  text('F2', idSize, '0.4 0.4 0.4 rg', `ID: ${data.certificateId}`, xPct(25.9),
    rcBaseline - rcSize * 0.55 - idSize, 0.04 * CQW);
  const sealW = xPct(16);
  image('Im3', xPct(42), yBottomPct(9.5), sealW, (sealW * 330) / 375);
  const signW = xPct(14.5);
  image('Im4', PAGE_W - xPct(20) - signW, yBottomPct(16.5), signW, (signW * 161) / 339);
  ops.push(
    `0.4 0.4 0.4 RG ${n(0.14 * CQW)} w ${n(PAGE_W - xPct(19.5) - xPct(15.5))} ${n(yBottomPct(15.6))} m ${n(PAGE_W - xPct(19.5))} ${n(yBottomPct(15.6))} l S`,
  );
  text('F1', 1.55 * CQW, '0.4 0.4 0.4 rg', 'Director', PAGE_W - xPct(23.2) - textWidth('F1', 1.55 * CQW, 'Director'),
    yBottomPct(11.8) + 1.55 * CQW * 0.3);

  // Assemble objects: 1 catalog, 2 pages, 3 page, 4 content,
  // 5-7 fonts, then image (+SMask) objects.
  const objects: Buffer[] = [];
  const addObject = (body: Buffer | string) => {
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'));
    return objects.length; // 1-based object number
  };
  const streamObject = (dict: string, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  addObject(''); // 1 catalog (filled after page object known)
  addObject(''); // 2 pages
  addObject(''); // 3 page
  const content = deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
  addObject(streamObject('/Filter /FlateDecode', content)); // 4
  addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); // 5
  addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'); // 6
  addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Times-BoldItalic /Encoding /WinAnsiEncoding >>'); // 7

  const imageRefs: Record<string, number> = {};
  for (const [key, img] of Object.entries(images)) {
    let smaskRef = '';
    if (img.alpha) {
      const smaskObj = addObject(
        streamObject(
          `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ` +
            '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',
          deflateSync(img.alpha),
        ),
      );
      smaskRef = ` /SMask ${smaskObj} 0 R`;
    }
    imageRefs[key] = addObject(
      streamObject(
        `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode${smaskRef}`,
        deflateSync(img.rgb),
      ),
    );
  }

  objects[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  objects[1] = Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'latin1');
  objects[2] = Buffer.from(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(PAGE_W)} ${n(PAGE_H)}] ` +
      '/Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> ' +
      `/XObject << ${Object.entries(imageRefs).map(([k, ref]) => `/${k} ${ref} 0 R`).join(' ')} >> >> ` +
      '/Contents 4 0 R >>',
    'latin1',
  );

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets: number[] = [];
  let position = chunks[0].length;
  objects.forEach((body, i) => {
    offsets.push(position);
    const chunk = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, 'latin1'),
      body,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    chunks.push(chunk);
    position += chunk.length;
  });
  const xref = [
    `xref\n0 ${objects.length + 1}\n`,
    '0000000000 65535 f \n',
    ...offsets.map((o) => `${o.toString().padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF\n`,
  ].join('');
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}
