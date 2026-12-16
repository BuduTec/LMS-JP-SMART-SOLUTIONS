/**
 * Server-side CSV serialization helpers with spreadsheet formula-injection
 * neutralization (OWASP CSV Injection mitigation).
 */

export const CSV_BOM = '\uFEFF';

const FORMULA_PREFIX_RE = /^[=+\-@|%\t\r\n\v\f]/;

/**
 * Escape a single CSV cell per RFC 4180 and neutralize values that could be
 * interpreted as formulas by Excel / Google Sheets / LibreOffice Calc,
 * including leading ASCII/Unicode whitespace and newline prefixes.
 */
export function escapeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) return '""';
  // A finite number can never be a spreadsheet formula; prefixing it (e.g.
  // a negative amount becoming "'-5") would corrupt numeric parsing on
  // re-import. String values keep full formula neutralization below.
  if (typeof raw === 'number' && Number.isFinite(raw)) return `"${String(raw)}"`;
  let text = String(raw);
  const trimmedLeading = text.replace(/^[\s\u00A0\uFEFF\u200B-\u200D\u2060\u0000-\u001F]+/, '');
  if (FORMULA_PREFIX_RE.test(text) || FORMULA_PREFIX_RE.test(trimmedLeading)) {
    text = `'${text}`;
  }
  const escaped = text.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function serializeCsvRow(cells: ReadonlyArray<unknown>): string {
  return `${cells.map(escapeCsvCell).join(',')}\r\n`;
}

/**
 * Serialize headers and data rows into a UTF-8 CSV string with CRLF endings.
 */
export function buildCsvDocument(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>
): string {
  const lines: string[] = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `${CSV_BOM}${lines.join('\r\n')}\r\n`;
}
