/**
 * Visual document import for Lists & Outreach — PDF, Word (.docx), and photos
 * of printed lists, alongside the existing CSV flow (ARCHITECTURE.md §2.1).
 *
 * Paths:
 *  - csv            → the EXISTING csvImport pipeline (fully on-device).
 *  - docx           → unzip (fflate) → word/document.xml → text/table extraction
 *                     (fully on-device); a tabular result is converted to CSV and
 *                     fed to the EXISTING column-mapper flow.
 *  - pdf / image    → not supported in v1: reading a scan needed a cloud vision
 *                     model, and v1 sends nothing to a cloud model.
 *
 * Every path ends in `ParsedContact[]` so preview + dedupe reuse the existing
 * csvImport pipeline — nothing is forked. Pure functions are unit-tested in
 * __tests__/docImport.test.ts.
 */

import { strFromU8, strToU8, unzipSync } from 'fflate';

import {
  dedupeContacts,
  planCsvImport,
  type ColumnMapping,
  type CsvImportPlan,
} from '@/services/csvImport';
import type { ParsedContact } from '@/types/outreach';

/** The picked-file envelope the docx/mime helpers pass around. */
export type InlineFileMime =
  | 'application/pdf'
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/heic'
  | 'text/plain';

export interface InlineFile {
  mimeType: InlineFileMime;
  /** Raw base64 (no `data:` prefix). */
  data: string;
}

// ---------------------------------------------------------------------------
// Type detection
// ---------------------------------------------------------------------------

export type DocType = 'csv' | 'docx' | 'pdf' | 'image' | 'unknown';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']);
const CSV_EXTS = new Set(['csv', 'tsv', 'txt']);

/** Classify a picked file by MIME type first, file extension as fallback. */
export function detectType(uri: string, mimeType?: string | null): DocType {
  const mime = (mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (mime === 'application/pdf') return 'pdf';
  if (mime === DOCX_MIME) return 'docx';
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'text/csv' || mime === 'text/comma-separated-values') return 'csv';
  if (mime === 'text/tab-separated-values' || mime === 'text/plain') return 'csv';

  const path = uri.split('?')[0].split('#')[0].toLowerCase();
  const dot = path.lastIndexOf('.');
  const ext = dot >= 0 ? path.slice(dot + 1) : '';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (CSV_EXTS.has(ext)) return 'csv';
  return 'unknown';
}

/** InlineFile mime for a picked pdf/image (falls back by extension). */
export function inlineMimeFor(uri: string, mimeType?: string | null): InlineFile['mimeType'] {
  const mime = (mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (
    mime === 'application/pdf' ||
    mime === 'image/jpeg' ||
    mime === 'image/png' ||
    mime === 'image/webp' ||
    mime === 'image/heic'
  ) {
    return mime;
  }
  const type = detectType(uri, mimeType);
  if (type === 'pdf') return 'application/pdf';
  const path = uri.split('?')[0].toLowerCase();
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.webp')) return 'image/webp';
  if (path.endsWith('.heic') || path.endsWith('.heif')) return 'image/heic';
  return 'image/jpeg';
}

// ---------------------------------------------------------------------------
// Base64 (dependency-free — Hermes has no Buffer, and atob is not guaranteed)
// ---------------------------------------------------------------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP: Record<string, number> = {};
for (let i = 0; i < B64.length; i += 1) B64_LOOKUP[B64[i]] = i;

/** Decode base64 → bytes. Ignores whitespace; throws on other invalid chars. */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\s=]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let o = 0;
  for (const ch of clean) {
    const v = B64_LOOKUP[ch];
    if (v === undefined) throw new Error('Invalid base64 input');
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o] = (buffer >> bits) & 0xff;
      o += 1;
    }
  }
  return out.subarray(0, o);
}

/** Encode bytes → base64 (standard alphabet, padded). */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[c & 63] : '=';
  }
  return out;
}

/** UTF-8 text → InlineFile so extracted document text rides the media path. */
export function textToInlineFile(text: string): InlineFile {
  return { mimeType: 'text/plain', data: bytesToBase64(strToU8(text)) };
}

// ---------------------------------------------------------------------------
// DOCX → text / table (pure, fully on-device)
// ---------------------------------------------------------------------------

/** Decode the XML entities WordprocessingML actually emits. */
export function decodeXmlEntities(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|apos|#x[0-9a-fA-F]+|#\d+);/g, (_m, ent: string) => {
    switch (ent) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        return String.fromCodePoint(
          ent.startsWith('#x') ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10),
        );
    }
  });
}

/** Text runs of a WordprocessingML fragment, paragraphs joined by `sep`. */
function runText(xml: string, sep: string): string {
  const parts: string[] = [];
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/?>|<w:br\b[^>]*\/?>|<\/w:p>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    if (m[1] !== undefined) parts.push(decodeXmlEntities(m[1]));
    else if (m[0].startsWith('<w:tab')) parts.push('\t');
    else if (m[0].startsWith('<w:br')) parts.push('\n');
    else parts.push(sep); // </w:p>
  }
  return parts.join('');
}

/**
 * Strip WordprocessingML down to plain text: `<w:t>` runs kept, `<w:tab/>` → tab,
 * `<w:br/>` → newline, paragraph ends → newline, table cells → tab-separated,
 * entities decoded. Blank lines collapsed.
 */
export function docxXmlToText(xml: string): string {
  // Replace each table with a tab-separated block first so cell boundaries survive.
  const withTables = xml.replace(/<w:tbl\b[\s\S]*?<\/w:tbl>/g, (tbl) => {
    const rows = extractTableRows(tbl);
    const tsv = rows.map((cells) => cells.join('\t')).join('\n');
    return `<w:p><w:r><w:t>${escapeXmlText(tsv)}</w:t></w:r></w:p>`;
  });
  return runText(withTables, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeXmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Rows/cells of the FIRST `<w:tbl>` in the fragment ([] when no table). */
export function extractTableRows(xml: string): string[][] {
  const tbl = xml.match(/<w:tbl\b[\s\S]*?<\/w:tbl>/);
  if (!tbl) return [];
  const rows: string[][] = [];
  const trRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
  let tr: RegExpExecArray | null;
  while ((tr = trRe.exec(tbl[0])) !== null) {
    const cells: string[] = [];
    const tcRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
    let tc: RegExpExecArray | null;
    while ((tc = tcRe.exec(tr[0])) !== null) {
      // Multi-paragraph cells: join with a space, trim the trailing separator.
      cells.push(runText(tc[0], ' ').trim());
    }
    if (cells.some((c) => c !== '')) rows.push(cells);
  }
  return rows;
}

export interface DocxExtract {
  /** Rows of the first table, when the document has one. */
  table: string[][];
  /** Full plain-text rendering (tables as tab-separated lines). */
  text: string;
}

/** Unzip a .docx (bytes) and extract its text + first table. Pure — throws on non-docx. */
export function extractDocx(zipBytes: Uint8Array): DocxExtract {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zipBytes);
  } catch {
    throw new Error('Could not open this file as a Word document.');
  }
  const doc = files['word/document.xml'];
  if (!doc) throw new Error('Not a Word document (missing word/document.xml).');
  const xml = strFromU8(doc);
  return { table: extractTableRows(xml), text: docxXmlToText(xml) };
}

// ---------------------------------------------------------------------------
// Tabular detection + CSV bridging (reuse the EXISTING column-mapper flow)
// ---------------------------------------------------------------------------

/** RFC 4180 escaping for one cell. */
function csvEscape(cell: string): string {
  return /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** Rows → CSV text consumable by the existing `planCsvImport`. */
export function rowsToCsvText(rows: string[][]): string {
  return rows.map((cells) => cells.map(csvEscape).join(',')).join('\n');
}

/**
 * Does extracted text look like a delimiter-separated table? Returns the
 * delimiter (tab wins over comma) or null. Requires ≥2 lines that all carry
 * the same number of delimiters (≥1), checked over the first 20 lines.
 */
export function detectDelimiter(text: string): '\t' | ',' | null {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 20);
  if (lines.length < 2) return null;
  for (const delim of ['\t', ','] as const) {
    const counts = lines.map((l) => l.split(delim).length - 1);
    if (counts[0] >= 1 && counts.every((c) => c === counts[0])) return delim;
  }
  return null;
}

/**
 * Try to turn a docx extraction into a CSV plan via the EXISTING csvImport
 * pipeline (on-device). Returns the plan + the CSV text it was built from
 * (kept so the column-mapper can re-plan on mapping changes), or null when the
 * document isn't tabular — the caller then falls back to the LLM structurer.
 */
export function docxToCsvPlan(
  extract: DocxExtract,
  existingKeys: Set<string>,
  overrideMapping?: ColumnMapping[],
): { plan: CsvImportPlan; csvText: string } | null {
  let csvText: string | null = null;
  if (extract.table.length >= 2 && extract.table[0].length >= 2) {
    csvText = rowsToCsvText(extract.table);
  } else {
    const delim = detectDelimiter(extract.text);
    if (delim === ',') csvText = extract.text;
    else if (delim === '\t') {
      csvText = rowsToCsvText(extract.text.split('\n').map((l) => l.split('\t')));
    }
  }
  if (!csvText) return null;
  const plan = planCsvImport(csvText, overrideMapping, existingKeys);
  if (!plan || plan.dataRows.length === 0) return null;
  return { plan, csvText };
}

// ---------------------------------------------------------------------------
// LLM structurer — strict contacts JSON (shared by vision + text paths)
// ---------------------------------------------------------------------------

/** Response schema Gemini is held to (JSON mode). */
export const CONTACTS_SCHEMA = {
  type: 'object',
  properties: {
    contacts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          phone: { type: 'string' },
          email: { type: 'string' },
          company: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['name'],
      },
    },
  },
  required: ['contacts'],
};

/** The loose contact shape normalizeExtractedContacts defends against. */
export interface ExtractedContact {
  name?: string;
  phone?: string;
  email?: string;
  company?: string;
  notes?: string;
}

const splitList = (value: string, re: RegExp): string[] =>
  value
    .split(re)
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Validate + normalize the model's `{contacts:[…]}` JSON into `ParsedContact`s
 * compatible with the existing import preview/dedupe pipeline. Anything off
 * spec is dropped, never trusted.
 */
export function normalizeExtractedContacts(raw: unknown): ParsedContact[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const list = (raw as { contacts?: unknown }).contacts;
  if (!Array.isArray(list)) return [];

  const out: ParsedContact[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const name = str(o.name);
    const phones = splitList(str(o.phone), /[;/]| and /i);
    const emails = splitList(str(o.email), /[;,/]| and /i);
    const company = str(o.company);
    const notes = str(o.notes);
    if (!name && phones.length === 0 && emails.length === 0) continue;
    out.push({
      name: name || emails[0] || phones[0] || 'Unknown',
      phones,
      emails,
      company: company || undefined,
      tags: [],
      custom: notes ? { Notes: notes } : {},
    });
  }
  return out;
}

/**
 * Wrap LLM-extracted contacts in a `CsvImportPlan` (deduped against the store)
 * so the existing preview + import steps work unchanged. There are no columns
 * to map — `mapping` is empty, the UI skips the mapper.
 */
export function planFromContacts(contacts: ParsedContact[], existingKeys: Set<string>): CsvImportPlan {
  const { unique, skipped } = dedupeContacts(contacts, existingKeys);
  return { headers: [], mapping: [], dataRows: [], contacts: unique, skippedDuplicates: skipped };
}

/**
 * "Read it visually": send a PDF/photo (or extracted text as text/plain) to
 * Gemini via inlineData and get contacts back. Consent + metering enforced by
 * cloudCompleteJSON (gateCloudCall) — ConsentRequiredError / MeterExceededError /
 * FileTooLargeError propagate; provider failures resolve to null.
 */
