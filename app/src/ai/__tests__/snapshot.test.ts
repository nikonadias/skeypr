import { buildSnapshot, hourToClock, repeatLabel, snapshotFingerprint, SNAPSHOT_DAYS } from '@/ai/snapshot';
import type { CalendarEvent, Reminder } from '@/lib/types';

/**
 * The snapshot is the only thing a connected assistant can ever see, so what
 * it leaves out matters as much as what it carries.
 */

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const NOW = new Date(2026, 8, 24, 10, 0, 0); // 2026-09-24, local

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1',
  title: 'Stats lecture',
  date: '2026-09-24',
  startTime: 9.5,
  duration: 1.5,
  color: '#004000',
  ...over,
});

const reminder = (over: Partial<Reminder> = {}): Reminder => ({
  id: 'r1',
  title: 'Call mom',
  date: '2026-09-24',
  startTime: '18:00',
  completed: false,
  ...over,
});

describe('hourToClock', () => {
  it('turns the stored decimal hour into a clock time', () => {
    expect(hourToClock(9.5)).toBe('09:30');
    expect(hourToClock(0)).toBe('00:00');
    expect(hourToClock(13.25)).toBe('13:15');
    expect(hourToClock(23.99)).toBe('23:59');
  });
});

describe('repeatLabel', () => {
  it('says a repeat in words a model can read back', () => {
    expect(repeatLabel(undefined)).toBeUndefined();
    expect(repeatLabel({ type: 'once' })).toBeUndefined();
    expect(repeatLabel({ type: 'daily' })).toBe('daily');
    expect(repeatLabel({ type: 'bi-weekly' })).toBe('every 2 weeks');
    expect(repeatLabel({ type: 'weekly', weekdays: [1, 3, 5] })).toBe('weekly on Mon, Wed, Fri');
    expect(repeatLabel({ type: 'custom', customInterval: 30, customUnit: 'minutes' })).toBe('every 30 minutes');
    expect(repeatLabel({ type: 'custom', customInterval: 1, customUnit: 'hours' })).toBe('every 1 hour');
    expect(repeatLabel({ type: 'custom' })).toBeUndefined();
  });
});

describe('buildSnapshot', () => {
  it('carries the next two weeks, times, durations and repeats — and nothing else', () => {
    const s = buildSnapshot(
      [event({ description: 'private notes', attachmentUrl: 'file:///secret.pdf' })],
      [reminder({ recurrence: { type: 'custom', customInterval: 30, customUnit: 'minutes' }, description: 'private' })],
      NOW,
      'America/New_York',
    );
    expect(s.today).toBe('2026-09-24');
    expect(s.timezone).toBe('America/New_York');
    expect(s.days).toHaveLength(SNAPSHOT_DAYS);
    expect(s.days[0]).toEqual({
      date: '2026-09-24',
      events: [{ id: 'e1', title: 'Stats lecture', time: '09:30', durationHours: 1.5 }],
      reminders: [{ id: 'r1', title: 'Call mom', time: '18:00', repeats: 'every 30 minutes' }],
    });
    const wire = JSON.stringify(s);
    expect(wire).not.toContain('private');
    expect(wire).not.toContain('secret.pdf');
    expect(wire).not.toContain('#004000');
  });

  it('leaves out anything before today or past the window', () => {
    const s = buildSnapshot(
      [
        event({ id: 'past', date: '2026-09-23' }),
        event({ id: 'edge', date: '2026-10-07' }),
        event({ id: 'beyond', date: '2026-10-08' }),
      ],
      [],
      NOW,
    );
    const ids = s.days.flatMap((d) => d.events.map((e) => e.id));
    expect(ids).toEqual(['edge']);
  });

  it('scrubs the same things the cloud capture path scrubs', () => {
    const s = buildSnapshot([event({ title: 'Call 555-010-0100 about someone@example.com' })], [], NOW);
    const title = s.days[0]!.events[0]!.title;
    expect(title).not.toContain('555-010-0100');
    expect(title).not.toContain('someone@example.com');
  });

  it('orders a day by time so the assistant reads it as a day', () => {
    const s = buildSnapshot(
      [event({ id: 'late', title: 'Dentist', startTime: 15 }), event({ id: 'early', title: 'Gym', startTime: 6 })],
      [],
      NOW,
    );
    expect(s.days[0]!.events.map((e) => e.id)).toEqual(['early', 'late']);
  });

  it('caps the size so one enormous calendar cannot be the payload', () => {
    const many = Array.from({ length: 400 }, (_, i) => event({ id: `e${i}`, title: `Thing ${i}` }));
    const s = buildSnapshot(many, [], NOW);
    expect(s.days.flatMap((d) => d.events)).toHaveLength(120);
  });

  it('fingerprints content, not the clock, so an unchanged week is not re-uploaded', () => {
    const a = buildSnapshot([event()], [reminder()], NOW);
    const b = buildSnapshot([event()], [reminder()], new Date(NOW.getTime() + 60_000));
    expect(snapshotFingerprint(a)).toBe(snapshotFingerprint(b));
    const c = buildSnapshot([event({ title: 'Renamed' })], [reminder()], NOW);
    expect(snapshotFingerprint(c)).not.toBe(snapshotFingerprint(a));
  });
});
