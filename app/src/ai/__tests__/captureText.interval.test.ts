/**
 * The phrases that used to come out confidently wrong — "set an alarm every 5
 * minutes for the next hour" was ONE reminder at 09:00 titled with the whole
 * sentence — now run through the deterministic parser end to end. Every
 * expectation here is also a row in scripts/lib/capture-phrases.json, which the
 * audit script replays against the live relay.
 */

import {
  cleanTitle,
  heuristicCapture,
  parseInterval,
  parseTimeRange,
  parseUntil,
  parseWeekdaySet,
} from '../captureText';
import { heuristicClassify, heuristicClassifyMulti, parserOutOfDepth, type Detected } from '../classify';

// Freeze time: Monday 2026-09-21, 10:00 local.
const NOW = new Date(2026, 8, 21, 10, 0, 0);
const TODAY = '2026-09-21';

beforeAll(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  jest.setSystemTime(NOW);
});
afterAll(() => {
  jest.useRealTimers();
});

const local = (h: number, m = 0, dayOffset = 0) =>
  new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + dayOffset, h, m, 0, 0);

const reminder = (items: Detected[]) =>
  items.find((i) => i.type === 'reminder') as Extract<Detected, { type: 'reminder' }> | undefined;

describe('parseInterval', () => {
  it.each([
    ['every 5 minutes', 5, 'minutes'],
    ['every 30 min', 30, 'minutes'],
    ['every minute', 1, 'minutes'],
    ['every fifteen minutes', 15, 'minutes'],
    ['every 2 hours', 2, 'hours'],
    ['every hour', 1, 'hours'],
    ['hourly', 1, 'hours'],
    ['every other hour', 2, 'hours'],
    ['every half hour', 30, 'minutes'],
    ['cada 5 minutos', 5, 'minutes'],
    ['cada media hora', 30, 'minutes'],
    ['cada dos horas', 2, 'hours'],
  ])('%s → every %i %s', (text, every, unit) => {
    expect(parseInterval(text)).toEqual({ every, unit });
  });

  it('ignores named cadences and plain durations', () => {
    expect(parseInterval('every day at 8')).toBeNull();
    expect(parseInterval('study for 2 hours')).toBeNull();
    expect(parseInterval('every few minutes')).toBeNull();
  });
});

describe('parseUntil', () => {
  it('measures a span from the anchor', () => {
    expect(parseUntil('every 5 minutes for the next hour', NOW)?.until).toEqual(local(11));
    expect(parseUntil('for the next 2 hours', NOW)?.until).toEqual(local(12));
    expect(parseUntil('for 90 minutes', NOW)?.until).toEqual(local(11, 30));
    expect(parseUntil('for the next half hour', NOW)?.until).toEqual(local(10, 30));
    expect(parseUntil('durante la próxima hora', NOW)?.until).toEqual(local(11));
  });

  it('reads a clock bound relative to the anchor hour', () => {
    expect(parseUntil('until 3pm', NOW)?.until).toEqual(local(15));
    expect(parseUntil('until 3', NOW)?.until).toEqual(local(15));
    expect(parseUntil('until 11', NOW)?.until).toEqual(local(11));
    expect(parseUntil('till noon', NOW)?.until).toEqual(local(12));
    expect(parseUntil('until 17:30', NOW)?.until).toEqual(local(17, 30));
    expect(parseUntil('hasta las 3 de la tarde', NOW)?.until).toEqual(local(15));
  });

  it('rolls a bound that already passed to tomorrow', () => {
    expect(parseUntil('until 9am', NOW)?.until).toEqual(local(9, 0, 1));
  });

  it('knows the rest of the day', () => {
    expect(parseUntil('every 30 min for the rest of the day', NOW)?.until).toEqual(local(23, 59));
    expect(parseUntil('for the rest of the afternoon', NOW)?.until).toEqual(local(18));
    expect(parseUntil('el resto del día', NOW)?.until).toEqual(local(23, 59));
  });

  it('returns null when nothing bounds the repeat', () => {
    expect(parseUntil('every 2 hours', NOW)).toBeNull();
    expect(parseUntil('buy milk', NOW)).toBeNull();
  });
});

describe('parseWeekdaySet', () => {
  it.each([
    ['alarm at 7am every weekday', [1, 2, 3, 4, 5]],
    ['weekdays at 9', [1, 2, 3, 4, 5]],
    ['monday through friday', [1, 2, 3, 4, 5]],
    ['every weekend', [0, 6]],
    ['gym mon wed fri 6am', [1, 3, 5]],
    ['tuesdays and thursdays', [2, 4]],
    ['mon/wed/fri', [1, 3, 5]],
    ['lunes y jueves', [1, 4]],
  ])('%s → %j', (text, days) => {
    expect(parseWeekdaySet(text)).toEqual(days);
  });

  it('a single named day is not a set', () => {
    expect(parseWeekdaySet('dentist tuesday 3pm')).toBeNull();
    expect(parseWeekdaySet('call mom sunday')).toBeNull();
  });
});

describe('parseTimeRange', () => {
  it('reads a bare "from 9 to 5" as a working day', () => {
    expect(parseTimeRange('every 2 hours from 9 to 5')).toEqual({ start: 9, duration: 8 });
  });
  it('still reads meridiem ranges', () => {
    expect(parseTimeRange('meeting 3-5pm')).toEqual({ start: 15, duration: 2 });
  });
  it('a bare range needs "from" — "9 to 5" alone is not trusted', () => {
    expect(parseTimeRange('call 9 to 5')).toBeNull();
  });
});

describe('cleanTitle strips scheduling clauses', () => {
  it.each([
    'set an alarm every 5 minutes for the next hour',
    'remind me every 10 minutes until 3pm',
    'every 30 min for the rest of the day',
    'alarm at 7am every weekday',
    'every 2 hours from 9 to 5',
    'wake me up at 6:30am',
    'pon una alarma cada 5 minutos durante la próxima hora',
  ])('%s → nothing left', (text) => {
    expect(cleanTitle(text)).toBe('');
  });

  it('keeps the subject when there is one', () => {
    expect(cleanTitle('remind me to drink water every hour until 6pm')).toBe('drink water');
    expect(cleanTitle('gym mon wed fri 6am')).toBe('gym');
    expect(cleanTitle('lunch with sam tomorrow noon')).toBe('lunch with sam');
    expect(cleanTitle('dentist tuesday 3pm')).toBe('dentist');
  });
});

describe('heuristicClassify — the phrases that used to come out wrong', () => {
  it('"set an alarm every 5 minutes for the next hour" → 12 alarms starting now', () => {
    const items = heuristicClassify('set an alarm every 5 minutes for the next hour');
    expect(items).toHaveLength(1);
    const r = reminder(items)!;
    expect(r).toMatchObject({
      type: 'reminder',
      title: 'Alarm',
      tone: 'alarm',
      recurrence: 'custom',
      customInterval: 5,
      customUnit: 'minutes',
      date: TODAY,
      time: '10:00',
    });
    expect(new Date(r.until!)).toEqual(local(11));
    // 10:05 … 11:00 inclusive.
    expect((new Date(r.until!).getTime() - NOW.getTime()) / 60_000 / 5).toBe(12);
  });

  it('"remind me every 10 minutes until 3pm" starts now, not at three', () => {
    const r = reminder(heuristicClassify('remind me every 10 minutes until 3pm'))!;
    expect(r).toMatchObject({ title: 'Reminder', customInterval: 10, customUnit: 'minutes', date: TODAY, time: '10:00' });
    expect(new Date(r.until!)).toEqual(local(15));
    expect(r.tone).toBeUndefined();
  });

  it('"every 30 min for the rest of the day" ends at 23:59', () => {
    const r = reminder(heuristicClassify('every 30 min for the rest of the day'))!;
    expect(r).toMatchObject({ customInterval: 30, customUnit: 'minutes', date: TODAY });
    expect(new Date(r.until!)).toEqual(local(23, 59));
  });

  it('"alarm at 7am every weekday" is one weekly alarm on five days, starting tomorrow', () => {
    const items = heuristicClassify('alarm at 7am every weekday');
    expect(items).toHaveLength(1);
    expect(reminder(items)).toMatchObject({
      title: 'Alarm',
      tone: 'alarm',
      recurrence: 'weekly',
      weekdays: [1, 2, 3, 4, 5],
      time: '07:00',
      date: '2026-09-22', // Monday 07:00 has passed at 10:00
    });
  });

  it('"every 2 hours from 9 to 5" bounds the series with the range', () => {
    const r = reminder(heuristicClassify('every 2 hours from 9 to 5'))!;
    expect(r).toMatchObject({ customInterval: 2, customUnit: 'hours', date: TODAY, time: '09:00' });
    expect(new Date(r.until!)).toEqual(local(17));
    expect(heuristicClassify('every 2 hours from 9 to 5').some((i) => i.type === 'event')).toBe(false);
  });

  it('a sub-hourly cadence with no bound assumes the end of the day', () => {
    const r = reminder(heuristicClassify('remind me to stretch every 20 minutes'))!;
    expect(r.title).toBe('stretch');
    expect(new Date(r.until!)).toEqual(local(23, 59));
  });

  it('an hourly cadence with no bound stays open-ended', () => {
    const r = reminder(heuristicClassify('remind me to drink water every hour'))!;
    expect(r).toMatchObject({ title: 'drink water', customInterval: 1, customUnit: 'hours' });
    expect(r.until).toBeUndefined();
  });

  it('tasks: "buy groceries" and "study for calc exam" are to-dos, not notes', () => {
    expect(heuristicClassify('buy groceries')).toEqual([{ type: 'task', title: 'buy groceries' }]);
    expect(heuristicClassify('study for calc exam')).toEqual([{ type: 'task', title: 'study for calc exam' }]);
  });

  it('events still land: dentist, lunch', () => {
    expect(heuristicClassify('dentist tuesday 3pm')).toEqual([
      { type: 'event', title: 'dentist', date: '2026-09-22', startTime: 15, duration: 1 },
    ]);
    expect(heuristicClassify('lunch with sam tomorrow noon')).toEqual([
      { type: 'event', title: 'lunch with sam', date: '2026-09-22', startTime: 12, duration: 1.5 },
    ]);
  });

  it('"gym mon wed fri 6am" is one event carrying the weekday set', () => {
    const items = heuristicClassifyMulti('gym mon wed fri 6am');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      type: 'event',
      title: 'gym',
      startTime: 6,
      weekdays: [1, 3, 5],
      date: '2026-09-23', // Monday 06:00 has passed; Wednesday is next
    });
  });

  it('"gym mon and wed at 6" is not split into two items by the "and"', () => {
    const items = heuristicClassifyMulti('gym mon and wed at 6');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'event', title: 'gym', weekdays: [1, 3] });
  });

  it('Spanish: "pon una alarma cada 5 minutos durante la próxima hora"', () => {
    const r = reminder(heuristicClassify('pon una alarma cada 5 minutos durante la próxima hora'))!;
    expect(r).toMatchObject({ title: 'Alarma', tone: 'alarm', customInterval: 5, customUnit: 'minutes', time: '10:00' });
    expect(new Date(r.until!)).toEqual(local(11));
  });

  it('none of those phrases is out of depth any more', () => {
    for (const phrase of [
      'set an alarm every 5 minutes for the next hour',
      'remind me every 10 minutes until 3pm',
      'every 30 min for the rest of the day',
      'alarm at 7am every weekday',
      'every 2 hours from 9 to 5',
      'gym mon wed fri 6am',
    ]) {
      expect(parserOutOfDepth(phrase, heuristicClassifyMulti(phrase))).toBe(false);
    }
  });
});

describe('heuristicCapture (voice) agrees with the typed path', () => {
  it('the alarm phrase spoken is the same series, not a journal note', () => {
    const intent = heuristicCapture('set an alarm every 5 minutes for the next hour');
    expect(intent).toMatchObject({
      kind: 'reminder',
      title: 'Alarm',
      tone: 'alarm',
      recurrence: 'custom',
      customInterval: 5,
      customUnit: 'minutes',
      time: '10:00',
    });
    expect(new Date((intent as { until: string }).until)).toEqual(local(11));
  });

  it('"buy groceries" is a task both ways', () => {
    expect(heuristicCapture('buy groceries').kind).toBe('task');
  });

  it('"alarm at 7am every weekday" spoken is a weekday-set reminder', () => {
    expect(heuristicCapture('alarm at 7am every weekday')).toMatchObject({
      kind: 'reminder',
      recurrence: 'weekly',
      weekdays: [1, 2, 3, 4, 5],
      time: '07:00',
    });
  });

  it('"gym mon wed fri 6am" spoken is an event with the set', () => {
    expect(heuristicCapture('gym mon wed fri 6am')).toMatchObject({ kind: 'event', title: 'gym', weekdays: [1, 3, 5] });
  });
});
