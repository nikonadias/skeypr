import {
  contactDedupeKeys,
  dedupeContacts,
  guessMapping,
  mapRows,
  normalizeEmail,
  normalizePhone,
  parseCsv,
  planCsvImport,
} from '../csvImport';

describe('parseCsv', () => {
  it('parses a simple CSV', () => {
    expect(parseCsv('a,b,c\n1,2,3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('handles quoted fields with commas and newlines', () => {
    const rows = parseCsv('name,note\n"Lovelace, Ada","line one\nline two"');
    expect(rows).toEqual([
      ['name', 'note'],
      ['Lovelace, Ada', 'line one\nline two'],
    ]);
  });

  it('handles escaped quotes inside quoted fields', () => {
    expect(parseCsv('q\n"She said ""hi"" twice"')).toEqual([['q'], ['She said "hi" twice']]);
  });

  it('handles CRLF and bare CR line endings', () => {
    expect(parseCsv('a,b\r\n1,2\r3,4')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  it('strips a UTF-8 BOM', () => {
    expect(parseCsv('﻿name\nAda')).toEqual([['name'], ['Ada']]);
  });

  it('skips blank lines and trailing newline', () => {
    expect(parseCsv('a\n\n1\n\n')).toEqual([['a'], ['1']]);
  });

  it('keeps empty cells inside non-empty rows', () => {
    expect(parseCsv('a,b,c\n1,,3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '', '3'],
    ]);
  });

  it('survives an unterminated quote (flushes the tail)', () => {
    expect(parseCsv('a\n"oops')).toEqual([['a'], ['oops']]);
  });

  it('returns [] for empty input', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('\n\n')).toEqual([]);
  });
});

describe('guessMapping', () => {
  it('maps common headers and defaults unknowns to custom', () => {
    const m = guessMapping(['Full Name', 'Work Phone', 'E-Mail', 'Company', 'Tags', 'Deal size']);
    expect(m.map((x) => x.target)).toEqual(['name', 'phone', 'email', 'company', 'tags', 'custom']);
  });

  it('recognizes first/last name splits', () => {
    const m = guessMapping(['first_name', 'Last Name']);
    expect(m.map((x) => x.target)).toEqual(['firstName', 'lastName']);
  });

  it('sees through Google Contacts numbering', () => {
    const m = guessMapping(['Phone 1 - Value', 'E-mail 1 - Value', 'Phone 2 - Value']);
    expect(m.map((x) => x.target)).toEqual(['phone', 'email', 'phone']);
  });

  it('does NOT read a Google " - Type" column as a phone', () => {
    // That column holds "Mobile"/"Home" labels, not numbers — importing it
    // as a phone would fill the list with junk that looks like contacts.
    const m = guessMapping(['Phone 1 - Type', 'E-mail 1 - Type']);
    expect(m.map((x) => x.target)).toEqual(['custom', 'custom']);
  });

  it('strips parenthetical qualifiers and slash alternatives', () => {
    const m = guessMapping(['Phone (mobile)', 'Email (work)', 'Phone/Mobile']);
    expect(m.map((x) => x.target)).toEqual(['phone', 'email', 'phone']);
  });

  it('tells "Contact Number" apart from a plain "Contact" name column', () => {
    expect(guessMapping(['Contact Number'])[0].target).toBe('phone');
    expect(guessMapping(['Contact'])[0].target).toBe('name');
  });

  it('still refuses lookalike headers', () => {
    const m = guessMapping(['Hotel', 'Intel', 'Voicemail', 'Account Number']);
    expect(m.map((x) => x.target)).toEqual(['custom', 'custom', 'custom', 'custom']);
  });

  it('captures the phone from a real Google Contacts export', () => {
    const csv =
      'First Name,Last Name,Phone 1 - Type,Phone 1 - Value,E-mail 1 - Value\n' +
      'Jane,Doe,Mobile,415-555-0100,jane@x.com';
    const plan = planCsvImport(csv);
    expect(plan?.contacts).toHaveLength(1);
    expect(plan?.contacts[0].phones).toEqual(['415-555-0100']);
    expect(plan?.contacts[0].emails).toEqual(['jane@x.com']);
    expect(plan?.contacts[0].name).toBe('Jane Doe');
  });
});

describe('normalization', () => {
  it('normalizes phones across formats', () => {
    expect(normalizePhone('+1 (415) 555-0100')).toBe('4155550100');
    expect(normalizePhone('1-415-555-0100')).toBe('4155550100');
    expect(normalizePhone('415.555.0100')).toBe('4155550100');
    expect(normalizePhone('0044 20 7946 0958')).toBe('442079460958');
  });

  it('normalizes emails case/space-insensitively', () => {
    expect(normalizeEmail('  Ada@Example.COM ')).toBe('ada@example.com');
  });
});

describe('mapRows', () => {
  it('builds contacts, joining first/last name', () => {
    const rows = [['Ada', 'Lovelace', '415-555-0100', 'ada@example.com', 'Analytical Engines']];
    const mapping = guessMapping(['First Name', 'Last Name', 'Phone', 'Email', 'Company']);
    const [c] = mapRows(rows, mapping);
    expect(c.name).toBe('Ada Lovelace');
    expect(c.phones).toEqual(['415-555-0100']);
    expect(c.emails).toEqual(['ada@example.com']);
    expect(c.company).toBe('Analytical Engines');
  });

  it('splits multi-value phone/email/tags cells', () => {
    const mapping = guessMapping(['Name', 'Phone', 'Tags']);
    const [c] = mapRows([['Ada', '415-555-0100; 415-555-0101', 'vip, warm']], mapping);
    expect(c.phones).toEqual(['415-555-0100', '415-555-0101']);
    expect(c.tags).toEqual(['vip', 'warm']);
  });

  it('preserves unmapped columns as custom fields', () => {
    const mapping = guessMapping(['Name', 'Deal size']);
    const [c] = mapRows([['Ada', '$10k']], mapping);
    expect(c.custom['Deal size']).toBe('$10k');
  });

  it('duplicate custom headers keep both values instead of overwriting', () => {
    const mapping = guessMapping(['Name', 'Notes', 'Notes']);
    const [c] = mapRows([['Ada', 'met at conference', 'prefers email']], mapping);
    expect(c.custom['Notes']).toBe('met at conference');
    expect(c.custom['Notes (2)']).toBe('prefers email');
  });

  it('a real header equal to a colN fallback does not collide with it', () => {
    const mapping = guessMapping(['Name', '', 'col2']);
    const [c] = mapRows([['Ada', 'unnamed value', 'named value']], mapping);
    expect(c.custom['col2']).toBe('unnamed value');
    expect(c.custom['col2 (2)']).toBe('named value');
  });

  it('drops rows with no name/phone/email and skips skip-columns', () => {
    const mapping = [
      { header: 'Name', target: 'name' as const },
      { header: 'Junk', target: 'skip' as const },
    ];
    const out = mapRows([['', 'junk-only'], ['Ada', 'junk']], mapping);
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('Ada');
    expect(out[0].custom).toEqual({});
  });

  it('falls back to email/phone as the name', () => {
    const mapping = guessMapping(['Email']);
    const [c] = mapRows([['ada@example.com']], mapping);
    expect(c.name).toBe('ada@example.com');
  });
});

describe('dedupeContacts', () => {
  const base = { company: undefined, tags: [], custom: {} };

  it('dedupes within a batch by normalized phone', () => {
    const { unique, skipped } = dedupeContacts([
      { ...base, name: 'A', phones: ['+1 (415) 555-0100'], emails: [] },
      { ...base, name: 'B', phones: ['415.555.0100'], emails: [] },
    ]);
    expect(unique.map((c) => c.name)).toEqual(['A']);
    expect(skipped).toBe(1);
  });

  it('dedupes against existing store keys by email', () => {
    const existing = new Set(contactDedupeKeys({ phones: [], emails: ['Ada@Example.com'] }));
    const { unique, skipped } = dedupeContacts(
      [{ ...base, name: 'Ada', phones: [], emails: ['ada@example.com'] }],
      existing,
    );
    expect(unique).toHaveLength(0);
    expect(skipped).toBe(1);
  });

  it('keeps contacts with no phone/email (nothing to match on)', () => {
    const { unique, skipped } = dedupeContacts([
      { ...base, name: 'Mystery', phones: [], emails: [] },
      { ...base, name: 'Mystery', phones: [], emails: [] },
    ]);
    expect(unique).toHaveLength(2);
    expect(skipped).toBe(0);
  });
});

describe('planCsvImport (end to end)', () => {
  it('parses, maps, and dedupes a messy CSV in one shot', () => {
    const csv =
      '﻿"Full Name",phone,"E-mail",Company,Notes\r\n' +
      '"Lovelace, Ada",+1 (415) 555-0100,ada@example.com,"Engines, Inc.","said ""call back"""\r\n' +
      'Grace Hopper,415-555-0101,grace@navy.mil,USN,\r\n' +
      'Ada Duplicate,1.415.555.0100,,Dup Co,\r\n';
    const plan = planCsvImport(csv);
    expect(plan).not.toBeNull();
    expect(plan!.headers).toEqual(['Full Name', 'phone', 'E-mail', 'Company', 'Notes']);
    expect(plan!.contacts.map((c) => c.name)).toEqual(['Lovelace, Ada', 'Grace Hopper']);
    expect(plan!.skippedDuplicates).toBe(1);
    expect(plan!.contacts[0].custom.Notes).toBe('said "call back"');
  });

  it('returns null for empty text', () => {
    expect(planCsvImport('')).toBeNull();
  });

  it('respects an override mapping', () => {
    const plan = planCsvImport('x,y\nAda,415-555-0100', [
      { header: 'x', target: 'name' },
      { header: 'y', target: 'phone' },
    ]);
    expect(plan!.contacts[0].phones).toEqual(['415-555-0100']);
  });
});
