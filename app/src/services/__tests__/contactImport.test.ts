import { deviceContactToParsed } from '@/services/contactImport';

jest.mock('expo-contacts/legacy', () => ({
  presentContactPickerAsync: jest.fn(),
}));

/* eslint-disable @typescript-eslint/no-explicit-any */
const contact = (over: Record<string, unknown>) => over as any;

describe('deviceContactToParsed', () => {
  it('maps the fields the CRM stores', () => {
    const parsed = deviceContactToParsed(
      contact({
        name: 'Ada Lovelace',
        company: 'Analytical Engines',
        jobTitle: 'Engineer',
        phoneNumbers: [{ number: '305-555-0100' }, { number: '305-555-0101' }],
        emails: [{ email: 'ada@example.com' }],
      }),
    );
    expect(parsed).toEqual({
      name: 'Ada Lovelace',
      phones: ['305-555-0100', '305-555-0101'],
      emails: ['ada@example.com'],
      company: 'Analytical Engines',
      tags: [],
      custom: { 'Job title': 'Engineer' },
    });
  });

  it('falls back to first + last name when the display name is empty', () => {
    const parsed = deviceContactToParsed(contact({ firstName: 'Grace', lastName: 'Hopper' }));
    expect(parsed.name).toBe('Grace Hopper');
  });

  it('never produces an empty name', () => {
    expect(deviceContactToParsed(contact({})).name).toBe('Unnamed contact');
  });

  it('drops blanks and de-duplicates repeated numbers', () => {
    const parsed = deviceContactToParsed(
      contact({
        name: 'Dup',
        phoneNumbers: [{ number: '555' }, { number: '  555 ' }, { number: '   ' }, { number: undefined }],
        emails: [{ email: 'a@b.c' }, { email: 'a@b.c' }],
      }),
    );
    expect(parsed.phones).toEqual(['555']);
    expect(parsed.emails).toEqual(['a@b.c']);
  });

  it('always returns the collection fields, so the store never hydrates undefined', () => {
    const parsed = deviceContactToParsed(contact({ name: 'Bare' }));
    expect(Array.isArray(parsed.phones)).toBe(true);
    expect(Array.isArray(parsed.emails)).toBe(true);
    expect(Array.isArray(parsed.tags)).toBe(true);
    expect(parsed.custom).toEqual({});
    expect(parsed.company).toBeUndefined();
  });
});
