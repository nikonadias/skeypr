import { dedupeForDisplay } from '@/lib/dedupeEvents';
import type { CalendarEvent } from '@/lib/types';

const ev = (over: Partial<CalendarEvent>): CalendarEvent => ({ id: Math.random().toString(36), title: 'Thanksgiving', date: '2026-11-26', startTime: 0, duration: 24, color: '#000', allDay: true, ...over });

describe('dedupeForDisplay', () => {
  it('shows a holiday once when two calendars carry it, whatever each calls it', () => {
    const out = dedupeForDisplay([ev({ id: 'a', title: 'Thanksgiving Day' }), ev({ id: 'b' }), ev({ id: 'c', title: 'Thanksgiving (regional holiday)' })]);
    expect(out.map((e) => e.id)).toEqual(['a']);
  });
  it('ignores accents and case', () => {
    expect(dedupeForDisplay([ev({ id: 'a', title: 'Día de la Revolución' }), ev({ id: 'b', title: 'DIA DE LA REVOLUCION' })])).toHaveLength(1);
  });
  it('keeps the same name on different dates, and different holidays on one date', () => {
    expect(dedupeForDisplay([ev({ id: 'a' }), ev({ id: 'b', date: '2027-11-25' })])).toHaveLength(2);
    expect(dedupeForDisplay([ev({ id: 'a' }), ev({ id: 'b', title: 'Mom birthday' })])).toHaveLength(2);
  });
  it('merges timed events only when name, start and length all match', () => {
    const gym = { title: 'Gym', allDay: false, startTime: 6, duration: 1 };
    expect(dedupeForDisplay([ev({ id: 'a', ...gym }), ev({ id: 'b', ...gym })])).toHaveLength(1);
    expect(dedupeForDisplay([ev({ id: 'a', ...gym }), ev({ id: 'b', ...gym, startTime: 18 })])).toHaveLength(2);
  });
  it('hands back the same array when nothing is doubled', () => {
    const list = [ev({ id: 'a' }), ev({ id: 'b', title: 'Mom birthday' })];
    expect(dedupeForDisplay(list)).toBe(list);
  });
});
