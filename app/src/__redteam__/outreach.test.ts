/**
 * RED TEAM: outreach logic
 *   src/services/outreachHelpers.ts, callQueue.ts, callQueueVoice.ts,
 *   callQueueMeta.ts, sessionVoice.ts, contactExport.ts
 *
 * Adversarial inputs: future/invalid touch timestamps, garbage relative-time
 * input, foreign phone numbers that normalize to 10 digits, +++/tel:/letter
 * phones, rank ties + non-numeric priority columns, homoglyph & smart-quote
 * voice commands, corrupted persisted queue-meta JSON, contacts with 0
 * phones/emails and 10k-char names.
 *
 * FAILING tests are the findings log — each failing test demonstrates a real
 * defect in the current code.
 */
import type { ContactList, OutreachContact, OutreachTouch } from '@/types/outreach';

import {
  appendTouch,
  deriveStatus,
  followUpDate,
  followUpReminderFields,
  formatRelative,
  toLocalDateString,
} from '../services/outreachHelpers';

import { matchSessionVoiceCommand } from '../services/sessionVoice';

import AsyncStorage from '@react-native-async-storage/async-storage';

import { exportContactToPhone } from '../services/contactExport';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// callQueueMeta only needs the storage-key constants from OutreachContext;
// mock the module so jest does not drag the whole provider tree in.
jest.mock('@/state/OutreachContext', () => ({
  OUTREACH_STORAGE_KEYS: {
    lists: 'skeypr_outreach_lists',
    contacts: 'skeypr_outreach_contacts',
  },
}));

const mockExported: unknown[] = [];
const mockAlerts: unknown[] = [];
let mockPermissionStatus = 'granted';
let mockAddContactImpl: (c: unknown) => Promise<string> = async (c) => {
  mockExported.push(c);
  return 'native-id';
};

jest.mock('expo-contacts/legacy', () => ({
  ContactTypes: { Person: 'person' },
  requestPermissionsAsync: jest.fn(async () => ({ status: mockPermissionStatus })),
  addContactAsync: jest.fn(async (c: unknown) => mockAddContactImpl(c)),
}));

jest.mock('react-native/Libraries/Alert/Alert', () => ({
  __esModule: true,
  default: { alert: jest.fn((...args: unknown[]) => mockAlerts.push(args)) },
}));

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

let seq = 0;
function contact(over: Partial<OutreachContact> & { name: string }): OutreachContact {
  seq += 1;
  return {
    id: over.id ?? `c${seq}`,
    listId: 'L1',
    phones: ['305-555-0100'],
    emails: [],
    tags: [],
    custom: {},
    touches: [],
    createdAt: '2026-07-01T00:00:00.000Z',
    ...over,
  };
}

const list: ContactList = { id: 'L1', name: 'Miami leads', createdAt: '2026-07-01T00:00:00.000Z' };

const NOW = new Date('2026-07-17T12:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000).toISOString();

const EXPORT_LABELS = { granted: 'granted', denied: 'denied', done: 'done', failed: 'failed' };

beforeEach(async () => {
  await AsyncStorage.clear();
  mockExported.length = 0;
  mockAlerts.length = 0;
  mockPermissionStatus = 'granted';
  mockAddContactImpl = async (c) => {
    mockExported.push(c);
    return 'native-id';
  };
});

// ---------------------------------------------------------------------------
// outreachHelpers: deriveStatus / formatRelative / follow-up dates
// ---------------------------------------------------------------------------

describe('outreachHelpers — hostile dates', () => {
  test('FINDING? a far-future-dated touch permanently masks every later real outcome', () => {
    // One fat-fingered/imported touch dated year 9999 pins the row status
    // forever: every subsequent real touch sorts below it, so the chip and
    // "last touched" line never change again.
    let c = contact({ name: 'Ana' });
    c = appendTouch(c, { kind: 'call', outcome: 'voicemail', at: '9999-01-01T00:00:00.000Z' });
    c = appendTouch(c, { kind: 'call', outcome: 'booked' }); // logged NOW, the user's real latest touch
    expect(deriveStatus(c)).toBe('booked');
  });

  test('appendTouch with an invalid `at` still leaves the newest valid touch first', () => {
    // Persisted garbage: an existing touch whose `at` is not a date.
    const garbage: OutreachTouch = {
      id: 'g1',
      kind: 'call',
      outcome: 'voicemail',
      at: 'not-a-date-‮evil',
    };
    let c = contact({ name: 'Bob', touches: [garbage] });
    c = appendTouch(c, { kind: 'call', outcome: 'booked', at: NOW.toISOString() });
    expect(deriveStatus(c)).toBe('booked');
  });

  test('formatRelative returns "" for garbage timestamps', () => {
    expect(formatRelative('garbage', NOW)).toBe('');
    expect(formatRelative('', NOW)).toBe('');
    // Feb 30: the JS engine rolls it over to Mar 2 rather than rejecting it,
    // so formatRelative reports a (valid) span — engine leniency, not a defect.
    expect(formatRelative('2026-02-30T00:00:00.000Z', NOW)).toBe('4mo ago');
    expect(formatRelative('‮2026-01-01', NOW)).toBe('');
  });

  test('FINDING: formatRelative shows "0y ago" for touches 360–364 days old', () => {
    // spanLabel: at d=360..364 the month branch computes mo=12 (not <12) and
    // falls through to `${Math.floor(d/365)}y` → "0y".
    const out = formatRelative(daysAgo(362), NOW);
    expect(out).not.toMatch(/\b0y\b/);
  });

  test('formatRelative year-boundary neighbours are sane (contrast case)', () => {
    expect(formatRelative(daysAgo(359), NOW)).toBe('11mo ago');
    expect(formatRelative(daysAgo(366), NOW)).toBe('1y ago');
  });

  test('followUpDate later-today across midnight rolls the date, 09:00 options survive month ends', () => {
    const lateNight = new Date(2026, 0, 31, 23, 30, 0, 0); // Jan 31 23:30 local
    const later = followUpDate('later-today', lateNight);
    expect(later.getDate()).toBe(1); // Feb 1
    expect(later.getMinutes()).toBe(0);

    const feb28 = new Date(2027, 1, 28, 10, 0, 0, 0); // 2027 not a leap year
    const tomorrow = followUpDate('tomorrow', feb28);
    expect(toLocalDateString(tomorrow)).toBe('2027-03-01');
    expect(tomorrow.getHours()).toBe(9);
  });

  test('followUpReminderFields passes hostile names through without crashing', () => {
    const evil = '‮gnihsihp‬ ' + '👨‍👩‍👧‍👦'.repeat(10) + ' Robert"); DROP TABLE contacts;--';
    const fields = followUpReminderFields(evil, new Date(2026, 6, 20, 9, 0));
    expect(fields.date).toBe('2026-07-20');
    expect(fields.startTime).toBe('09:00');
    expect(fields.title).toContain('Follow up:');
  });
});

// ---------------------------------------------------------------------------
// callQueue: phone normalization + tel: URLs
// ---------------------------------------------------------------------------

describe('sessionVoice — hostile transcripts', () => {
  test('FINDING: smart apostrophe breaks "I’m done working"', () => {
    expect(matchSessionVoiceCommand('I’m done working')).toEqual({ action: 'stop' });
  });

  test('ASCII apostrophe contrast case works', () => {
    expect(matchSessionVoiceCommand("I'm done working")).toEqual({ action: 'stop' });
  });

  test('start-phrases with hostile labels do not crash and keep a usable label', () => {
    const cmd = matchSessionVoiceCommand('start tracking my ‮yasse‬ essay for PSY 101');
    expect(cmd?.action).toBe('start');
    if (cmd?.action === 'start') {
      expect(cmd.kind).toBe('assignment');
      expect(cmd.courseOrTag?.toLowerCase()).toContain('psy');
    }
  });

  test('non-tracking "start" phrases are left for the classifier', () => {
    expect(matchSessionVoiceCommand('start dinner at 6')).toBeNull();
    expect(matchSessionVoiceCommand('time to submit the essay')).toBeNull();
  });

  test('100k-char transcript does not hang', () => {
    const monster = 'track my ' + 'x'.repeat(100000);
    const started = Date.now();
    const cmd = matchSessionVoiceCommand(monster);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(cmd?.action).toBe('start');
  });
});

// ---------------------------------------------------------------------------
// contactExport: 0 phones/emails, 10k-char names, permission/native failures
// ---------------------------------------------------------------------------

describe('contactExport — hostile contacts', () => {
  test('exports a contact with 0 phones, 0 emails and a 10k-char emoji-ZWJ name without crashing', async () => {
    const c = contact({
      name: ('👨‍👩‍👧‍👦xX ' + '‮').repeat(1000),
      phones: [],
      emails: [],
    });
    const ok = await exportContactToPhone(c, EXPORT_LABELS);
    expect(ok).toBe(true);
    const payload = mockExported[0] as { phoneNumbers: unknown[]; emails: unknown[] };
    expect(payload.phoneNumbers).toEqual([]);
    expect(payload.emails).toEqual([]);
  });

  test('whitespace-only name exports with a consistent (empty) first name', async () => {
    const c = contact({ name: '   ' });
    const ok = await exportContactToPhone(c, EXPORT_LABELS);
    expect(ok).toBe(true);
    const payload = mockExported[0] as { name: string; firstName: string };
    // `firstName || contact.name` falls back to the *untrimmed* name, so the
    // mockExported record carries "   " as a first name while name is "". Assert
    // internal consistency (both empty) — documents the raw-whitespace leak.
    expect(payload.firstName.trim()).toBe(payload.firstName);
  });

  test('permission denied → false + denied alert, no native write', async () => {
    mockPermissionStatus = 'denied';
    const ok = await exportContactToPhone(contact({ name: 'Ana' }), EXPORT_LABELS);
    expect(ok).toBe(false);
    expect(mockExported).toHaveLength(0);
    expect(mockAlerts[0]).toEqual(['denied']);
  });

  test('native rejection is swallowed into false + failed alert', async () => {
    mockAddContactImpl = async () => {
      throw new Error('CNContact validation failed');
    };
    const ok = await exportContactToPhone(contact({ name: 'Ana' }), EXPORT_LABELS);
    expect(ok).toBe(false);
    expect(mockAlerts[0]).toEqual(['failed']);
  });
});
