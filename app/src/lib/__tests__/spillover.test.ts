import { spilloverEventsForDay, spilloverHours } from '@/lib/calendarUtils';

const ev = (date: string, startTime: number, duration: number, extra: object = {}) => ({
  id: `${date}-${startTime}`, date, startTime, duration, color: '#000', ...extra,
});

describe('spilloverHours', () => {
  it('is the part of the event after its own midnight', () => {
    expect(spilloverHours({ startTime: 22, duration: 4 })).toBe(2);
    expect(spilloverHours({ startTime: 9, duration: 1 })).toBe(0);
    expect(spilloverHours({ startTime: 22, duration: 2 })).toBe(0);
    expect(spilloverHours({ startTime: 20, duration: 40 })).toBe(24);
  });
});

describe('spilloverEventsForDay', () => {
  const tue = new Date(2026, 10, 3);
  it('returns only yesterday timed events that run past midnight', () => {
    const events = [
      ev('2026-11-02', 22, 4), // Mon 10 PM to Tue 2 AM: spills
      ev('2026-11-02', 9, 1), // ends on Monday
      ev('2026-11-02', 0, 24, { allDay: true }), // whole day label, never a block
      ev('2026-11-03', 23, 3), // Tuesday's own spill belongs to Wednesday
      ev('2026-11-01', 23, 2), // Sunday night spills into Monday, not Tuesday
    ];
    expect(spilloverEventsForDay(events, tue).map((e) => e.id)).toEqual(['2026-11-02-22']);
  });
});
