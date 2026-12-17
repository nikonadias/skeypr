import type { OutreachContact } from '@/types/outreach';

import {
  appendTouch,
  deriveStatus,
  followUpDate,
  followUpReminderFields,
  formatRelative,
  lastTouch,
  reviseTouch,
  toLocalDateString,
  toTimeString,
} from '../outreachHelpers';

function makeContact(overrides: Partial<OutreachContact> = {}): OutreachContact {
  return {
    id: 'c1',
    listId: 'l1',
    name: 'Ada Lovelace',
    phones: ['415-555-0100'],
    emails: ['ada@example.com'],
    tags: [],
    custom: {},
    touches: [],
    createdAt: '2026-07-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('touch logging', () => {
  it('prepends a touch with generated id and timestamp', () => {
    const c = appendTouch(makeContact(), { kind: 'call', outcome: 'voicemail', note: '  left msg  ' });
    expect(c.touches).toHaveLength(1);
    expect(c.touches[0].kind).toBe('call');
    expect(c.touches[0].outcome).toBe('voicemail');
    expect(c.touches[0].note).toBe('left msg');
    expect(c.touches[0].id).toBeTruthy();
    expect(Number.isNaN(new Date(c.touches[0].at).getTime())).toBe(false);
  });

  it('does not mutate the original contact', () => {
    const original = makeContact();
    appendTouch(original, { kind: 'email', outcome: 'replied' });
    expect(original.touches).toHaveLength(0);
  });

  it('keeps touches sorted newest-first even with an older explicit timestamp', () => {
    let c = makeContact();
    c = appendTouch(c, { kind: 'call', outcome: 'no-answer', at: '2026-07-02T10:00:00.000Z' });
    c = appendTouch(c, { kind: 'call', outcome: 'reached', at: '2026-07-01T10:00:00.000Z' });
    expect(c.touches.map((t) => t.outcome)).toEqual(['no-answer', 'reached']);
    expect(lastTouch(c)!.outcome).toBe('no-answer');
  });

  it('empty note becomes undefined', () => {
    const c = appendTouch(makeContact(), { kind: 'text', outcome: 'replied', note: '   ' });
    expect(c.touches[0].note).toBeUndefined();
  });
});

describe('reviseTouch (auto-logged call upgrade)', () => {
  it('updates outcome/note in place, keeping id and timestamp', () => {
    const c = appendTouch(makeContact(), { kind: 'call', outcome: 'attempted' });
    const { id, at } = c.touches[0];
    const revised = reviseTouch(c, id, { outcome: 'reached', note: ' booked demo ' });
    expect(revised.touches).toHaveLength(1);
    expect(revised.touches[0]).toMatchObject({ id, at, kind: 'call', outcome: 'reached', note: 'booked demo' });
  });

  it('leaves fields untouched when not in updates, and clears note on empty string', () => {
    const c = appendTouch(makeContact(), { kind: 'call', outcome: 'attempted', note: 'v1' });
    const id = c.touches[0].id;
    expect(reviseTouch(c, id, { outcome: 'voicemail' }).touches[0].note).toBe('v1');
    expect(reviseTouch(c, id, { note: '  ' }).touches[0].note).toBeUndefined();
  });

  it('ignores an unknown touch id and only touches the matching entry', () => {
    let c = appendTouch(makeContact(), { kind: 'call', outcome: 'attempted', at: '2026-07-02T10:00:00.000Z' });
    c = appendTouch(c, { kind: 'text', outcome: 'sent', at: '2026-07-01T10:00:00.000Z' });
    const unknown = reviseTouch(c, 'nope', { outcome: 'booked' });
    expect(unknown.touches.map((t) => t.outcome)).toEqual(['attempted', 'sent']);
    const revised = reviseTouch(c, c.touches[0].id, { outcome: 'booked' });
    expect(revised.touches.map((t) => t.outcome)).toEqual(['booked', 'sent']);
  });
});

describe('deriveStatus', () => {
  it('is "new" with no touches', () => {
    expect(deriveStatus(makeContact())).toBe('new');
  });

  it('is the latest touch outcome otherwise', () => {
    let c = makeContact();
    c = appendTouch(c, { kind: 'call', outcome: 'voicemail', at: '2026-07-01T10:00:00.000Z' });
    c = appendTouch(c, { kind: 'call', outcome: 'booked', at: '2026-07-02T10:00:00.000Z' });
    expect(deriveStatus(c)).toBe('booked');
  });
});

describe('follow-up date logic', () => {
  const now = new Date(2026, 6, 3, 14, 25, 30); // Fri Jul 3 2026, 14:25:30 local

  it('later-today = +3h rounded up to the next full hour', () => {
    const d = followUpDate('later-today', now);
    expect(d.getHours()).toBe(18);
    expect(d.getMinutes()).toBe(0);
    expect(d.getDate()).toBe(3);
  });

  it('later-today on an exact hour does not over-round', () => {
    const d = followUpDate('later-today', new Date(2026, 6, 3, 14, 0, 0));
    expect(d.getHours()).toBe(17);
  });

  it('tomorrow / in-3-days / next-week land at 09:00 on the right day', () => {
    expect(followUpDate('tomorrow', now).getDate()).toBe(4);
    expect(followUpDate('tomorrow', now).getHours()).toBe(9);
    expect(followUpDate('in-3-days', now).getDate()).toBe(6);
    expect(followUpDate('next-week', now).getDate()).toBe(10);
  });

  it('rolls over month boundaries', () => {
    const eom = new Date(2026, 6, 31, 10, 0, 0);
    const d = followUpDate('in-3-days', eom);
    expect(d.getMonth()).toBe(7); // August
    expect(d.getDate()).toBe(3);
  });

  it('builds Reminder fields matching the app formats', () => {
    const at = new Date(2026, 6, 4, 9, 5, 0);
    const fields = followUpReminderFields('Ada Lovelace', at);
    expect(fields).toEqual({
      title: 'Follow up: Ada Lovelace',
      description: 'Outreach follow-up (Skeypr Lists)',
      date: '2026-07-04',
      startTime: '09:05',
    });
  });

  it('date/time string helpers pad correctly', () => {
    const d = new Date(2026, 0, 5, 7, 8, 0);
    expect(toLocalDateString(d)).toBe('2026-01-05');
    expect(toTimeString(d)).toBe('07:08');
  });
});

describe('formatRelative', () => {
  const now = new Date('2026-07-03T12:00:00.000Z');

  it('formats past instants compactly', () => {
    expect(formatRelative('2026-07-03T11:59:40.000Z', now)).toBe('now');
    expect(formatRelative('2026-07-03T11:25:00.000Z', now)).toBe('35m ago');
    expect(formatRelative('2026-07-03T09:00:00.000Z', now)).toBe('3h ago');
    expect(formatRelative('2026-07-01T12:00:00.000Z', now)).toBe('2d ago');
    expect(formatRelative('2026-06-12T12:00:00.000Z', now)).toBe('3w ago');
  });

  it('formats future instants (follow-ups)', () => {
    expect(formatRelative('2026-07-04T12:00:00.000Z', now)).toBe('in 1d');
  });

  it('returns empty string for garbage', () => {
    expect(formatRelative('not-a-date', now)).toBe('');
  });
});
