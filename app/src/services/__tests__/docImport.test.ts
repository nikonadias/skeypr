/**
 * docImport pure logic: type detection, base64 codec, docx (fflate zip fixture
 * round-trip) → text/table extraction, tabular bridging into the EXISTING
 * csvImport pipeline, and contacts-JSON validation/normalization.
 */
import { strFromU8, strToU8, zipSync } from 'fflate';

import type { ParsedContact } from '../../types/outreach';
import { contactDedupeKeys } from '../csvImport';
import {
  base64ToBytes,
  bytesToBase64,
  decodeXmlEntities,
  detectDelimiter,
  detectType,
  docxToCsvPlan,
  extractDocx,
  extractTableRows,
  inlineMimeFor,
  normalizeExtractedContacts,
  planFromContacts,
  rowsToCsvText,
  textToInlineFile,
} from '../docImport';

// docImport is fully on-device now; the storage mocks stay only for the
// native-backed modules exactly like the cloud provider tests do.
jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

// ---------------------------------------------------------------------------
// detectType
// ---------------------------------------------------------------------------

describe('detectType', () => {
  it('classifies by MIME type first', () => {
    expect(detectType('file:///x/list.bin', 'application/pdf')).toBe('pdf');
    expect(
      detectType(
        'file:///x/list',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    ).toBe('docx');
    expect(detectType('file:///x/pic', 'image/jpeg')).toBe('image');
    expect(detectType('file:///x/pic', 'image/heic')).toBe('image');
    expect(detectType('file:///x/data', 'text/csv')).toBe('csv');
    expect(detectType('file:///x/data', 'text/plain')).toBe('csv');
    expect(detectType('file:///x/data', 'text/csv; charset=utf-8')).toBe('csv');
  });

  it('falls back to the file extension when MIME is missing or opaque', () => {
    expect(detectType('file:///x/leads.PDF', null)).toBe('pdf');
    expect(detectType('file:///x/leads.docx', undefined)).toBe('docx');
    expect(detectType('file:///x/leads.csv', 'application/octet-stream')).toBe('csv');
    expect(detectType('file:///x/scan.JPEG?cache=1', '')).toBe('image');
    expect(detectType('file:///x/photo.heic', '')).toBe('image');
  });

  it('returns unknown for unsupported files', () => {
    expect(detectType('file:///x/song.mp3', 'audio/mpeg')).toBe('unknown');
    expect(detectType('file:///x/archive.zip', '')).toBe('unknown');
    expect(detectType('file:///x/noext', null)).toBe('unknown');
  });
});

describe('inlineMimeFor', () => {
  it('passes through supported mimes and maps extensions', () => {
    expect(inlineMimeFor('f:///a.pdf', 'application/pdf')).toBe('application/pdf');
    expect(inlineMimeFor('f:///a.png', null)).toBe('image/png');
    expect(inlineMimeFor('f:///a.heic', '')).toBe('image/heic');
    expect(inlineMimeFor('f:///a.jpg', 'image/jpeg')).toBe('image/jpeg');
    // Unknown image subtype degrades to jpeg (Gemini's most permissive decoder).
    expect(inlineMimeFor('f:///a.img', 'image/x-something')).toBe('image/jpeg');
  });
});

// ---------------------------------------------------------------------------
// base64 codec
// ---------------------------------------------------------------------------

describe('base64 codec', () => {
  it('encodes known RFC 4648 vectors', () => {
    expect(bytesToBase64(new Uint8Array([]))).toBe('');
    expect(bytesToBase64(new Uint8Array([0]))).toBe('AA==');
    expect(bytesToBase64(new Uint8Array([1, 2]))).toBe('AQI=');
    expect(bytesToBase64(new Uint8Array([65, 66, 67]))).toBe('QUJD'); // "ABC"
    expect(bytesToBase64(new Uint8Array([255, 254, 253]))).toBe('//79');
  });

  it('round-trips arbitrary bytes through encode → decode', () => {
    const bytes = new Uint8Array(Array.from({ length: 100 }, (_, i) => (i * 37) % 256));
    for (let len = 0; len <= bytes.length; len += 7) {
      const slice = bytes.subarray(0, len);
      expect(Array.from(base64ToBytes(bytesToBase64(slice)))).toEqual(Array.from(slice));
    }
  });

  it('decodes base64 with whitespace and rejects invalid characters', () => {
    expect(Array.from(base64ToBytes('QUJD\nRA=='))).toEqual([65, 66, 67, 68]);
    expect(() => base64ToBytes('Q!JD')).toThrow('Invalid base64');
  });

  it('textToInlineFile encodes UTF-8 as text/plain', () => {
    const text = 'Ada, +1 415 555 0100, ada@example.com — café ☕';
    const file = textToInlineFile(text);
    expect(file.mimeType).toBe('text/plain');
    expect(strFromU8(base64ToBytes(file.data))).toBe(text);
  });
});

// ---------------------------------------------------------------------------
// DOCX fixture (built in-test with fflate zip) → extraction round trip
// ---------------------------------------------------------------------------

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function para(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function docxZip(bodyXml: string): Uint8Array {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document ${W}><w:body>${bodyXml}</w:body></w:document>`;
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8(xml),
  });
}

const TABLE_XML =
  '<w:tbl><w:tblPr/>' +
  '<w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc>' +
  '<w:tc><w:p><w:r><w:t>Phone</w:t></w:r></w:p></w:tc>' +
  '<w:tc><w:p><w:r><w:t>Email</w:t></w:r></w:p></w:tc></w:tr>' +
  '<w:tr><w:tc><w:p><w:r><w:t>Ada Lovelace</w:t></w:r></w:p></w:tc>' +
  '<w:tc><w:p><w:r><w:t>+1 415 555 0100</w:t></w:r></w:p></w:tc>' +
  '<w:tc><w:p><w:r><w:t>ada@example.com</w:t></w:r></w:p></w:tc></w:tr>' +
  '<w:tr><w:tc><w:p><w:r><w:t>Grace</w:t></w:r></w:p><w:p><w:r><w:t>Hopper</w:t></w:r></w:p></w:tc>' +
  '<w:tc><w:p><w:r><w:t>555-0199</w:t></w:r></w:p></w:tc>' +
  '<w:tc><w:p><w:r><w:t>grace@example.com</w:t></w:r></w:p></w:tc></w:tr>' +
  '</w:tbl>';

describe('docx extraction (fflate zip fixture round-trip)', () => {
  it('strips WordprocessingML to text: runs, tabs, breaks, entities', () => {
    const body =
      para('Call sheet &amp; leads &lt;2026&gt;') +
      '<w:p><w:r><w:t>a</w:t></w:r><w:r><w:tab/><w:t>b</w:t></w:r>' +
      '<w:r><w:br/><w:t>c &#233;</w:t></w:r></w:p>' +
      para('');
    const { text, table } = extractDocx(docxZip(body));
    expect(text).toBe('Call sheet & leads <2026>\na\tb\nc é');
    expect(table).toEqual([]);
  });

  it('extracts table rows with multi-paragraph cells joined', () => {
    const { table } = extractDocx(docxZip(para('Leads') + TABLE_XML));
    expect(table).toEqual([
      ['Name', 'Phone', 'Email'],
      ['Ada Lovelace', '+1 415 555 0100', 'ada@example.com'],
      ['Grace Hopper', '555-0199', 'grace@example.com'],
    ]);
  });

  it('renders tables as tab-separated lines inside the plain text', () => {
    const { text } = extractDocx(docxZip(TABLE_XML));
    expect(text.split('\n')).toEqual([
      'Name\tPhone\tEmail',
      'Ada Lovelace\t+1 415 555 0100\tada@example.com',
      'Grace Hopper\t555-0199\tgrace@example.com',
    ]);
  });

  it('throws friendly errors on non-zip and zip-without-document.xml', () => {
    expect(() => extractDocx(new Uint8Array([1, 2, 3, 4]))).toThrow('Word document');
    expect(() => extractDocx(zipSync({ 'hello.txt': strToU8('hi') }))).toThrow(
      'word/document.xml',
    );
  });

  it('decodeXmlEntities handles named, decimal, and hex forms', () => {
    expect(decodeXmlEntities('&amp;&lt;&gt;&quot;&apos;&#65;&#x42;')).toBe('&<>"\'AB');
  });

  it('extractTableRows returns [] when there is no table', () => {
    expect(extractTableRows(para('no tables here'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Tabular bridging → EXISTING csvImport pipeline
// ---------------------------------------------------------------------------

describe('rowsToCsvText / detectDelimiter', () => {
  it('escapes commas, quotes, and newlines per RFC 4180', () => {
    expect(rowsToCsvText([['a,b', 'say "hi"', 'line1\nline2', 'plain']])).toBe(
      '"a,b","say ""hi""","line1\nline2",plain',
    );
  });

  it('detects consistent tab and comma delimiters, rejects prose', () => {
    expect(detectDelimiter('a\tb\nc\td')).toBe('\t');
    expect(detectDelimiter('a,b\nc,d\ne,f')).toBe(',');
    expect(detectDelimiter('one line only')).toBeNull();
    expect(detectDelimiter('Dear team,\nplease call Bob, Alice and Joe, thanks')).toBeNull();
  });
});

describe('docxToCsvPlan — reuses the existing column mapper', () => {
  it('turns a docx table into a CSV plan with auto-guessed columns', () => {
    const extract = extractDocx(docxZip(TABLE_XML));
    const result = docxToCsvPlan(extract, new Set());
    expect(result).not.toBeNull();
    const { plan, csvText } = result!;
    expect(csvText.startsWith('Name,Phone,Email')).toBe(true);
    expect(plan.mapping.map((m) => m.target)).toEqual(['name', 'phone', 'email']);
    expect(plan.contacts).toHaveLength(2);
    expect(plan.contacts[0]).toMatchObject({
      name: 'Ada Lovelace',
      phones: ['+1 415 555 0100'],
      emails: ['ada@example.com'],
    });
  });

  it('dedupes against existing contacts through the shared pipeline', () => {
    const existing: Pick<ParsedContact, 'phones' | 'emails'> = {
      phones: [],
      emails: ['ada@example.com'],
    };
    const keys = new Set(contactDedupeKeys(existing));
    const result = docxToCsvPlan(extractDocx(docxZip(TABLE_XML)), keys);
    expect(result!.plan.contacts).toHaveLength(1);
    expect(result!.plan.skippedDuplicates).toBe(1);
  });

  it('returns null for free-form documents (caller falls back to the LLM structurer)', () => {
    const extract = extractDocx(
      docxZip(para('Meeting notes') + para('Remember to follow up with the venue.')),
    );
    expect(docxToCsvPlan(extract, new Set())).toBeNull();
  });

  it('accepts tab-separated plain text without a w:tbl', () => {
    const extract = {
      table: [],
      text: 'name\tphone\nAda\t555-0100\nGrace\t555-0199',
    };
    const result = docxToCsvPlan(extract, new Set());
    expect(result!.plan.contacts).toHaveLength(2);
    expect(result!.plan.mapping.map((m) => m.target)).toEqual(['name', 'phone']);
  });
});

// ---------------------------------------------------------------------------
// LLM contacts JSON → import rows
// ---------------------------------------------------------------------------

describe('normalizeExtractedContacts', () => {
  it('maps the schema fields onto ParsedContact (notes → custom.Notes)', () => {
    const out = normalizeExtractedContacts({
      contacts: [
        {
          name: ' Ada Lovelace ',
          phone: '+1 415 555 0100',
          email: 'ada@example.com',
          company: 'Analytical Engines',
          notes: 'met at expo',
        },
      ],
    });
    expect(out).toEqual([
      {
        name: 'Ada Lovelace',
        phones: ['+1 415 555 0100'],
        emails: ['ada@example.com'],
        company: 'Analytical Engines',
        tags: [],
        custom: { Notes: 'met at expo' },
      },
    ]);
  });

  it('splits multi-value phone/email strings', () => {
    const [c] = normalizeExtractedContacts({
      contacts: [{ name: 'X', phone: '555-0100; 555-0101', email: 'a@x.com, b@x.com' }],
    });
    expect(c.phones).toEqual(['555-0100', '555-0101']);
    expect(c.emails).toEqual(['a@x.com', 'b@x.com']);
  });

  it('drops empty entries and falls back name → email/phone', () => {
    const out = normalizeExtractedContacts({
      contacts: [
        { name: '', phone: '', email: '', company: 'ghost' },
        { name: '', email: 'only@example.com' },
        { name: '', phone: '555-0100' },
      ],
    });
    expect(out).toHaveLength(2);
    expect(out[0].name).toBe('only@example.com');
    expect(out[1].name).toBe('555-0100');
  });

  it('never trusts off-spec model output', () => {
    expect(normalizeExtractedContacts(null)).toEqual([]);
    expect(normalizeExtractedContacts('nope')).toEqual([]);
    expect(normalizeExtractedContacts({})).toEqual([]);
    expect(normalizeExtractedContacts({ contacts: 'not-an-array' })).toEqual([]);
    expect(normalizeExtractedContacts({ contacts: [null, 42, 'x'] })).toEqual([]);
    // Non-string fields are ignored, not crashed on.
    expect(
      normalizeExtractedContacts({ contacts: [{ name: 7, phone: { a: 1 }, email: 'e@x.com' }] }),
    ).toEqual([
      { name: 'e@x.com', phones: [], emails: ['e@x.com'], company: undefined, tags: [], custom: {} },
    ]);
  });
});

describe('planFromContacts', () => {
  const ada: ParsedContact = {
    name: 'Ada',
    phones: ['415-555-0100'],
    emails: [],
    tags: [],
    custom: {},
  };

  it('wraps contacts in a CsvImportPlan shape the preview/import steps consume', () => {
    const plan = planFromContacts([ada], new Set());
    expect(plan).toEqual({
      headers: [],
      mapping: [],
      dataRows: [],
      contacts: [ada],
      skippedDuplicates: 0,
    });
  });

  it('dedupes against the existing store and within the batch', () => {
    const dupe: ParsedContact = { ...ada, name: 'Ada L', phones: ['+1 (415) 555-0100'] };
    const plan = planFromContacts([ada, dupe], new Set());
    expect(plan.contacts).toHaveLength(1);
    expect(plan.skippedDuplicates).toBe(1);

    const existingKeys = new Set(contactDedupeKeys(ada));
    const plan2 = planFromContacts([ada], existingKeys);
    expect(plan2.contacts).toHaveLength(0);
    expect(plan2.skippedDuplicates).toBe(1);
  });
});
