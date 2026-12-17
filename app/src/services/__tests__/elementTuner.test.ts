import type { Element } from '@/lib/types';
import type { Session } from '@/types/sessions';

import {
  applySuggestion,
  rangeMinutes,
  resizeRange,
  sessionsForElement,
  suggestAdjustments,
  suggestForElement,
} from '../elementTuner';

const NOW = new Date('2026-07-01T12:00:00.000Z');

let seq = 0;
function commuteSession(minutes: number, overrides: Partial<Session> = {}): Session {
  seq++;
  const startedAt = new Date(NOW.getTime() - seq * 24 * 60 * 60 * 1000).toISOString();
  return {
    id: `s${seq}`,
    kind: 'commute',
    label: 'Home → Campus',
    courseOrTag: 'commute',
    startedAt,
    endedAt: new Date(new Date(startedAt).getTime() + minutes * 60000).toISOString(),
    source: 'auto',
    linkedElementId: 'el_commute',
    ...overrides,
  };
}

const commuteElement: Element = {
  id: 'el_commute',
  color: '#696969',
  name: 'Commute',
  desc: 'Daily travel time.',
  schedules: [
    {
      id: 'sch1',
      activeDays: ['Mo', 'Tu', 'We', 'Th', 'Fr'],
      timeRanges: [
        { startTime: '08:00', endTime: '08:25' },
        { startTime: '17:00', endTime: '17:25' },
      ],
    },
  ],
};

beforeEach(() => {
  seq = 0;
});

describe('range helpers', () => {
  it('rangeMinutes handles plain and overnight ranges', () => {
    expect(rangeMinutes({ startTime: '08:00', endTime: '08:25' })).toBe(25);
    expect(rangeMinutes({ startTime: '22:00', endTime: '06:00' })).toBe(480);
  });

  it('resizeRange keeps the start and moves the end, wrapping midnight', () => {
    expect(resizeRange({ startTime: '08:00', endTime: '08:25' }, 40)).toEqual({
      startTime: '08:00',
      endTime: '08:40',
    });
    expect(resizeRange({ startTime: '23:30', endTime: '23:45' }, 60)).toEqual({
      startTime: '23:30',
      endTime: '00:30',
    });
  });
});

describe('sessionsForElement', () => {
  it('matches by linkedElementId, tag and label (case-insensitive)', () => {
    const linked = commuteSession(40);
    const tagged = commuteSession(40, { linkedElementId: undefined, courseOrTag: 'COMMUTE' });
    const labelled = commuteSession(40, {
      linkedElementId: undefined,
      courseOrTag: undefined,
      label: 'commute',
    });
    const unrelated = commuteSession(40, {
      linkedElementId: undefined,
      courseOrTag: 'essays',
      label: 'Essay',
    });
    const found = sessionsForElement(commuteElement, [linked, tagged, labelled, unrelated]);
    expect(found.map((s) => s.id)).toEqual([linked.id, tagged.id, labelled.id]);
  });
});

describe('suggestForElement', () => {
  it('suggests stretching a 25min block to the ~40min tracked median', () => {
    const sessions = [commuteSession(38), commuteSession(41), commuteSession(42)];
    const [s] = suggestForElement(commuteElement, sessions, { now: NOW });
    expect(s).toBeDefined();
    expect(s.trackedMedianMinutes).toBe(40); // 41 → 5-min grid
    expect(s.scheduledMinutes).toEqual([25, 25]);
    expect(s.suggestedTimeRanges).toEqual([
      { startTime: '08:00', endTime: '08:40' },
      { startTime: '17:00', endTime: '17:40' },
    ]);
    expect(s.message).toContain('40 min');
    expect(s.message).toContain('update schedule?');
  });

  it('stays silent under minSessions tracked sessions', () => {
    const sessions = [commuteSession(40), commuteSession(40)];
    expect(suggestForElement(commuteElement, sessions, { now: NOW })).toEqual([]);
  });

  it('stays silent when tracked reality matches the schedule (< minDelta)', () => {
    const sessions = [commuteSession(24), commuteSession(25), commuteSession(27)];
    expect(suggestForElement(commuteElement, sessions, { now: NOW })).toEqual([]);
  });

  it('ignores sessions outside the recency window', () => {
    const old = { ...commuteSession(40), startedAt: '2026-01-01T08:00:00.000Z', endedAt: '2026-01-01T08:40:00.000Z' };
    const sessions = [old, commuteSession(40), commuteSession(40)];
    expect(suggestForElement(commuteElement, sessions, { now: NOW })).toEqual([]);
  });

  it('ignores open sessions', () => {
    const open = commuteSession(40, { endedAt: undefined });
    const sessions = [open, commuteSession(40), commuteSession(40)];
    expect(suggestForElement(commuteElement, sessions, { now: NOW })).toEqual([]);
  });
});

describe('suggestAdjustments + applySuggestion', () => {
  it('scans all elements and applies immutably', () => {
    const other: Element = { id: 'el_gym', color: '#FFD700', name: 'Gym', desc: '', schedules: [] };
    const sessions = [commuteSession(40), commuteSession(40), commuteSession(40)];
    const suggestions = suggestAdjustments([other, commuteElement], sessions, { now: NOW });
    expect(suggestions).toHaveLength(1);

    const updated = applySuggestion(commuteElement, suggestions[0]);
    expect(updated).not.toBe(commuteElement);
    expect(updated.schedules![0].timeRanges).toEqual([
      { startTime: '08:00', endTime: '08:40' },
      { startTime: '17:00', endTime: '17:40' },
    ]);
    // original untouched
    expect(commuteElement.schedules![0].timeRanges[0].endTime).toBe('08:25');
    // wrong element is returned unchanged
    expect(applySuggestion(other, suggestions[0])).toBe(other);
  });

  it('applied suggestion resolves the drift (no repeat suggestion)', () => {
    const sessions = [commuteSession(40), commuteSession(40), commuteSession(40)];
    const [s] = suggestForElement(commuteElement, sessions, { now: NOW });
    const tuned = applySuggestion(commuteElement, s);
    expect(suggestForElement(tuned, sessions, { now: NOW })).toEqual([]);
  });
});
