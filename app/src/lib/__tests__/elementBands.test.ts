import type { Element } from '../types';
import {
  eventPyramidPieces,
  packPyramidLanes,
  hhmmToHour,
  pyramidBandsForDay,
  rangesForDay,
  segmentToPyramidRows,
  segmentToSundialFracs,
  sundialBandsFromEvents,
  splitRange,
  sundialBandsForWeek,
} from '../elementBands';

const el = (over: Partial<Element>): Element => ({
  id: 'e1',
  color: '#191970',
  name: 'Sleep',
  desc: '',
  ...over,
});

describe('hhmmToHour', () => {
  it('parses whole and fractional hours', () => {
    expect(hhmmToHour('00:00')).toBe(0);
    expect(hhmmToHour('07:30')).toBe(7.5);
    expect(hhmmToHour('22:00')).toBe(22);
    expect(hhmmToHour('23:45')).toBe(23.75);
  });
  it('treats malformed parts as 0', () => {
    expect(hhmmToHour('')).toBe(0);
    expect(hhmmToHour('x:15')).toBe(0.25);
  });
});

describe('rangesForDay', () => {
  it('collects ranges from schedules active on the weekday', () => {
    const e = el({
      schedules: [
        { id: 's1', activeDays: ['Mo', 'We'], timeRanges: [{ startTime: '09:00', endTime: '17:00' }] },
        { id: 's2', activeDays: ['Mo'], timeRanges: [{ startTime: '19:00', endTime: '20:30' }] },
      ],
    });
    expect(rangesForDay(e, 'Mo')).toEqual([
      { start: 9, end: 17 },
      { start: 19, end: 20.5 },
    ]);
    expect(rangesForDay(e, 'We')).toEqual([{ start: 9, end: 17 }]);
    expect(rangesForDay(e, 'Su')).toEqual([]);
  });

  it('falls back to legacy activeDays/timeRanges when no schedules exist', () => {
    const e = el({
      schedules: [],
      activeDays: ['Fr'],
      timeRanges: [{ startTime: '06:00', endTime: '07:00' }],
    });
    expect(rangesForDay(e, 'Fr')).toEqual([{ start: 6, end: 7 }]);
    expect(rangesForDay(e, 'Sa')).toEqual([]);
  });

  it('ignores the legacy shape when schedules are present', () => {
    const e = el({
      schedules: [{ id: 's1', activeDays: ['Tu'], timeRanges: [{ startTime: '10:00', endTime: '11:00' }] }],
      activeDays: ['Tu'],
      timeRanges: [{ startTime: '01:00', endTime: '02:00' }],
    });
    expect(rangesForDay(e, 'Tu')).toEqual([{ start: 10, end: 11 }]);
  });

  it('drops zero-length ranges', () => {
    const e = el({
      schedules: [{ id: 's1', activeDays: ['Mo'], timeRanges: [{ startTime: '09:00', endTime: '09:00' }] }],
    });
    expect(rangesForDay(e, 'Mo')).toEqual([]);
  });
});

describe('splitRange', () => {
  it('keeps a pure-AM range on the am side', () => {
    expect(splitRange({ start: 6, end: 7 })).toEqual([{ side: 'am', startHour: 6, endHour: 7 }]);
  });
  it('keeps a pure-PM range on the pm side', () => {
    expect(splitRange({ start: 19.5, end: 21 })).toEqual([{ side: 'pm', startHour: 19.5, endHour: 21 }]);
  });
  it('splits a noon-crossing range into both sides', () => {
    expect(splitRange({ start: 9, end: 17 })).toEqual([
      { side: 'am', startHour: 9, endHour: 12 },
      { side: 'pm', startHour: 12, endHour: 17 },
    ]);
  });
  it('handles overnight wrap-around (22:00–06:00)', () => {
    expect(splitRange({ start: 22, end: 6 })).toEqual([
      { side: 'pm', startHour: 22, endHour: 24 },
      { side: 'am', startHour: 0, endHour: 6 },
    ]);
  });
});

describe('segmentToPyramidRows', () => {
  it('maps AM hours directly to rows (top = midnight)', () => {
    expect(segmentToPyramidRows({ side: 'am', startHour: 0, endHour: 6 })).toEqual({ startRow: 0, endRow: 6 });
  });
  it('mirrors PM hours (24:00 at the top, noon at the bottom)', () => {
    expect(segmentToPyramidRows({ side: 'pm', startHour: 22, endHour: 24 })).toEqual({ startRow: 0, endRow: 2 });
    expect(segmentToPyramidRows({ side: 'pm', startHour: 12, endHour: 17 })).toEqual({ startRow: 7, endRow: 12 });
  });
});

describe('eventPyramidPieces', () => {
  it('puts a morning event on the am side at its own hours', () => {
    expect(eventPyramidPieces(9, 2)).toEqual([{ side: 'am', startRow: 9, endRow: 11 }]);
  });
  it('mirrors an afternoon event onto the pm side', () => {
    // 3–5 PM sits between rows 7 and 9, measured up from noon at the bottom.
    expect(eventPyramidPieces(15, 2)).toEqual([{ side: 'pm', startRow: 7, endRow: 9 }]);
  });
  it('draws an event crossing noon on both sides instead of clipping it', () => {
    expect(eventPyramidPieces(10, 4)).toEqual([
      { side: 'am', startRow: 10, endRow: 12 },
      { side: 'pm', startRow: 10, endRow: 12 },
    ]);
  });
  it('clips an event running past midnight at midnight (the rest belongs to the next day)', () => {
    expect(eventPyramidPieces(23, 2)).toEqual([{ side: 'pm', startRow: 0, endRow: 1 }]);
  });
  it('ends an event stopping exactly at midnight on the pm side only', () => {
    expect(eventPyramidPieces(22, 2)).toEqual([{ side: 'pm', startRow: 0, endRow: 2 }]);
  });
  it('floors a zero-length event to a visible 15 minutes', () => {
    expect(eventPyramidPieces(8, 0)).toEqual([{ side: 'am', startRow: 8, endRow: 8.25 }]);
  });
});

describe('segmentToSundialFracs', () => {
  it('maps AM hours to centre→edge fractions', () => {
    expect(segmentToSundialFracs({ side: 'am', startHour: 0, endHour: 6 })).toEqual({ startFrac: 0, endFrac: 0.5 });
  });
  it('mirrors PM so midnight sits at the centre', () => {
    expect(segmentToSundialFracs({ side: 'pm', startHour: 18, endHour: 24 })).toEqual({ startFrac: 0, endFrac: 0.5 });
    expect(segmentToSundialFracs({ side: 'pm', startHour: 12, endHour: 15 })).toEqual({ startFrac: 0.75, endFrac: 1 });
  });
});

describe('pyramidBandsForDay', () => {
  const sleep = el({
    id: 'sleep',
    schedules: [
      { id: 's1', activeDays: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], timeRanges: [{ startTime: '22:00', endTime: '06:00' }] },
    ],
  });

  it('produces both halves of an overnight schedule with the element color', () => {
    const monday = new Date(2026, 6, 6); // 2026-07-06 is a Monday
    const bands = pyramidBandsForDay([sleep], monday);
    expect(bands).toHaveLength(2);
    expect(bands.every((b) => b.color === '#191970')).toBe(true);
    expect(bands).toContainEqual(expect.objectContaining({ side: 'pm', startRow: 0, endRow: 2 }));
    expect(bands).toContainEqual(expect.objectContaining({ side: 'am', startRow: 0, endRow: 6 }));
  });

  it('is empty for days the schedule is inactive', () => {
    const weekdaysOnly = el({
      schedules: [{ id: 's1', activeDays: ['Mo'], timeRanges: [{ startTime: '09:00', endTime: '10:00' }] }],
    });
    const sunday = new Date(2026, 6, 5); // 2026-07-05 is a Sunday
    expect(pyramidBandsForDay([weekdaysOnly], sunday)).toEqual([]);
  });
});

describe('sundialBandsForWeek', () => {
  it('assigns bands to the right day faces across the week', () => {
    const gym = el({
      id: 'gym',
      color: '#FFD700',
      schedules: [{ id: 's1', activeDays: ['Mo', 'Fr'], timeRanges: [{ startTime: '06:00', endTime: '07:00' }] }],
    });
    const weekStart = new Date(2026, 6, 5); // Sunday 2026-07-05
    const bands = sundialBandsForWeek([gym], weekStart);
    expect(bands.map((b) => b.dayIndex).sort()).toEqual([1, 5]); // Mon + Fri faces
    for (const b of bands) {
      expect(b.side).toBe('am');
      expect(b.startFrac).toBeCloseTo(0.5);
      expect(b.endFrac).toBeCloseTo(7 / 12);
      expect(b.color).toBe('#FFD700');
    }
  });

  it('keeps startFrac < endFrac on every band (renderable quads)', () => {
    const sleep = el({
      id: 'sleep',
      schedules: [
        { id: 's1', activeDays: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], timeRanges: [{ startTime: '22:00', endTime: '06:00' }] },
      ],
    });
    const bands = sundialBandsForWeek([sleep], new Date(2026, 6, 5));
    expect(bands).toHaveLength(14); // pm + am halves × 7 days
    for (const b of bands) expect(b.startFrac).toBeLessThan(b.endFrac);
  });
});

describe('packPyramidLanes', () => {
  const piece = (side: 'am' | 'pm', startRow: number, endRow: number) => ({ side, startRow, endRow });

  it('keeps a lone event full width', () => {
    const [only] = packPyramidLanes([piece('am', 9, 10)]);
    expect(only).toMatchObject({ lane: 0, laneCount: 1 });
  });

  it('splits two overlapping events onto neighbouring lanes', () => {
    const packed = packPyramidLanes([piece('am', 9, 11), piece('am', 10, 12)]);
    expect(packed.map((p) => p.lane)).toEqual([0, 1]);
    expect(packed.map((p) => p.laneCount)).toEqual([2, 2]);
  });

  it('reuses a lane for events that only touch', () => {
    const packed = packPyramidLanes([piece('am', 8, 9), piece('am', 9, 10)]);
    expect(packed.map((p) => p.lane)).toEqual([0, 0]);
    expect(packed.map((p) => p.laneCount)).toEqual([1, 1]);
  });

  it('counts lanes per overlap cluster, not per day', () => {
    // Three concurrent at 9–11, one alone at 4. The loner keeps the full width.
    const packed = packPyramidLanes([
      piece('am', 4, 5),
      piece('am', 9, 11),
      piece('am', 9, 10),
      piece('am', 10, 11),
    ]);
    expect(packed[0]).toMatchObject({ lane: 0, laneCount: 1 });
    expect(packed[1]!.laneCount).toBe(2);
    expect(packed[2]!.laneCount).toBe(2);
    expect(packed[3]!.laneCount).toBe(2);
    // The two that do not overlap each other share a lane; the straddler moves over.
    expect(packed[2]!.lane).not.toBe(packed[1]!.lane);
    expect(packed[3]!.lane).not.toBe(packed[1]!.lane);
  });

  it('packs the two halves independently', () => {
    const packed = packPyramidLanes([piece('am', 9, 11), piece('pm', 9, 11), piece('pm', 10, 12)]);
    expect(packed[0]).toMatchObject({ lane: 0, laneCount: 1 });
    expect(packed[1]).toMatchObject({ lane: 0, laneCount: 2 });
    expect(packed[2]).toMatchObject({ lane: 1, laneCount: 2 });
  });

  it('treats a missing side as AM and preserves input order', () => {
    const packed = packPyramidLanes([
      { startRow: 2, endRow: 4 },
      { side: 'am' as const, startRow: 3, endRow: 5 },
    ]);
    expect(packed.map((p) => p.startRow)).toEqual([2, 3]);
    expect(packed.map((p) => p.lane)).toEqual([0, 1]);
  });

  it('gives every event of a real day a lane inside its lane count', () => {
    const pieces = [
      ...eventPyramidPieces(11, 2), // straddles noon → one piece per half
      ...eventPyramidPieces(11.5, 1),
      ...eventPyramidPieces(23, 2), // clipped at midnight
    ];
    for (const p of packPyramidLanes(pieces)) {
      expect(p.lane).toBeGreaterThanOrEqual(0);
      expect(p.lane).toBeLessThan(p.laneCount);
    }
  });
});

describe('sundialBandsFromEvents past midnight', () => {
  const sunday = new Date(2026, 10, 1);
  const ev = { id: 'late', date: '2026-11-02', startTime: 22, duration: 4, color: '#123456' };
  it('paints the hours after midnight on the next face, not the same morning', () => {
    const bands = sundialBandsFromEvents([ev], sunday);
    expect(bands.map((b) => [b.dayIndex, b.side, b.startFrac, b.endFrac])).toEqual([
      [1, 'pm', 0, 2 / 12],
      [2, 'am', 0, 2 / 12],
    ]);
  });
  it('lets Saturday night spill onto next week only, and the day before the week onto Sunday', () => {
    const sat = sundialBandsFromEvents([{ ...ev, date: '2026-11-07' }], sunday);
    expect(sat.map((b) => b.dayIndex)).toEqual([6]);
    const before = sundialBandsFromEvents([{ ...ev, date: '2026-10-31' }], sunday);
    expect(before.map((b) => [b.dayIndex, b.side])).toEqual([[0, 'am']]);
  });
});
