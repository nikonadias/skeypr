import { eventIsUpcoming } from '@/lib/upcoming';

describe('eventIsUpcoming', () => {
  // Tuesday 2026-11-03, 15:30 local.
  const now = new Date(2026, 10, 3, 15, 30);

  it('a past day is over, a later day is ahead', () => {
    expect(eventIsUpcoming({ date: '2026-11-02', startTime: 20, duration: 1 }, now)).toBe(false);
    expect(eventIsUpcoming({ date: '2026-11-04', startTime: 6, duration: 1 }, now)).toBe(true);
  });

  it('today keeps only what has not ended', () => {
    expect(eventIsUpcoming({ date: '2026-11-03T00:00:00.000', startTime: 9, duration: 1 }, now)).toBe(false);
    expect(eventIsUpcoming({ date: '2026-11-03T00:00:00.000', startTime: 15, duration: 1 }, now)).toBe(true);
    expect(eventIsUpcoming({ date: '2026-11-03T00:00:00.000', startTime: 14.5, duration: 1 }, now)).toBe(false);
    expect(eventIsUpcoming({ date: '2026-11-03T00:00:00.000', startTime: 16, duration: 0.5 }, now)).toBe(true);
  });
});
