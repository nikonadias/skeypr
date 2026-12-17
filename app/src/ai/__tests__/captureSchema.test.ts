import {
  CAPTURE_JSON_SCHEMA,
  normalizeCloudItems,
  toRecurrence,
  type RawCloudItem,
} from '@/ai/captureSchema';

const NOW = new Date(2026, 7, 26, 14, 20, 0); // Tue 26 Aug 2026, 2:20pm local

describe('toRecurrence', () => {
  it('prefers a named cadence the scheduler can repeat natively', () => {
    expect(toRecurrence(1, 'days')).toEqual({ recurrence: 'daily' });
    expect(toRecurrence(1, 'weeks')).toEqual({ recurrence: 'weekly' });
    expect(toRecurrence(2, 'weeks')).toEqual({ recurrence: 'bi-weekly' });
    expect(toRecurrence(1, 'months')).toEqual({ recurrence: 'monthly' });
    expect(toRecurrence(3, 'months')).toEqual({ recurrence: 'quarterly' });
    expect(toRecurrence(1, 'years')).toEqual({ recurrence: 'yearly' });
  });

  it('falls to a custom interval for everything else', () => {
    expect(toRecurrence(5, 'minutes')).toEqual({
      recurrence: 'custom',
      customInterval: 5,
      customUnit: 'minutes',
    });
    expect(toRecurrence(2, 'hours')).toEqual({
      recurrence: 'custom',
      customInterval: 2,
      customUnit: 'hours',
    });
  });

  it('does not invent a cadence from a unit it cannot express', () => {
    expect(toRecurrence(1, 'fortnights')).toEqual({ recurrence: 'once' });
  });

  it('rounds and floors a nonsense interval rather than passing it through', () => {
    expect(toRecurrence(0.2, 'minutes').customInterval).toBe(1);
    expect(toRecurrence(4.6, 'minutes').customInterval).toBe(5);
  });
});

describe('normalizeCloudItems — the requests that used to fail', () => {
  it('"every 5 minutes for the rest of the day" survives the round trip', () => {
    const [item] = normalizeCloudItems(
      [
        {
          kind: 'reminder',
          title: 'alarm',
          date: '2026-08-26',
          time: '14:25',
          tone: 'alarm',
          recurrence: { every: 5, unit: 'minutes', until: '2026-08-26T23:59:00-04:00' },
        },
      ],
      NOW,
    );
    expect(item).toMatchObject({
      type: 'reminder',
      title: 'alarm',
      time: '14:25',
      recurrence: 'custom',
      customInterval: 5,
      customUnit: 'minutes',
      tone: 'alarm',
    });
    expect((item as { until?: string }).until).toBeTruthy();
  });

  it('a multi-weekday class becomes ONE item carrying all three days', () => {
    const [item] = normalizeCloudItems(
      [
        {
          kind: 'event',
          title: 'cs class',
          date: '2026-08-31',
          time: '10:00',
          durationHours: 1,
          recurrence: { every: 1, unit: 'weeks', weekdays: ['mon', 'wed', 'fri'] },
        },
      ],
      NOW,
    );
    expect(item).toMatchObject({ type: 'event', title: 'cs class', startTime: 10 });
    expect((item as { weekdays?: number[] }).weekdays).toEqual([1, 3, 5]);
  });

  it('a plain to-do becomes a task, not a journal note', () => {
    expect(normalizeCloudItems([{ kind: 'task', title: 'buy groceries' }], NOW)).toEqual([
      { type: 'task', title: 'buy groceries' },
    ]);
  });

  it('keeps a genuine note as a note', () => {
    expect(normalizeCloudItems([{ kind: 'note', title: 'felt good today' }], NOW)).toEqual([
      { type: 'ramble', content: 'felt good today' },
    ]);
  });
});

describe('normalizeCloudItems — untrusted input', () => {
  it('never emits an invalid date, whatever the model says', () => {
    const [item] = normalizeCloudItems(
      [{ kind: 'event', title: 'x', date: 'tomorrow', time: '25:99' }],
      NOW,
    );
    expect(item).toMatchObject({ type: 'event', date: '2026-08-26', startTime: 9 });
  });

  it('rejects a February 30th style impossible date by shape, not by luck', () => {
    const [item] = normalizeCloudItems([{ kind: 'reminder', title: 'x', date: '26-08-2026' }], NOW);
    expect((item as { date: string }).date).toBe('2026-08-26');
  });

  it('drops items with no title, and unknown kinds', () => {
    const raw: RawCloudItem[] = [
      { kind: 'event', title: '   ' },
      { kind: 'wormhole', title: 'nope' },
      { kind: 'reminder' },
    ];
    expect(normalizeCloudItems(raw, NOW)).toEqual([]);
  });

  it('survives a null/garbage payload without throwing', () => {
    expect(normalizeCloudItems([null as unknown as RawCloudItem], NOW)).toEqual([]);
    expect(normalizeCloudItems(undefined as unknown as RawCloudItem[], NOW)).toEqual([]);
  });

  it('ignores a weekday the model made up, keeping the real ones', () => {
    const [item] = normalizeCloudItems(
      [
        {
          kind: 'event',
          title: 'x',
          recurrence: { every: 1, unit: 'weeks', weekdays: ['mon', 'blursday', 'FRIDAY'] },
        },
      ],
      NOW,
    );
    expect((item as { weekdays?: number[] }).weekdays).toEqual([1, 5]);
  });

  it('drops an unparseable until rather than storing Invalid Date', () => {
    const [item] = normalizeCloudItems(
      [{ kind: 'reminder', title: 'x', recurrence: { every: 5, unit: 'minutes', until: 'later' } }],
      NOW,
    );
    expect((item as { until?: string }).until).toBeUndefined();
  });

  it('clamps a preposterous duration', () => {
    const [item] = normalizeCloudItems(
      [{ kind: 'event', title: 'x', durationHours: 900 }],
      NOW,
    );
    expect((item as { duration: number }).duration).toBe(24);
  });
});

describe('CAPTURE_JSON_SCHEMA', () => {
  it('is strict — a provider must not invent fields', () => {
    expect(CAPTURE_JSON_SCHEMA.additionalProperties).toBe(false);
    expect(CAPTURE_JSON_SCHEMA.properties.items.items.additionalProperties).toBe(false);
  });

  it('requires the two fields nothing can be built without', () => {
    expect(CAPTURE_JSON_SCHEMA.properties.items.items.required).toEqual(['kind', 'title']);
  });
});
