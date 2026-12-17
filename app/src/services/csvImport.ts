/**
 * Dependency-free CSV importer for Lists & Outreach (ARCHITECTURE.md §2.1).
 * Handles: quoted fields, escaped quotes (""), CR/LF/CRLF line endings, a
 * leading UTF-8 BOM, header→field mapping with fuzzy auto-guessing, and
 * dedupe by normalized phone/email (within the batch and against existing).
 * Pure functions only — unit-tested in __tests__/csvImport.test.ts.
 */

import type { ParsedContact } from '@/types/outreach';

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Parse raw CSV text into rows of string cells (RFC 4180-ish).
 * - Strips a UTF-8 BOM.
 * - Quoted fields may contain commas, newlines, and escaped quotes ("").
 * - Accepts \n, \r\n, and \r line endings.
 * - Skips rows that are entirely empty.
 */
export function parseCsv(text: string): string[][] {
  let src = text;
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let i = 0;

  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    // Drop rows where every cell is blank (trailing newline, blank lines).
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
  };

  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      endCell();
      i += 1;
      continue;
    }
    if (ch === '\r') {
      endRow();
      i += src[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    if (ch === '\n') {
      endRow();
      i += 1;
      continue;
    }
    cell += ch;
    i += 1;
  }
  // Flush the final cell/row (also closes an unterminated quote gracefully).
  if (cell !== '' || row.length > 0) endRow();

  return rows;
}

// ---------------------------------------------------------------------------
// Header mapping
// ---------------------------------------------------------------------------

/** Where a CSV column's values land on the contact. */
export type FieldTarget =
  | 'name'
  | 'firstName'
  | 'lastName'
  | 'phone'
  | 'email'
  | 'company'
  | 'tags'
  | 'custom'
  | 'skip';

export const FIELD_TARGETS: FieldTarget[] = [
  'name',
  'firstName',
  'lastName',
  'phone',
  'email',
  'company',
  'tags',
  'custom',
  'skip',
];

export interface ColumnMapping {
  /** Original header text (kept as the key for `custom` columns). */
  header: string;
  target: FieldTarget;
}

const HEADER_GUESSES: [RegExp, FieldTarget][] = [
  [/^(full[ _-]?name|name|contact)$/, 'name'],
  [/^(first[ _-]?name|given[ _-]?name|first)$/, 'firstName'],
  [/^(last[ _-]?name|surname|family[ _-]?name|last)$/, 'lastName'],
  // Anchored so "Hotel"/"Intel"/"Cellar" don't match phone and "Voicemail"
  // doesn't match email (the old substring regexes hijacked those headers).
  [/^((mobile|cell|work|home|primary|secondary|business|main|direct)[ _-]?)?(phone|mobile|cell|tel|telephone)([ _-]?(number|no|#))?$/, 'phone'],
  // "Contact Number" / "Contact No" — `contact` alone is a name column above,
  // so the number suffix is required here to tell them apart.
  [/^contact[ _-]?(number|no|#)$/, 'phone'],
  [/^(e-?mail|email)([ _-]?address)?$/, 'email'],
  [/^(company|organi[sz]ation|org|business|employer)$/, 'company'],
  [/^(tags?|labels?|groups?)$/, 'tags'],
];

/**
 * Strip the decoration real exports wrap around otherwise-ordinary headers, so
 * the anchored guesses above still match:
 *  - Google Contacts numbers its repeats — "Phone 1 - Value", "E-mail 2 - Value".
 *    Only ` - Value` is stripped: the sibling ` - Type` column holds "Mobile"/
 *    "Home" labels rather than a number, and must NOT be read as a phone.
 *  - Parenthetical qualifiers — "Phone (mobile)", "Email (work)".
 *  - Slash alternatives — "Phone/Mobile" keeps the first option.
 */
function normalizeHeader(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s*\d+\s*[-–]\s*value$/, '')
    .replace(/\s*\([^)]*\)$/, '')
    .replace(/\s*\/.*$/, '')
    .trim();
}

/** Guess a sensible target for each header; unknown headers become `custom`. */
export function guessMapping(headers: string[]): ColumnMapping[] {
  return headers.map((header) => {
    const h = normalizeHeader(header);
    const hit = HEADER_GUESSES.find(([re]) => re.test(h));
    return { header: header.trim(), target: hit ? hit[1] : 'custom' };
  });
}

// ---------------------------------------------------------------------------
// Normalization + dedupe keys
// ---------------------------------------------------------------------------

/**
 * Normalize a phone for comparison: digits only; a leading `+`/`00` country
 * prefix and US `1` prefix are stripped so `+1 (415) 555-0100`,
 * `1-415-555-0100`, and `4155550100` all collide.
 */
export function normalizePhone(raw: string): string {
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  return digits;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** All identity keys a contact answers to (for dedupe). */
export function contactDedupeKeys(c: Pick<ParsedContact, 'phones' | 'emails'>): string[] {
  const keys: string[] = [];
  for (const p of c.phones) {
    const n = normalizePhone(p);
    if (n) keys.push(`p:${n}`);
  }
  for (const e of c.emails) {
    const n = normalizeEmail(e);
    if (n) keys.push(`e:${n}`);
  }
  return keys;
}

// ---------------------------------------------------------------------------
// Row → contact mapping
// ---------------------------------------------------------------------------

function splitMulti(value: string): string[] {
  return value
    .split(/[;,/]| and /i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Apply a column mapping to data rows (header row excluded) producing
 * contacts. Rows with no name, phone, or email are dropped.
 */
export function mapRows(rows: string[][], mapping: ColumnMapping[]): ParsedContact[] {
  // Stable keys for `custom` columns, deduped up front: duplicate headers (two
  // "Notes" columns) or a header equal to another column's `colN` fallback must
  // not silently overwrite each other's values.
  const customKeys = new Map<number, string>();
  const usedKeys = new Set<string>();
  mapping.forEach((col, idx) => {
    if (col.target !== 'custom') return;
    const base = col.header || `col${idx + 1}`;
    let key = base;
    for (let n = 2; usedKeys.has(key); n += 1) key = `${base} (${n})`;
    usedKeys.add(key);
    customKeys.set(idx, key);
  });

  const out: ParsedContact[] = [];
  for (const row of rows) {
    let name = '';
    let firstName = '';
    let lastName = '';
    let company: string | undefined;
    const phones: string[] = [];
    const emails: string[] = [];
    const tags: string[] = [];
    const custom: Record<string, string> = {};

    mapping.forEach((col, idx) => {
      const value = (row[idx] ?? '').trim();
      if (!value || col.target === 'skip') return;
      switch (col.target) {
        case 'name':
          name = name ? `${name} ${value}` : value;
          break;
        case 'firstName':
          firstName = value;
          break;
        case 'lastName':
          lastName = value;
          break;
        case 'phone':
          phones.push(...splitMulti(value));
          break;
        case 'email':
          emails.push(...splitMulti(value));
          break;
        case 'company':
          company = value;
          break;
        case 'tags':
          tags.push(...splitMulti(value));
          break;
        case 'custom':
          custom[customKeys.get(idx) ?? `col${idx + 1}`] = value;
          break;
      }
    });

    if (!name) name = [firstName, lastName].filter(Boolean).join(' ');
    else if (firstName || lastName) {
      // Both a full-name column and split columns: full name wins, keep parts in custom.
      if (firstName) custom['First name'] = firstName;
      if (lastName) custom['Last name'] = lastName;
    }
    if (!name && phones.length === 0 && emails.length === 0) continue;
    if (!name) name = emails[0] ?? phones[0] ?? 'Unknown';

    out.push({ name, phones, emails, company, tags, custom });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Dedupe
// ---------------------------------------------------------------------------

export interface DedupeResult {
  unique: ParsedContact[];
  /** Count skipped as duplicates (of existing contacts or earlier rows). */
  skipped: number;
}

/**
 * Drop contacts whose normalized phone or email matches `existingKeys`
 * (keys from contacts already stored — see contactDedupeKeys) or an
 * earlier contact in the same batch. Contacts with no phone/email are
 * always kept (nothing to match on).
 */
export function dedupeContacts(
  parsed: ParsedContact[],
  existingKeys: Set<string> = new Set(),
): DedupeResult {
  const seen = new Set(existingKeys);
  const unique: ParsedContact[] = [];
  let skipped = 0;

  for (const c of parsed) {
    const keys = contactDedupeKeys(c);
    if (keys.length > 0 && keys.some((k) => seen.has(k))) {
      skipped += 1;
      continue;
    }
    keys.forEach((k) => seen.add(k));
    unique.push(c);
  }
  return { unique, skipped };
}

// ---------------------------------------------------------------------------
// One-shot convenience for the import flow
// ---------------------------------------------------------------------------

export interface CsvImportPlan {
  headers: string[];
  mapping: ColumnMapping[];
  dataRows: string[][];
  contacts: ParsedContact[];
  skippedDuplicates: number;
}

/**
 * Full pipeline: parse → (guessed or supplied) mapping → contacts → dedupe.
 * The first row is treated as the header row.
 */
export function planCsvImport(
  text: string,
  overrideMapping?: ColumnMapping[],
  existingKeys: Set<string> = new Set(),
): CsvImportPlan | null {
  const rows = parseCsv(text);
  if (rows.length === 0) return null;
  const headers = rows[0].map((h) => h.trim());
  const mapping = overrideMapping ?? guessMapping(headers);
  const dataRows = rows.slice(1);
  const { unique, skipped } = dedupeContacts(mapRows(dataRows, mapping), existingKeys);
  return { headers, mapping, dataRows, contacts: unique, skippedDuplicates: skipped };
}
