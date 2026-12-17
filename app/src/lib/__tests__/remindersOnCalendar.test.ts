import { reminderIdOf, remindersAsEvents } from '@/lib/remindersOnCalendar';
import type { Reminder } from '@/lib/types';

const NOW = new Date(2026, 10, 18, 12);
const rem = (over: Partial<Reminder>): Reminder => ({ id: '1_2', title: 'Call Ana', date: '2026-11-18', startTime: '15:00', completed: false, ...over });

describe('reminders on the calendar', () => {
  it('draws a timed reminder as a short block at its time, in its category colour', () => {
    const [e] = remindersAsEvents([rem({ categoryId: 'c_work' })], [{ id: 'c_work', name: 'Work', color: '#006400' }], NOW);
    expect(e).toMatchObject({ title: 'Call Ana', date: '2026-11-18', startTime: 15, duration: 0.5, color: '#006400', allDay: false });
    expect(reminderIdOf(e!)).toBe('1_2');
  });
  it('uses the end time when there is one, and a whole day when there is no time', () => {
    expect(remindersAsEvents([rem({ endTime: '16:30' })], [], NOW)[0]!.duration).toBe(1.5);
    expect(remindersAsEvents([rem({ startTime: undefined })], [], NOW)[0]).toMatchObject({ allDay: true, duration: 24 });
  });
  it('puts a daily reminder on every day of its window and leaves out done ones and minute series', () => {
    const daily = remindersAsEvents([rem({ recurrence: { type: 'daily' } })], [], NOW);
    expect(daily).toHaveLength(121);
    expect(new Set(daily.map((e) => e.id)).size).toBe(121);
    expect(remindersAsEvents([rem({ completed: true })], [], NOW)).toHaveLength(0);
    expect(remindersAsEvents([rem({ recurrence: { type: 'custom', customInterval: 5, customUnit: 'minutes' } })], [], NOW)).toHaveLength(0);
  });
  it('says a real event is not a reminder', () => {
    expect(reminderIdOf({ id: 'ev1' })).toBeNull();
  });
});
