import { heuristicClassifyMulti, parserGaveUp, parserOutOfDepth, type Detected } from '@/ai/classify';
import { classifyEntryWithCloud } from '@/ai/classifyCloud';
import { CloudQuotaError, CloudUnavailableError } from '@/ai/cloudCapture';


jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const NOW = new Date(2026, 7, 26, 14, 20, 0);

/** A cloud stub that records whether it was called at all. */
function stubCloud(items: unknown[], opts: { throws?: Error } = {}) {
  const calls: string[] = [];
  const fn = (async (text: string) => {
    calls.push(text);
    if (opts.throws) throw opts.throws;
    return { items: items as never[] };
  }) as never;
  return { fn, calls };
}

describe('parserGaveUp', () => {
  it('is true when nothing came back, or only journal notes', () => {
    expect(parserGaveUp([])).toBe(true);
    expect(parserGaveUp([{ type: 'ramble', content: 'x' }] as Detected[])).toBe(true);
  });

  it('is false as soon as one real item was found', () => {
    expect(
      parserGaveUp([
        { type: 'ramble', content: 'x' },
        { type: 'event', title: 'gym', date: '2026-08-26', startTime: 6, duration: 1 },
      ] as Detected[]),
    ).toBe(false);
  });
});

describe('classifyEntryWithCloud — the network is never the front door', () => {
  it('does NOT spend a call on a phrase the parser already handles', async () => {
    const cloud = stubCloud([{ kind: 'event', title: 'nope' }]);
    const result = await classifyEntryWithCloud('gym at 6', {
      token: 'tok',
      classify: cloud.fn,
      now: NOW,
    });
    expect(cloud.calls).toEqual([]);
    expect(result.source).toBe('parser');
    expect(result.items[0]).toMatchObject({ type: 'event', title: 'gym' });
  });

  it('does not call the cloud at all without a token', async () => {
    const cloud = stubCloud([{ kind: 'task', title: 'buy groceries' }]);
    const result = await classifyEntryWithCloud('buy groceries', { classify: cloud.fn, now: NOW });
    expect(cloud.calls).toEqual([]);
    expect(result.source).toBe('parser');
  });

  it('reaches for the cloud exactly when the parser gave up', async () => {
    // No cue word of any kind: the parser can only file this as a note.
    const cloud = stubCloud([{ kind: 'task', title: 'skeypr roadmap' }]);
    const result = await classifyEntryWithCloud('skeypr roadmap', {
      token: 'tok',
      classify: cloud.fn,
      now: NOW,
    });
    expect(cloud.calls).toEqual(['skeypr roadmap']);
    expect(result.source).toBe('cloud');
    expect(result.items).toEqual([{ type: 'task', title: 'skeypr roadmap' }]);
  });

  it('"buy groceries" is a task locally now, so it costs no cloud call', async () => {
    const cloud = stubCloud([{ kind: 'task', title: 'buy groceries' }]);
    const result = await classifyEntryWithCloud('buy groceries', { token: 'tok', classify: cloud.fn, now: NOW });
    expect(cloud.calls).toEqual([]);
    expect(result).toEqual({ source: 'parser', items: [{ type: 'task', title: 'buy groceries' }] });
  });

  it('the alarm series is the parser’s now — no cloud call is spent on it', async () => {
    const cloud = stubCloud([{ kind: 'note', title: 'should not be asked' }]);
    const result = await classifyEntryWithCloud('set an alarm every 5 minutes for the rest of the day', {
      token: 'tok',
      classify: cloud.fn,
      now: NOW,
    });
    expect(cloud.calls).toEqual([]);
    expect(result.source).toBe('parser');
    expect(result.items[0]).toMatchObject({
      type: 'reminder',
      title: 'Alarm',
      recurrence: 'custom',
      customInterval: 5,
      customUnit: 'minutes',
      tone: 'alarm',
    });
    const until = new Date((result.items[0] as { until: string }).until);
    expect(until.getHours()).toBe(23);
    expect(until.getMinutes()).toBe(59);
  });

  it('still reaches for the cloud when the phrase asked for an interval the parser could not size', async () => {
    const cloud = stubCloud([
      {
        kind: 'reminder',
        title: 'ping',
        date: '2026-08-26',
        time: '14:25',
        recurrence: { every: 3, unit: 'minutes', until: '2026-08-26T23:59:00-04:00' },
      },
    ]);
    const phrase = 'ping me every few minutes for the rest of the day';
    const result = await classifyEntryWithCloud(phrase, { token: 'tok', classify: cloud.fn, now: NOW });
    expect(cloud.calls).toEqual([phrase]);
    expect(result.source).toBe('cloud');
    expect(result.items[0]).toMatchObject({ type: 'reminder', customInterval: 3, customUnit: 'minutes' });
  });
});

describe('parserOutOfDepth — result-aware', () => {
  it('is satisfied once the parser delivers what the phrase asked for', () => {
    for (const phrase of [
      'set an alarm every 5 minutes for the next hour',
      'remind me every 10 minutes until 3pm',
      'alarm at 7am every weekday',
      'gym mon wed fri 6am',
    ]) {
      expect(parserOutOfDepth(phrase, heuristicClassifyMulti(phrase))).toBe(false);
    }
  });

  it('still fires when the asked-for construct is missing from the result', () => {
    const phrase = 'ping me every few minutes';
    expect(parserOutOfDepth(phrase, heuristicClassifyMulti(phrase))).toBe(true);
  });
});

describe('classifyEntryWithCloud — degrading', () => {
  // "work on skeypr" became a task once the typed path learned action verbs;
  // this one has no cue at all and still ends up as a note.
  const GAVE_UP = 'skeypr roadmap';

  it('falls back to the parser when the relay is unreachable', async () => {
    const cloud = stubCloud([], { throws: new CloudUnavailableError('network unreachable') });
    const result = await classifyEntryWithCloud(GAVE_UP, {
      token: 'tok',
      classify: cloud.fn,
      now: NOW,
    });
    expect(result.source).toBe('parser');
    expect(result.items[0]).toMatchObject({ type: 'ramble' });
  });

  it('reports a quota failure to the caller, and still returns something usable', async () => {
    let told = false;
    const cloud = stubCloud([], { throws: new CloudQuotaError('used up') });
    const result = await classifyEntryWithCloud(GAVE_UP, {
      token: 'tok',
      classify: cloud.fn,
      now: NOW,
      onQuotaExceeded: () => {
        told = true;
      },
    });
    expect(told).toBe(true);
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.source).toBe('parser');
  });

  it('keeps the local answer when the cloud is no better than a note', async () => {
    const cloud = stubCloud([{ kind: 'note', title: 'skeypr roadmap' }]);
    const result = await classifyEntryWithCloud(GAVE_UP, {
      token: 'tok',
      classify: cloud.fn,
      now: NOW,
    });
    expect(result.source).toBe('parser');
  });

  it('keeps the local answer when the cloud returns nothing at all', async () => {
    const cloud = stubCloud([]);
    const result = await classifyEntryWithCloud(GAVE_UP, {
      token: 'tok',
      classify: cloud.fn,
      now: NOW,
    });
    expect(result.source).toBe('parser');
  });

  it('an empty phrase never touches the network', async () => {
    const cloud = stubCloud([{ kind: 'task', title: 'x' }]);
    const result = await classifyEntryWithCloud('   ', { token: 'tok', classify: cloud.fn });
    expect(cloud.calls).toEqual([]);
    expect(result.items).toEqual([]);
  });
});

describe('parserOutOfDepth — a wrong answer must not block the cloud', () => {
  it.each([
    'set an alarm every 5 minutes for the rest of the day',
    'alarm every 30 minutes until 5pm',
    'remind me every hour to drink water',
    'cs class monday wednesday friday 10am',
    'team standup every weekday at 9:15',
    'gym mon and wed at 6',
  ])('recognises it cannot express: %s', (phrase) => {
    expect(parserOutOfDepth(phrase)).toBe(true);
  });

  it.each([
    'gym at 6',
    'lunch with mom tomorrow at noon',
    'pay rent every month on the 1st',
    'remind me to take my meds every day at 8',
    'dentist next tuesday 3pm',
  ])('stays out of the way for: %s', (phrase) => {
    expect(parserOutOfDepth(phrase)).toBe(false);
  });
});
