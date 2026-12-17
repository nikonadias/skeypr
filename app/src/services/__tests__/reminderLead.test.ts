jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-notifications', () => ({ SchedulableTriggerInputTypes: { DATE: 'date', CALENDAR: 'calendar' } }));

import type { Reminder } from '@/lib/types';
import { alarmView, reminderLeadMinutes } from '@/services/notifications';

const rem = (over: Partial<Reminder>): Reminder => ({ id: 'r1', title: 'Dentist', date: '2026-11-20', startTime: '09:30', completed: false, ...over });

describe('a reminder alerts when its Notify setting says', () => {
  it('reads the lead from the setting', () => {
    expect(reminderLeadMinutes(rem({}))).toBe(0);
    expect(reminderLeadMinutes(rem({ notifications: [{ value: 0, unit: 'minutes' }] }))).toBe(0);
    expect(reminderLeadMinutes(rem({ notifications: [{ value: 10, unit: 'minutes' }] }))).toBe(10);
    expect(reminderLeadMinutes(rem({ notifications: [{ value: 1, unit: 'days' }] }))).toBe(1440);
  });
  it('leaves a reminder with no lead exactly as it is', () => {
    const r = rem({});
    expect(alarmView(r)).toBe(r);
  });
  it('moves the alarm earlier and says when the thing itself is', () => {
    const v = alarmView(rem({ notifications: [{ value: 1, unit: 'hours' }] }));
    expect(v).toMatchObject({ id: 'r1', date: '2026-11-20', startTime: '08:30', description: '9:30 AM' });
  });
  it('crosses midnight, taking the weekdays with it', () => {
    const v = alarmView(rem({ startTime: '00:05', notifications: [{ value: 10, unit: 'minutes' }], recurrence: { type: 'weekly', weekdays: [0, 3] } }));
    expect(v).toMatchObject({ date: '2026-11-19', startTime: '23:55' });
    expect(v.recurrence!.weekdays).toEqual([6, 2]);
  });
  it('never shifts twice, and leaves a within the day series alone', () => {
    const once = alarmView(rem({ notifications: [{ value: 1, unit: 'days' }] }));
    expect(alarmView(once)).toBe(once);
    expect(once.date).toBe('2026-11-19');
    const series = rem({ notifications: [{ value: 10, unit: 'minutes' }], recurrence: { type: 'custom', customInterval: 30, customUnit: 'minutes' } });
    expect(alarmView(series)).toBe(series);
  });
});
