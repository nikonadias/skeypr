import { firstOccurrenceInRange, parseDayKey, reminderOccursOn } from '../reminderOccurrences';
import type { Reminder, ReminderRecurrence } from '../types';

function rem(date: string, recurrence?: ReminderRecurrence, endDate?: string): Reminder {
  return { id: 'r1', title: 'test', date, completed: false, recurrence, endDate };
}

describe('parseDayKey', () => {
  it('parses as local midnight, not UTC', () => {
    const d = parseDayKey('2026-07-15');
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 6, 15]);
    expect(d.getHours()).toBe(0);
  });
});

describe('reminderOccursOn', () => {
  it('once: only its own day', () => {
    const r = rem('2026-07-15');
    expect(reminderOccursOn(r, parseDayKey('2026-07-15'))).toBe(true);
    expect(reminderOccursOn(r, parseDayKey('2026-07-16'))).toBe(false);
  });

  it('never occurs before its base date', () => {
    const r = rem('2026-07-15', { type: 'daily' });
    expect(reminderOccursOn(r, parseDayKey('2026-07-14'))).toBe(false);
  });

  it('monthly: same day-of-month in every later month', () => {
    const r = rem('2026-07-15', { type: 'monthly' });
    expect(reminderOccursOn(r, parseDayKey('2026-08-15'))).toBe(true);
    expect(reminderOccursOn(r, parseDayKey('2027-01-15'))).toBe(true);
    expect(reminderOccursOn(r, parseDayKey('2026-08-14'))).toBe(false);
  });

  it('monthly on the 31st skips short months', () => {
    const r = rem('2026-01-31', { type: 'monthly' });
    expect(reminderOccursOn(r, parseDayKey('2026-03-31'))).toBe(true);
    // No Feb 31 — nothing in February matches.
    expect(reminderOccursOn(r, parseDayKey('2026-02-28'))).toBe(false);
  });

  it('weekly and bi-weekly track the weekday cycle', () => {
    const weekly = rem('2026-07-15', { type: 'weekly' }); // a Wednesday
    expect(reminderOccursOn(weekly, parseDayKey('2026-07-22'))).toBe(true);
    expect(reminderOccursOn(weekly, parseDayKey('2026-07-23'))).toBe(false);
    const biweekly = rem('2026-07-15', { type: 'bi-weekly' });
    expect(reminderOccursOn(biweekly, parseDayKey('2026-07-22'))).toBe(false);
    expect(reminderOccursOn(biweekly, parseDayKey('2026-07-29'))).toBe(true);
  });

  it('yearly: same month + day', () => {
    const r = rem('2026-07-15', { type: 'yearly' });
    expect(reminderOccursOn(r, parseDayKey('2027-07-15'))).toBe(true);
    expect(reminderOccursOn(r, parseDayKey('2027-08-15'))).toBe(false);
  });

  it('quarterly: same day-of-month every 3 months', () => {
    const r = rem('2026-07-15', { type: 'quarterly' });
    expect(reminderOccursOn(r, parseDayKey('2026-10-15'))).toBe(true);
    expect(reminderOccursOn(r, parseDayKey('2026-09-15'))).toBe(false);
  });

  it('custom N days', () => {
    const r = rem('2026-07-15', { type: 'custom', customInterval: 3, customUnit: 'days' });
    expect(reminderOccursOn(r, parseDayKey('2026-07-18'))).toBe(true);
    expect(reminderOccursOn(r, parseDayKey('2026-07-19'))).toBe(false);
  });

  it('endDate stops the series', () => {
    const r = rem('2026-07-15', { type: 'daily' }, '2026-07-20');
    expect(reminderOccursOn(r, parseDayKey('2026-07-20'))).toBe(true);
    expect(reminderOccursOn(r, parseDayKey('2026-07-21'))).toBe(false);
  });
});

describe('firstOccurrenceInRange', () => {
  it('finds the occurrence inside a later week — the "pay rent monthly" bug', () => {
    const r = rem('2026-07-15', { type: 'monthly' });
    // Week of Aug 9–15 2026: occurrence lands on Aug 15.
    expect(firstOccurrenceInRange(r, parseDayKey('2026-08-09'), parseDayKey('2026-08-15'))).toBe('2026-08-15');
    // A week with no 15th → null.
    expect(firstOccurrenceInRange(r, parseDayKey('2026-08-16'), parseDayKey('2026-08-22'))).toBeNull();
  });

  it('a once reminder is unchanged: only its own week', () => {
    const r = rem('2026-07-15');
    expect(firstOccurrenceInRange(r, parseDayKey('2026-07-12'), parseDayKey('2026-07-18'))).toBe('2026-07-15');
    expect(firstOccurrenceInRange(r, parseDayKey('2026-07-19'), parseDayKey('2026-07-25'))).toBeNull();
  });

  it('daily returns the first day of the range', () => {
    const r = rem('2026-07-15', { type: 'daily' });
    expect(firstOccurrenceInRange(r, parseDayKey('2026-09-01'), parseDayKey('2026-09-07'))).toBe('2026-09-01');
  });
});
