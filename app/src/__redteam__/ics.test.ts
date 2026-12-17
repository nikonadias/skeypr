/**
 * Red-team adversarial tests for src/services/icsImport.ts (calendar feed import).
 *
 * FAILING TESTS HERE ARE THE LOG OF REAL DEFECTS — do not "fix" the tests to
 * make them pass; fix the parser.
 *
 * Attack surface: folded lines, missing DTEND, VALUE=DATE vs DATE-TIME,
 * TZID/Z weirdness, boundary dates (Feb 30, year < 1000, month 13), RRULE,
 * duplicate UIDs, CRLF/LF, empty VCALENDAR, huge feeds, hostile unicode,
 * nested VALARM components, quoted property params containing ':'.
 */

import type { CalendarEvent } from '@/lib/types';
import { importEventsFromICS } from '../services/icsImport';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function cal(body: string, sep = '\r\n'): string {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//redteam//EN', body, 'END:VCALENDAR'].join(sep);
}

function vevent(lines: string[], sep = '\r\n'): string {
  return ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join(sep);
}

interface RunResult {
  res: { added: number; skipped: number; total: number };
  added: Omit<CalendarEvent, 'id'>[];
}

function runImport(ics: string, existing: CalendarEvent[] = [], since?: Date): RunResult {
  const added: Omit<CalendarEvent, 'id'>[] = [];
  const res = importEventsFromICS({
    ics,
    color: '#123456',
    existing,
    addEvent: (e) => {
      added.push(e);
      return { ...e, id: `id_${added.length}` } as CalendarEvent;
    },
    // Very early "since" so ancient/boundary dates are not filtered out by default.
    since: since ?? new Date(1000, 0, 1),
  });
  return { res, added };
}

// ---------------------------------------------------------------------------
// sanity baselines (should PASS — proving the harness itself works)
// ---------------------------------------------------------------------------

describe('baseline sanity', () => {
  test('simple timed event imports', () => {
    const { res, added } = runImport(
      cal(vevent(['UID:u1', 'SUMMARY:Standup', 'DTSTART:20260610T140000', 'DTEND:20260610T150000'])),
    );
    expect(res.added).toBe(1);
    expect(added[0].date).toBe('2026-06-10');
    expect(added[0].startTime).toBe(14);
    expect(added[0].duration).toBe(1);
  });

  test('LF-only feed parses identically to CRLF', () => {
    const body = vevent(['UID:u1', 'SUMMARY:X', 'DTSTART:20260610T140000'], '\n');
    const { res } = runImport(cal(body, '\n'));
    expect(res.added).toBe(1);
  });

  test('empty VCALENDAR yields zero counts without throwing', () => {
    const { res } = runImport(cal(''));
    expect(res).toEqual({ added: 0, skipped: 0, total: 0 });
  });

  test('missing DTEND defaults to 1h duration', () => {
    const { added } = runImport(cal(vevent(['UID:u1', 'SUMMARY:X', 'DTSTART:20260610T140000'])));
    expect(added[0].duration).toBe(1);
  });

  test('RRULE/COUNT lines do not corrupt the surrounding event', () => {
    const { res, added } = runImport(
      cal(
        vevent([
          'UID:u1',
          'SUMMARY:Weekly',
          'DTSTART:20260610T140000',
          'DTEND:20260610T150000',
          'RRULE:FREQ=WEEKLY;COUNT=10;BYDAY=MO,WE',
          'EXDATE:20260617T140000',
        ]),
      ),
    );
    expect(res.added).toBe(1);
    expect(added[0].title).toBe('Weekly');
    expect(added[0].startTime).toBe(14);
  });

  test('folded (CRLF+space) long line reassembles', () => {
    const ics = cal(
      'BEGIN:VEVENT\r\nUID:u1\r\nSUMMARY:Long tit\r\n le continues\r\nDTSTART:20260610T140000\r\nEND:VEVENT',
    );
    const { added } = runImport(ics);
    expect(added[0].title).toBe('Long title continues');
  });

  test('hostile unicode titles survive: RTL override, ZWJ emoji, zero-width', () => {
    const nasty = '‮gnitset‬ ​ ok \u{1F469}‍\u{1F469}‍\u{1F467}‍\u{1F466}';
    const { added } = runImport(cal(vevent(['UID:u1', `SUMMARY:${nasty}`, 'DTSTART:20260610T140000'])));
    expect(added[0].title).toBe(nasty);
  });

  test('100k-char SUMMARY does not hang or truncate', () => {
    const big = 'A'.repeat(100_000);
    const { added } = runImport(cal(vevent(['UID:u1', `SUMMARY:${big}`, 'DTSTART:20260610T140000'])));
    expect(added[0].title.length).toBe(100_000);
  });

  test('10k events parse in reasonable time', () => {
    const events: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      events.push(vevent([`UID:bulk${i}`, `SUMMARY:E${i}`, `DTSTART:20260610T${String(i % 24).padStart(2, '0')}0000`]));
    }
    const t0 = Date.now();
    const { res } = runImport(cal(events.join('\r\n')));
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(res.added).toBeGreaterThan(0);
  });

  test('re-import of same feed dedupes everything', () => {
    const ics = cal(vevent(['UID:u1', 'SUMMARY:X', 'DTSTART:20260610T140000']));
    const first = runImport(ics);
    const existing = first.added.map((e, i) => ({ ...e, id: `id_${i}` }) as CalendarEvent);
    const second = runImport(ics, existing);
    expect(second.res.added).toBe(0);
    expect(second.res.skipped).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// FINDING 1: VALUE=DATE-TIME is misread as VALUE=DATE (substring match)
// ---------------------------------------------------------------------------

describe('VALUE=DATE-TIME param', () => {
  test('explicit VALUE=DATE-TIME must stay a timed event, not become all-day 9am', () => {
    const { added } = runImport(
      cal(vevent(['UID:u1', 'SUMMARY:Timed', 'DTSTART;VALUE=DATE-TIME:20260610T160000'])),
    );
    expect(added).toHaveLength(1);
    // BUG: params.includes('VALUE=DATE') matches the substring of 'VALUE=DATE-TIME',
    // so the 16:00 start is thrown away and the event lands at the all-day 9:00 slot.
    expect(added[0].startTime).toBe(16);
  });

  test('VALUE=DATE-TIME on DTEND must not corrupt duration', () => {
    const { added } = runImport(
      cal(
        vevent([
          'UID:u1',
          'SUMMARY:Timed',
          'DTSTART:20260610T160000',
          'DTEND;VALUE=DATE-TIME:20260610T180000',
        ]),
      ),
    );
    // BUG: end parses as all-day (9:00 of that day) → end < start → duration falls back to 1.
    expect(added[0].duration).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// FINDING 2: nested VALARM properties overwrite the event's own properties
// ---------------------------------------------------------------------------

describe('nested VALARM component', () => {
  test('VALARM DESCRIPTION must not replace the event DESCRIPTION', () => {
    const { added } = runImport(
      cal(
        vevent([
          'UID:u1',
          'SUMMARY:Dentist',
          'DESCRIPTION:Bring insurance card',
          'DTSTART:20260610T140000',
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          'DESCRIPTION:Reminder',
          'TRIGGER:-PT15M',
          'END:VALARM',
        ]),
      ),
    );
    expect(added).toHaveLength(1);
    // BUG: the parser has no concept of sub-components; the alarm's
    // DESCRIPTION:Reminder clobbers the real event description.
    expect(added[0].description).toBe('Bring insurance card');
  });

  test('VALARM SUMMARY (EMAIL action) must not replace the event title', () => {
    const { added } = runImport(
      cal(
        vevent([
          'UID:u1',
          'SUMMARY:Board meeting',
          'DTSTART:20260610T140000',
          'BEGIN:VALARM',
          'ACTION:EMAIL',
          'SUMMARY:Alarm notification subject',
          'DESCRIPTION:body',
          'TRIGGER:-PT30M',
          'END:VALARM',
        ]),
      ),
    );
    expect(added[0].title).toBe('Board meeting');
  });
});

// ---------------------------------------------------------------------------
// FINDING 3: boundary years — Date(y<100) century remap and unpadded year keys
// ---------------------------------------------------------------------------

describe('boundary years', () => {
  test('year 0099 must not silently become 1999', () => {
    const { added } = runImport(
      cal(vevent(['UID:u1', 'SUMMARY:Ancient', 'DTSTART:00990315T120000'])),
      [],
      new Date(0),
    );
    // BUG: new Date(99, 2, 15) remaps years 0–99 to 1900–1999, so the event
    // lands on 1999-03-15. Either import faithfully as 0099 or reject.
    if (added.length > 0) {
      expect(added[0].date).not.toBe('1999-03-15');
    }
  });

  test('a year-0999 event must not leak past a 2026 `since` filter', () => {
    const { res, added } = runImport(
      cal(vevent(['UID:u1', 'SUMMARY:Medieval', 'DTSTART:09990401T120000'])),
      [],
      new Date(2026, 0, 1), // only import events on/after 2026-01-01
    );
    // BUG: localKey() does not pad the year, producing "999-04-01", and the
    // string compare "999-04-01" < "2026-01-01" is FALSE ("9" > "2"), so an
    // event a millennium in the past sails through the since filter with a
    // malformed date key that will never render on a yyyy-mm-dd calendar.
    expect(res.added).toBe(0);
    expect(added).toHaveLength(0);
  });

  test('year 9999 event keeps a sane date key', () => {
    const { added } = runImport(cal(vevent(['UID:u1', 'SUMMARY:Far', 'DTSTART:99991231T230000'])));
    expect(added[0]?.date).toBe('9999-12-31');
  });
});

// ---------------------------------------------------------------------------
// FINDING 4: impossible calendar dates silently roll over
// ---------------------------------------------------------------------------

describe('impossible dates', () => {
  test('Feb 30 must not silently become March 2', () => {
    const { added } = runImport(cal(vevent(['UID:u1', 'SUMMARY:Ghost', 'DTSTART:20270230T100000'])));
    // BUG: new Date(2027, 1, 30) rolls over. A malformed feed date is imported
    // onto a day the feed never mentioned. Reject or clamp — don't relocate.
    if (added.length > 0) {
      expect(added[0].date).not.toBe('2027-03-02');
    } else {
      expect(added).toHaveLength(0); // rejection is acceptable
    }
  });

  test('month 13 must not silently become January of next year', () => {
    const { added } = runImport(cal(vevent(['UID:u1', 'SUMMARY:Ghost', 'DTSTART:20261301T100000'])));
    if (added.length > 0) {
      expect(added[0].date).not.toBe('2027-01-01');
    }
  });
});

// ---------------------------------------------------------------------------
// FINDING 5: short events round to duration 0
// ---------------------------------------------------------------------------

describe('tiny durations', () => {
  test('a 7-minute event must not collapse to duration 0', () => {
    const { added } = runImport(
      cal(vevent(['UID:u1', 'SUMMARY:Quick sync', 'DTSTART:20260610T120000', 'DTEND:20260610T120700'])),
    );
    // BUG: Math.round(0.1167h * 4) / 4 === 0 → a zero-height, likely invisible event.
    expect(added[0].duration).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// FINDING 6: duplicate UIDs (recurrence overrides) are silently dropped
// ---------------------------------------------------------------------------

describe('duplicate UIDs with different bodies', () => {
  test('recurrence-override instances sharing a UID must not be dropped', () => {
    // This is exactly what Google/Apple feeds emit for "this event was moved":
    // the master VEVENT plus an override VEVENT with the same UID and a
    // RECURRENCE-ID. They are two distinct occurrences on different days.
    const { res, added } = runImport(
      cal(
        [
          vevent(['UID:shared@cal', 'SUMMARY:Class', 'DTSTART:20260610T090000', 'DTEND:20260610T100000']),
          vevent([
            'UID:shared@cal',
            'RECURRENCE-ID:20260617T090000',
            'SUMMARY:Class (moved)',
            'DTSTART:20260618T110000',
            'DTEND:20260618T120000',
          ]),
        ].join('\r\n'),
      ),
    );
    // BUG: seenUids dedupe keys on UID alone, so the moved instance vanishes.
    expect(res.added).toBe(2);
    expect(added.map((e) => e.date).sort()).toEqual(['2026-06-10', '2026-06-18']);
  });
});

// ---------------------------------------------------------------------------
// FINDING 7: TEXT unescaping order mangles backslash sequences
// ---------------------------------------------------------------------------

describe('TEXT unescaping', () => {
  test('escaped backslash before "n" (\\\\n on the wire → literal \\ + n) survives', () => {
    // ICS on-the-wire: DESCRIPTION:a\\nb  (a, backslash, backslash, n, b)
    // RFC 5545: "\\" is a literal backslash, so the decoded text is a\nb (a, \, n, b).
    const { added } = runImport(
      cal(vevent(['UID:u1', 'SUMMARY:X', 'DESCRIPTION:a\\\\nb', 'DTSTART:20260610T140000'])),
    );
    // BUG: unescape() replaces /\\n/ FIRST, eating the second backslash + n
    // and yielding "a\ b" instead of "a\nb".
    expect(added[0].description).toBe('a\\nb');
  });
});

// ---------------------------------------------------------------------------
// FINDING 8: all-day events become 24h blocks starting at 9am
// ---------------------------------------------------------------------------

describe('all-day events', () => {
  test('a one-day all-day event must not occupy 9:00 today through 9:00 tomorrow', () => {
    const { added } = runImport(
      cal(vevent(['UID:u1', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20260610', 'DTEND;VALUE=DATE:20260611'])),
    );
    expect(added).toHaveLength(1);
    expect(added[0].date).toBe('2026-06-10');
    // BUG: start parses as 09:00, exclusive DTEND as 09:00 next day → 24h
    // duration anchored at 9am, i.e. startTime+duration = 33 — the event
    // bleeds 9 hours into the following day on the calendar grid.
    expect(added[0].startTime + added[0].duration).toBeLessThanOrEqual(24);
  });
});

// ---------------------------------------------------------------------------
// FINDING 9: quoted property parameters containing ':' corrupt the value
// ---------------------------------------------------------------------------

describe('quoted params with colons', () => {
  test('SUMMARY;ALTREP="cid:..." must not bleed the param into the title', () => {
    // ALTREP with a URI value is straight out of RFC 5545's own examples.
    const { added } = runImport(
      cal(
        vevent([
          'UID:u1',
          'SUMMARY;ALTREP="cid:part1.0001@example.org":Project kickoff',
          'DTSTART:20260610T140000',
        ]),
      ),
    );
    // BUG: naive indexOf(':') splits inside the quoted param, so the title
    // becomes `part1.0001@example.org":Project kickoff`.
    expect(added[0].title).toBe('Project kickoff');
  });

  test('Outlook-style quoted TZID containing ":" on DTSTART still parses the right time', () => {
    const { added } = runImport(
      cal(
        vevent([
          'UID:u1',
          'SUMMARY:X',
          'DTSTART;TZID="(UTC-05:00) Eastern Time (US & Canada)":20260610T140000',
        ]),
      ),
    );
    expect(added).toHaveLength(1);
    expect(added[0].startTime).toBe(14);
  });
});

// ---------------------------------------------------------------------------
// FINDING 10: case-sensitive BEGIN/END silently drops conforming feeds
// ---------------------------------------------------------------------------

describe('case-insensitivity (RFC 5545 names are case-insensitive)', () => {
  test('lowercase begin:vevent must still import', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'begin:vevent',
      'UID:u1',
      'SUMMARY:X',
      'DTSTART:20260610T140000',
      'end:vevent',
      'END:VCALENDAR',
    ].join('\r\n');
    const { res } = runImport(ics);
    // BUG: exact-match 'BEGIN:VEVENT' comparison → whole feed imports 0 events, silently.
    expect(res.added).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// misc hostile shapes
// ---------------------------------------------------------------------------

describe('misc hostile shapes', () => {
  test('event spanning years keeps its start day and does not explode duration', () => {
    const { added } = runImport(
      cal(vevent(['UID:u1', 'SUMMARY:Odyssey', 'DTSTART:20261231T230000', 'DTEND:20281231T230000'])),
    );
    expect(added[0].date).toBe('2026-12-31');
    expect(added[0].duration).toBeLessThanOrEqual(24);
  });

  test('DESCRIPTION with embedded \\n escapes and HTML does not break parsing', () => {
    const { added } = runImport(
      cal(
        vevent([
          'UID:u1',
          'SUMMARY:X',
          'DESCRIPTION:line1\\nline2\\n<b>bold</b> & "quotes" <script>alert(1)</script>',
          'DTSTART:20260610T140000',
        ]),
      ),
    );
    expect(added[0].description).toContain('line1');
    expect(added[0].description).toContain('<script>alert(1)</script>'); // stored verbatim; renderer's problem
  });

  test('DTSTART with hour but no minutes (T14) does not misfile as an all-day event', () => {
    const { added } = runImport(cal(vevent(['UID:u1', 'SUMMARY:X', 'DTSTART:20260610T14'])));
    // Malformed per RFC — acceptable outcomes: reject, or best-effort 14:00.
    // Silently converting to a 9:00 all-day event misfiles the time.
    if (added.length > 0) {
      expect(added[0].startTime).toBe(14);
    } else {
      expect(added).toHaveLength(0);
    }
  });

  test('END:VEVENT without BEGIN and stray properties outside events do not throw', () => {
    const ics = ['BEGIN:VCALENDAR', 'END:VEVENT', 'SUMMARY:orphan', 'DTSTART:20260610T140000', 'END:VCALENDAR'].join(
      '\r\n',
    );
    expect(() => runImport(ics)).not.toThrow();
    expect(runImport(ics).res.total).toBe(0);
  });

  test('UTC Z-suffix start converts and keeps a sane local time', () => {
    const { added } = runImport(
      cal(vevent(['UID:u1', 'SUMMARY:X', 'DTSTART:20260610T120000Z', 'DTEND:20260610T130000Z'])),
    );
    expect(added).toHaveLength(1);
    expect(added[0].duration).toBe(1);
    const d = new Date(Date.UTC(2026, 5, 10, 12, 0, 0));
    expect(added[0].startTime).toBe(d.getHours() + d.getMinutes() / 60);
  });
});
