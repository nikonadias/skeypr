import { sundialBandsFromEvents, sundialDotsFromEvents } from '../elementBands';

const SUNDAY = new Date(2026, 10, 1);
const holiday = { id: 'h', date: '2026-11-11', startTime: 9, duration: 24, color: '#00FF00', allDay: true };
const oldImport = { id: 'o', date: '2026-11-03', startTime: 9, duration: 24, color: '#FF0000', source: 'import' };
const meeting = { id: 'm', date: '2026-11-03', startTime: 9, duration: 1, color: '#0000FF' };

describe('all-day events on the week wheel', () => {
  it('are dots on their day and never bands', () => {
    const events = [{ ...holiday, date: '2026-11-04' }, oldImport, meeting];
    expect(sundialBandsFromEvents(events, SUNDAY).map((b) => b.key.split('-')[1])).toEqual(['m']);
    expect(sundialDotsFromEvents(events, SUNDAY).map((l) => [l.dayIndex, l.color]).sort()).toEqual([
      [2, '#FF0000'],
      [3, '#00FF00'],
    ]);
  });

  it('skips other weeks and caps a day at four dots', () => {
    expect(sundialDotsFromEvents([holiday], SUNDAY)).toEqual([]);
    const five = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ ...holiday, id, date: '2026-11-02' }));
    const dots = sundialDotsFromEvents(five, SUNDAY);
    expect(dots).toHaveLength(4);
    expect(dots.map((l) => l.slot)).toEqual([0, 1, 2, 3]);
    expect(dots.every((l) => l.count === 4)).toBe(true);
  });
});
