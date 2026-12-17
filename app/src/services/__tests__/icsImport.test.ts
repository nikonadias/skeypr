import type { CalendarEvent } from '@/lib/types';

import {
  duplicateFeedIds,
  duplicateImportIds,
  eventsOfFeed,
  feedEventPrefix,
  fetchICS,
  importEventsFromICS,
  MAX_DESCRIPTION_CHARS,
  MAX_EVENTS_PER_FEED,
  MAX_FEED_BYTES,
  MAX_TITLE_CHARS,
} from '../icsImport';

const NOW = new Date(2026, 5, 1, 12, 0, 0);
const SINCE = new Date(2026, 4, 1);
const URL_A = 'https://canvas.example.edu/feeds/calendars/user_abc.ics';
const PREFIX = feedEventPrefix(URL_A);

const cal = (...bodies: string[][]) =>
  ['BEGIN:VCALENDAR', ...bodies.flatMap((b) => ['BEGIN:VEVENT', ...b, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');

/** Runs an import against an in-memory calendar, as the context does. */
function harness(initial: CalendarEvent[] = []) {
  let events = [...initial];
  let n = 0;
  const run = (ics: string, over: { feed?: boolean } = { feed: true }) =>
    importEventsFromICS({
      ics,
      color: '#123456',
      existing: events,
      addEvent: (e) => {
        const made = { ...e, id: `id_${++n}` } as CalendarEvent;
        events.push(made);
        return made;
      },
      updateEvent: (id, up) => {
        events = events.map((e) => (e.id === id ? { ...e, ...up } : e));
      },
      deleteEvent: (id) => {
        events = events.filter((e) => e.id !== id);
      },
      ...(over.feed ? { feedPrefix: PREFIX } : {}),
      since: SINCE,
      now: NOW,
    });
  return { run, get events() { return events; } };
}

const dates = (events: CalendarEvent[]) => events.map((e) => e.date).sort();

describe('recurrence', () => {
  it('expands a weekly series with COUNT and EXDATE', () => {
    const h = harness();
    h.run(cal(['UID:w', 'SUMMARY:Class', 'DTSTART:20260601T140000', 'DTEND:20260601T150000', 'RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE:20260608T140000']));
    expect(dates(h.events)).toEqual(['2026-06-01', '2026-06-15', '2026-06-22']);
    expect(h.events.every((e) => e.startTime === 14 && e.duration === 1)).toBe(true);
  });

  it('keeps a series whose first date is older than the window, which used to vanish', () => {
    const h = harness();
    h.run(cal(['UID:old', 'SUMMARY:Standup', 'DTSTART:20200106T090000', 'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20260615T235959Z']));
    expect(dates(h.events)).toEqual(['2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25', '2026-06-01', '2026-06-08', '2026-06-15']);
  });

  it('honours interval, BYDAY ordinals and month ends', () => {
    const h = harness();
    h.run(
      cal(
        ['UID:a', 'SUMMARY:Biweekly', 'DTSTART;VALUE=DATE:20260601', 'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3'],
        ['UID:b', 'SUMMARY:Second tuesday', 'DTSTART:20260609T100000', 'RRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=2'],
        ['UID:c', 'SUMMARY:Month end', 'DTSTART:20260630T100000', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=2'],
      ),
    );
    const of = (t: string) => dates(h.events.filter((e) => e.title === t));
    expect(of('Biweekly')).toEqual(['2026-06-01', '2026-06-15', '2026-06-29']);
    expect(of('Second tuesday')).toEqual(['2026-06-09', '2026-07-14']);
    expect(of('Month end')).toEqual(['2026-06-30', '2026-07-31']);
  });

  it('applies a RECURRENCE-ID override to that one occurrence', () => {
    const h = harness();
    h.run(
      cal(
        ['UID:s', 'SUMMARY:Class', 'DTSTART:20260601T090000', 'RRULE:FREQ=WEEKLY;COUNT=3'],
        ['UID:s', 'RECURRENCE-ID:20260608T090000', 'SUMMARY:Class moved', 'DTSTART:20260609T110000'],
      ),
    );
    expect(dates(h.events)).toEqual(['2026-06-01', '2026-06-09', '2026-06-15']);
    expect(h.events.find((e) => e.date === '2026-06-09')?.title).toBe('Class moved');
  });

  it('drops a cancelled instance and a cancelled event', () => {
    const h = harness();
    h.run(
      cal(
        ['UID:s', 'SUMMARY:Class', 'DTSTART:20260601T090000', 'RRULE:FREQ=WEEKLY;COUNT=2'],
        ['UID:s', 'RECURRENCE-ID:20260608T090000', 'STATUS:CANCELLED', 'SUMMARY:Class', 'DTSTART:20260608T090000'],
        ['UID:gone', 'SUMMARY:Off', 'STATUS:CANCELLED', 'DTSTART:20260610T090000'],
      ),
    );
    expect(dates(h.events)).toEqual(['2026-06-01']);
  });

  it('imports the first date for a rule it cannot expand', () => {
    const h = harness();
    h.run(cal(['UID:x', 'SUMMARY:Last weekday', 'DTSTART:20260630T090000', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1']));
    expect(dates(h.events)).toEqual(['2026-06-30']);
  });
});

describe('time zones', () => {
  it('converts TZID to the same instant as the equivalent UTC time, across daylight saving', () => {
    const h = harness();
    h.run(
      cal(
        ['UID:ny', 'SUMMARY:Summer', 'DTSTART;TZID=America/New_York:20260610T090000'],
        ['UID:utc', 'SUMMARY:Summer utc', 'DTSTART:20260610T130000Z'],
        ['UID:ny2', 'SUMMARY:Winter', 'DTSTART;TZID=America/New_York:20261210T090000'],
        ['UID:utc2', 'SUMMARY:Winter utc', 'DTSTART:20261210T140000Z'],
      ),
    );
    const at = (t: string) => h.events.find((e) => e.title === t)!;
    expect(at('Summer').startTime).toBe(at('Summer utc').startTime);
    expect(at('Summer').date).toBe(at('Summer utc').date);
    expect(at('Winter').startTime).toBe(at('Winter utc').startTime);
  });

  it('reads a Windows zone name and keeps the clock time for an unknown one', () => {
    const h = harness();
    h.run(
      cal(
        ['UID:w', 'SUMMARY:Outlook', 'DTSTART;TZID="Eastern Standard Time":20260610T090000'],
        ['UID:w2', 'SUMMARY:Outlook utc', 'DTSTART:20260610T130000Z'],
        ['UID:u', 'SUMMARY:Unknown', 'DTSTART;TZID=Custom Zone 1:20260610T090000'],
      ),
    );
    const at = (t: string) => h.events.find((e) => e.title === t)!;
    expect(at('Outlook').startTime).toBe(at('Outlook utc').startTime);
    expect(at('Unknown').startTime).toBe(9);
  });

  it('matches EXDATE by instant when it names another zone', () => {
    const h = harness();
    h.run(cal(['UID:s', 'SUMMARY:C', 'DTSTART;TZID=America/New_York:20260601T090000', 'RRULE:FREQ=DAILY;COUNT=2', 'EXDATE:20260602T130000Z']));
    expect(h.events).toHaveLength(1);
  });
});

describe('reconciling a feed', () => {
  const v1 = cal(['UID:hw', 'SUMMARY:Essay', 'DTSTART:20260610T235900'], ['UID:quiz', 'SUMMARY:Quiz', 'DTSTART:20260611T100000']);

  it('moves a due date that changed in the feed and reports the alarm to move', () => {
    const h = harness();
    h.run(v1);
    const essay = h.events.find((e) => e.title === 'Essay')!;
    h.events.find((e) => e.id === essay.id)!.notificationId = 'nid';
    const res = h.run(cal(['UID:hw', 'SUMMARY:Essay final', 'DTSTART:20260612T120000'], ['UID:quiz', 'SUMMARY:Quiz', 'DTSTART:20260611T100000']));
    const moved = h.events.find((e) => e.id === essay.id)!;
    expect(moved).toMatchObject({ title: 'Essay final', date: '2026-06-12', startTime: 12 });
    expect(res).toMatchObject({ added: 0, updated: 1, skipped: 1 });
    expect(res.moved?.map((e) => e.id)).toEqual([essay.id]);
    expect(res.moved?.[0]).toMatchObject({ date: '2026-06-12', notificationId: 'nid' });
  });

  it('removes what left the feed, but not past events or another feed', () => {
    const past: CalendarEvent = { id: 'p', title: 'Old', date: '2026-01-01', startTime: 9, duration: 1, color: '#000', source: 'import', externalId: `${PREFIX}old` };
    const foreign: CalendarEvent = { id: 'f', title: 'Theirs', date: '2026-06-20', startTime: 9, duration: 1, color: '#000', source: 'import', externalId: `${feedEventPrefix('https://b.example.com/x.ics')}t` };
    const h = harness([past, foreign]);
    h.run(v1);
    const res = h.run(cal(['UID:hw', 'SUMMARY:Essay', 'DTSTART:20260610T235900']));
    expect(res.removed).toBe(1);
    expect(h.events.map((e) => e.title).sort()).toEqual(['Essay', 'Old', 'Theirs']);
  });

  it('adopts an event imported under the bare UID instead of doubling it', () => {
    const legacy: CalendarEvent = { id: 'l', title: 'Essay', date: '2026-06-10', startTime: 23.98, duration: 1, color: '#000', source: 'import', externalId: 'hw' };
    const h = harness([legacy]);
    h.run(cal(['UID:hw', 'SUMMARY:Essay', 'DTSTART:20260611T090000']));
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ id: 'l', externalId: `${PREFIX}hw`, date: '2026-06-11' });
  });

  it('does not add a copy of a manual event in the same slot', () => {
    const manual: CalendarEvent = { id: 'm', title: 'Quiz', date: '2026-06-11', startTime: 10, duration: 1, color: '#000' };
    const h = harness([manual]);
    h.run(v1);
    expect(h.events.filter((e) => e.title === 'Quiz')).toHaveLength(1);
  });

  it('a second sync of the same feed changes nothing', () => {
    const h = harness();
    h.run(v1);
    const before = JSON.stringify(h.events);
    expect(h.run(v1)).toMatchObject({ added: 0, updated: 0, removed: 0, skipped: 2 });
    expect(JSON.stringify(h.events)).toBe(before);
  });

  it('a paste stays one off: no feed key, no deletes', () => {
    const h = harness();
    h.run(v1, {});
    h.run(cal(['UID:hw', 'SUMMARY:Essay', 'DTSTART:20260610T235900']), {});
    expect(h.events).toHaveLength(2);
    expect(h.events.map((e) => e.externalId).sort()).toEqual(['hw', 'quiz']);
  });

  it('finds the events of a feed for removing them with it', () => {
    const h = harness();
    h.run(v1);
    expect(eventsOfFeed(h.events, `webcal://${URL_A.slice(8)}/`)).toHaveLength(2);
  });
});

describe('limits', () => {
  it('caps title and description', () => {
    const h = harness();
    h.run(cal(['UID:x', `SUMMARY:${'A'.repeat(300_000)}`, `DESCRIPTION:${'B'.repeat(9000)}`, 'DTSTART:20260610T090000']));
    expect(h.events[0].title).toHaveLength(MAX_TITLE_CHARS);
    expect(h.events[0].description).toHaveLength(MAX_DESCRIPTION_CHARS);
  });

  it('caps events per feed, keeps the soonest and removes nothing when capped', () => {
    const extra: CalendarEvent = { id: 'keep', title: 'Far', date: '2026-07-01', startTime: 1, duration: 1, color: '#000', source: 'import', externalId: `${PREFIX}gone` };
    const h = harness([extra]);
    const many: string[][] = [];
    for (let i = 0; i < MAX_EVENTS_PER_FEED + 5; i++) many.push([`UID:n${i}`, `SUMMARY:E${i}`, 'DTSTART:20260610T090000']);
    many.push(['UID:first', 'SUMMARY:Soonest', 'DTSTART:20260602T090000']);
    const res = h.run(cal(...many));
    expect(res.added).toBe(MAX_EVENTS_PER_FEED);
    expect(h.events.some((e) => e.title === 'Soonest')).toBe(true);
    expect(res.removed).toBe(0);
    expect(h.events.some((e) => e.id === 'keep')).toBe(true);
  });

  it('a daily series stops at the window', () => {
    const h = harness();
    h.run(cal(['UID:d', 'SUMMARY:Daily', 'DTSTART:20260601T090000', 'RRULE:FREQ=DAILY']));
    expect(h.events.length).toBeGreaterThan(360);
    expect(h.events.length).toBeLessThan(370);
  });
});

describe('fetchICS', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.useRealTimers();
  });
  const respond = (over: object) => {
    globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, ...over })) as never;
  };

  it('refuses a declared size over the limit without reading it', async () => {
    const text = jest.fn();
    respond({ headers: { get: () => String(MAX_FEED_BYTES + 1) }, text });
    await expect(fetchICS(URL_A)).rejects.toThrow('too large');
    expect(text).not.toHaveBeenCalled();
  });

  it('stops a stream at the limit when no size is declared', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const cancel = jest.fn(async () => undefined);
    const read = jest.fn(async () => ({ done: false, value: chunk }));
    respond({ body: { getReader: () => ({ read, cancel }) } });
    await expect(fetchICS(URL_A)).rejects.toThrow('too large');
    expect(read.mock.calls.length).toBeLessThanOrEqual(6);
    expect(cancel).toHaveBeenCalled();
  });

  it('times out a server that never answers', async () => {
    jest.useFakeTimers();
    globalThis.fetch = jest.fn(
      (_u: string, init: { signal: AbortSignal }) =>
        new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))),
    ) as never;
    const p = fetchICS(URL_A);
    const caught = expect(p).rejects.toThrow('too long');
    await jest.advanceTimersByTimeAsync(15_000);
    await caught;
  });

  it('refuses a cut off download, which would read as everything leaving the feed', async () => {
    respond({ text: async () => 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT' });
    await expect(fetchICS(URL_A)).rejects.toThrow('incomplete');
  });
});

describe('duplicates from a second install', () => {
  const ev = (id: string, externalId: string, title = 'Holiday'): CalendarEvent => ({ id, title, date: '2026-07-04', startTime: 9, duration: 1, color: '#000', source: 'import', externalId });

  it('keeps the lowest id whichever order they arrive in', () => {
    expect(duplicateImportIds([ev('b', `${PREFIX}h`), ev('a', `${PREFIX}h`)])).toEqual(['b']);
    expect(duplicateImportIds([ev('a', `${PREFIX}h`), ev('b', `${PREFIX}h`)])).toEqual(['b']);
  });

  it('drops a bare UID copy sitting on a keyed one', () => {
    expect(duplicateImportIds([ev('a', 'h'), ev('b', `${PREFIX}h`)])).toEqual(['a']);
  });

  it('leaves direct calendar connections to their own reconcile', () => {
    expect(duplicateImportIds([ev('a', 'gcal:c|1'), ev('b', 'gcal:c|1')])).toEqual([]);
  });

  it('collapses feed rows on one URL', () => {
    expect(duplicateFeedIds([{ id: 'z', url: URL_A }, { id: 'y', url: `${URL_A}/` }, { id: 'x', url: 'https://other.example.com/a.ics' }])).toEqual(['z']);
  });

  it('agrees on a feed key across webcal, slash and install', () => {
    expect(feedEventPrefix(`webcal://${URL_A.slice(8)}/`)).toBe(PREFIX);
    expect(PREFIX).not.toContain('canvas');
  });
});
