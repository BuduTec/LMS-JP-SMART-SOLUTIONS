/**
 * Pure validation/parsing helpers for Item 5 (contact inbox, bulk actions,
 * broadcast, grading). No server imports, so these are unit-testable and
 * cannot leak service-role access into client bundles.
 */

export const CONTACT_STATUSES = ['new', 'read', 'replied', 'archived'] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export const GRADE_STATUSES = ['reviewed', 'approved', 'revision_requested'] as const;
export type GradeStatus = (typeof GRADE_STATUSES)[number];

export const BROADCAST_SEGMENTS = ['opted_in_all', 'course_enrolled'] as const;
export type BroadcastSegment = (typeof BROADCAST_SEGMENTS)[number];

export const BULK_ENROL_CAP = 100;
export const BULK_NOTIFY_CAP = 200;
export const CSV_IMPORT_CAP = 100;
export const CSV_IMPORT_MAX_BYTES = 64 * 1024;
export const BROADCAST_SCAN_CAP = 5000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

/** Parse a repeated form field / JSON list into deduped valid UUIDs. */
export function parseIdList(raw: unknown[], cap: number): { ids: string[]; error?: string } {
  // Reject (never silently drop) malformed entries, and bound the raw
  // payload so a direct action call cannot make us dedupe an unbounded list.
  if (raw.length > 1000) return { ids: [], error: 'Too many entries submitted.' };
  if (raw.some((v) => !isUuid(v))) return { ids: [], error: 'One or more selected students are invalid. Reload and try again.' };
  const ids = [...new Set(raw.map((v) => (v as string).trim().toLowerCase()))];
  if (ids.length === 0) return { ids, error: 'Select at least one student.' };
  if (ids.length > cap) {
    return { ids: ids.slice(0, cap), error: `Too many selected: maximum ${cap} per action.` };
  }
  return { ids };
}

export function validateGrade(input: {
  marksRaw: unknown;
  maxMarks: number | null;
  status: string;
  feedback: string;
}): { ok: true; marks: number; status: GradeStatus } | { ok: false; error: string } {
  if (!(GRADE_STATUSES as readonly string[]).includes(input.status)) {
    return { ok: false, error: 'Choose a valid grading outcome.' };
  }
  const status = input.status as GradeStatus;
  // Strict parse: Number('')/Number(null) are 0, so a missing marks field
  // must never silently grade a submission as zero. At most 2dp, matching
  // marks_awarded NUMERIC(5,2) (whose ceiling is 999.99).
  const rawMarks = typeof input.marksRaw === 'string' ? input.marksRaw.trim() : input.marksRaw;
  if (
    (typeof rawMarks !== 'string' && typeof rawMarks !== 'number') ||
    (typeof rawMarks === 'string' && !/^\d+(\.\d{1,2})?$/.test(rawMarks))
  ) {
    return { ok: false, error: 'Marks must be a number of 0 or more (maximum 2 decimal places).' };
  }
  const marks = Number(rawMarks);
  if (!Number.isFinite(marks) || marks < 0 || Math.abs(marks * 100 - Math.round(marks * 100)) > 1e-9) {
    return { ok: false, error: 'Marks must be a number of 0 or more (maximum 2 decimal places).' };
  }
  const rounded = Math.round(marks * 100) / 100;
  const cap = Math.min(input.maxMarks != null && input.maxMarks > 0 ? input.maxMarks : 100, 999.99);
  if (rounded > cap) {
    return {
      ok: false,
      error:
        input.maxMarks != null && input.maxMarks > 0
          ? `Marks cannot exceed the assignment maximum of ${cap}.`
          : 'Marks cannot exceed 100 (this assignment has no maximum set).',
    };
  }
  if (status === 'revision_requested' && input.feedback.trim().length < 10) {
    return { ok: false, error: 'Explain what to revise (feedback, at least 10 characters).' };
  }
  if (input.feedback.length > 5000) {
    return { ok: false, error: 'Feedback is too long (maximum 5,000 characters).' };
  }
  return { ok: true, marks: rounded, status };
}

export interface CsvImportRow {
  line: number;
  email: string;
  fullName: string;
  phone: string | null;
}

/** Minimal RFC 4180 parser: quoted fields, embedded commas/newlines, CRLF.
 * Strict: a quote is only special at the start of a field, only a comma or
 * newline may follow a closing quote, and an unterminated quote is an error
 * (never silently swallow the rest of the file into one field). */
export function parseCsvStrict(text: string): { rows: string[][]; error?: string } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let fieldStarted = false;
  let inQuotes = false;
  let afterQuote = false;
  const src = text.replace(/^\uFEFF/, '');
  const endField = () => { row.push(field); field = ''; fieldStarted = false; afterQuote = false; };
  const endRow = () => { endField(); if (row.some((c) => c.trim() !== '')) rows.push(row); row = []; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else { inQuotes = false; afterQuote = true; }
      } else field += ch;
    } else if (afterQuote) {
      if (ch === ',') endField();
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; endRow(); }
      else if (ch === ' ' || ch === '\t') { /* tolerate padding after closing quote */ }
      else return { rows: [], error: 'CSV is malformed: unexpected character after a closing quote.' };
    } else if (ch === '"' && !fieldStarted && field.trim() === '') {
      field = ''; fieldStarted = true; inQuotes = true;
    } else if (ch === ',') endField();
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; endRow(); }
    else { field += ch; fieldStarted = true; }
  }
  if (inQuotes) return { rows: [], error: 'CSV is malformed: unterminated quoted field.' };
  if (field !== '' || row.length > 0) endRow();
  return { rows };
}

export function parseCsv(text: string): string[][] {
  return parseCsvStrict(text).rows;
}

const EMAIL_RE = /^[^\s@<>,\"'\\]+@[^\s@<>,\"'\\]+\.[^\s@<>,\"'\\]{2,}$/;

/**
 * Parse a user-import CSV. Required header: email. Optional: full_name
 * (or name), phone. Returns valid rows plus per-line errors; duplicates
 * inside the file are errors, never silently merged.
 */
export function parseUserImportCsv(text: string): {
  rows: CsvImportRow[];
  errors: string[];
} {
  const errors: string[] = [];
  const rows: CsvImportRow[] = [];
  if (new TextEncoder().encode(text).length > CSV_IMPORT_MAX_BYTES) {
    return { rows, errors: [`CSV is too large (maximum ${CSV_IMPORT_MAX_BYTES / 1024} KB).`] };
  }
  const strict = parseCsvStrict(text);
  if (strict.error) return { rows, errors: [strict.error] };
  const parsed = strict.rows;
  if (parsed.length < 2) {
    return { rows, errors: ['CSV needs a header row (email,full_name,phone) and at least one data row.'] };
  }
  const header = parsed[0].map((h) => h.trim().toLowerCase());
  if (new Set(header.filter(Boolean)).size !== header.filter(Boolean).length) {
    return { rows, errors: ['CSV header has duplicate columns.'] };
  }
  const emailIdx = header.indexOf('email');
  const nameIdx = header.indexOf('full_name') >= 0 ? header.indexOf('full_name') : header.indexOf('name');
  const phoneIdx = header.indexOf('phone');
  if (emailIdx < 0) {
    return { rows, errors: ['CSV header must include an "email" column.'] };
  }
  const seen = new Set<string>();
  const dataRows = parsed.slice(1);
  if (dataRows.length > CSV_IMPORT_CAP) {
    errors.push(`Too many rows: maximum ${CSV_IMPORT_CAP} per import (got ${dataRows.length}).`);
    return { rows, errors };
  }
  dataRows.forEach((cells, idx) => {
    const line = idx + 2;
    if (cells.length > header.length) {
      errors.push(`Line ${line}: more columns than the header.`);
      return;
    }
    const email = (cells[emailIdx] || '').trim().toLowerCase();
    const fullName = nameIdx >= 0 ? (cells[nameIdx] || '').trim() : '';
    const phoneRaw = phoneIdx >= 0 ? (cells[phoneIdx] || '').trim() : '';
    if (/[\u0000-\u001f\u007f]/.test(fullName) || /[\u0000-\u001f\u007f]/.test(phoneRaw)) {
      errors.push(`Line ${line}: name/phone contains control characters.`);
      return;
    }
    if (fullName.length > 120) { errors.push(`Line ${line}: full_name is too long (maximum 120 characters).`); return; }
    if (phoneRaw.length > 40) { errors.push(`Line ${line}: phone is too long (maximum 40 characters).`); return; }
    if (!EMAIL_RE.test(email) || email.length > 320 || email.includes('..') || email.startsWith('.') || email.split('@')[0]?.endsWith('.')) {
      errors.push(`Line ${line}: invalid email "${email.slice(0, 60)}".`);
      return;
    }
    if (seen.has(email)) {
      errors.push(`Line ${line}: duplicate email ${email} in file.`);
      return;
    }
    seen.add(email);
    if (fullName && fullName.length < 2) {
      errors.push(`Line ${line}: full_name is too short.`);
      return;
    }
    rows.push({ line, email, fullName, phone: phoneRaw || null });
  });
  return { rows, errors };
}

export function isMissingSchemaError(error: { code?: string } | null | undefined): boolean {
  return !!error && ['42703', '42P01', 'PGRST204', 'PGRST205'].includes(error.code || '');
}

export const MIGRATION_HINT =
  'Database migration 20261216000002 has not been applied yet. Apply it in Supabase, then retry.';
