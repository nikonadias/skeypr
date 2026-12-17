/**
 * Who gets the cloud, and when — pinned as a matrix. The stub records every
 * call, so "no call" is asserted, not assumed.
 */
import { classifyForAdd, classifyForVoice, toCaptureIntent, type PolicyContext } from '@/ai/classifyPolicy';
import { CloudPausedError, CloudQuotaError, CloudUnavailableError } from '@/ai/cloudCapture';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const NOW = new Date(2026, 8, 21, 10, 0, 0);
const ALARM = 'set an alarm every 5 minutes for the next hour';
const PLAIN = 'dentist tuesday 3pm';
const ODD = 'ping me every few minutes for the rest of the day';

function stub(items: unknown[] = [], opts: { throws?: Error; allowance?: object } = {}) {
  const calls: string[] = [];
  const fn = (async (text: string) => {
    calls.push(text);
    if (opts.throws) throw opts.throws;
    return { items: items as never[], ...(opts.allowance ? { allowance: opts.allowance } : {}) };
  }) as never;
  return { fn, calls };
}

const cloudEvent = { kind: 'event', title: 'Dentist', date: '2026-09-22', time: '15:00', durationHours: 1 };

function ctx(over: Partial<PolicyContext> & { classify: PolicyContext['classify'] }, consent = true): PolicyContext {
  return { token: 'tok', tier: 'free', remaining: 3, now: NOW, consent: async () => consent, ...over };
}

describe('signed out or AI off → parser only, nothing leaves the phone', () => {
  it('no token', async () => {
    const s = stub([cloudEvent]);
    const r = await classifyForAdd(ODD, ctx({ classify: s.fn, token: null, tier: 'plus' }));
    expect(s.calls).toEqual([]);
    expect(r.source).toBe('parser');
  });

  it('consent off, even on plus', async () => {
    const s = stub([cloudEvent]);
    const r = await classifyForAdd(ODD, ctx({ classify: s.fn, tier: 'plus' }, false));
    expect(s.calls).toEqual([]);
    expect(r.source).toBe('parser');
  });
});

describe('free', () => {
  it('asks the cloud first like plus, and the parser still wins when the cloud loses the interval', async () => {
    const s = stub([cloudEvent]);
    const r = await classifyForAdd(ALARM, ctx({ classify: s.fn }));
    expect(s.calls).toEqual([ALARM]);
    expect(r.items[0]).toMatchObject({ type: 'reminder', customInterval: 5 });
  });

  it('an out-of-depth phrase asks the cloud', async () => {
    const s = stub([{ kind: 'reminder', title: 'ping', date: '2026-09-21', time: '10:00', recurrence: { every: 3, unit: 'minutes', until: '2026-09-21T23:59:00' } }], {
      allowance: { tier: 'free', used: 1, limit: 3, remaining: 2, resetsAt: 1 },
    });
    const r = await classifyForAdd(ODD, ctx({ classify: s.fn }));
    expect(s.calls).toEqual([ODD]);
    expect(r.source).toBe('cloud');
    expect(r.allowance).toMatchObject({ remaining: 2 });
    expect(r.notice).toBeNull();
  });

  it('does not ask once the cache says nothing is left today', async () => {
    const s = stub([cloudEvent]);
    const r = await classifyForAdd(ODD, ctx({ classify: s.fn, remaining: 0 }));
    expect(s.calls).toEqual([]);
    expect(r.source).toBe('parser');
  });
});

describe('plus', () => {
  it('asks the cloud first, even for a phrase the parser handles', async () => {
    const s = stub([cloudEvent]);
    const r = await classifyForAdd(PLAIN, ctx({ classify: s.fn, tier: 'plus' }));
    expect(s.calls).toEqual([PLAIN]);
    expect(r.source).toBe('cloud');
    expect(r.items[0]).toMatchObject({ type: 'event', title: 'Dentist' });
  });

  it('an empty or note-only cloud answer keeps the parser result', async () => {
    const s = stub([{ kind: 'note', title: 'dentist tuesday 3pm' }]);
    const r = await classifyForAdd(PLAIN, ctx({ classify: s.fn, tier: 'plus' }));
    expect(r.source).toBe('parser');
    expect(r.items[0]).toMatchObject({ type: 'event', title: 'dentist' });
  });

  it('a cloud answer that dropped the repeat loses to the parser — measured live 2026-09-20', async () => {
    // Gemini returned "every 30 min for the rest of the day" as one reminder;
    // the parser had the interval and the bound.
    const s = stub([{ kind: 'reminder', title: 'Reminder', date: '2026-09-21', time: '12:37' }]);
    const r = await classifyForAdd('every 30 min for the rest of the day', ctx({ classify: s.fn, tier: 'plus' }));
    expect(s.calls).toHaveLength(1);
    expect(r.source).toBe('parser');
    expect(r.items[0]).toMatchObject({ type: 'reminder', customInterval: 30, customUnit: 'minutes', until: expect.any(String) });

    const weekdays = stub([{ kind: 'event', title: 'gym', date: '2026-09-21', time: '06:00', durationHours: 1 }]);
    const g = await classifyForAdd('gym mon wed fri 6am', ctx({ classify: weekdays.fn, tier: 'plus' }));
    expect(g.source).toBe('parser');
    expect(g.items[0]).toMatchObject({ type: 'event', weekdays: [1, 3, 5] });
  });

  it('a cloud answer that kept the repeat is used', async () => {
    const s = stub([{ kind: 'reminder', title: 'Alarm', date: '2026-09-21', time: '10:00', recurrence: { every: 5, unit: 'minutes', until: '2026-09-21T11:00:00' }, tone: 'alarm' }]);
    const r = await classifyForAdd(ALARM, ctx({ classify: s.fn, tier: 'plus' }));
    expect(r.source).toBe('cloud');
    expect(r.items[0]).toMatchObject({ type: 'reminder', customInterval: 5 });
  });

  it('voice applies the same guard', async () => {
    const s = stub([{ kind: 'reminder', title: 'Alarm', date: '2026-09-21', time: '12:07', tone: 'alarm' }]);
    const r = await classifyForVoice(ALARM, ctx({ classify: s.fn, tier: 'plus' }));
    expect(r.source).toBe('parser');
    expect(r.items).toMatchObject({ kind: 'reminder', customInterval: 5, customUnit: 'minutes' });
  });
});

describe('what the user is told when the cloud says no', () => {
  it('quota: parser result plus a quota notice carrying the allowance', async () => {
    const s = stub([], { throws: new CloudQuotaError('spent', { tier: 'free', used: 3, limit: 3, remaining: 0, resetsAt: 9 }, true) });
    const r = await classifyForAdd(ODD, ctx({ classify: s.fn }));
    expect(r.source).toBe('parser');
    expect(r.notice).toEqual({ kind: 'quota', allowance: { tier: 'free', used: 3, limit: 3, remaining: 0, resetsAt: 9 }, upgradeable: true });
  });

  it('paused: parser result plus when it comes back', async () => {
    const s = stub([], { throws: new CloudPausedError('paused', 12345) });
    const r = await classifyForAdd(PLAIN, ctx({ classify: s.fn, tier: 'plus' }));
    expect(r.source).toBe('parser');
    expect(r.notice).toEqual({ kind: 'paused', resetsAt: 12345 });
  });

  it('offline or broken: parser result plus an offline notice', async () => {
    const s = stub([], { throws: new CloudUnavailableError('down') });
    const r = await classifyForAdd(PLAIN, ctx({ classify: s.fn, tier: 'plus' }));
    expect(r.source).toBe('parser');
    expect(r.notice).toEqual({ kind: 'offline' });
    expect(r.items[0]).toMatchObject({ type: 'event' });
  });
});

describe('voice', () => {
  it('takes the first actionable cloud item as the one intent', async () => {
    const s = stub([{ kind: 'note', title: 'hmm' }, cloudEvent]);
    const r = await classifyForVoice(PLAIN, ctx({ classify: s.fn, tier: 'plus' }));
    expect(r.source).toBe('cloud');
    expect(r.items).toMatchObject({ kind: 'event', title: 'Dentist', startTime: 15 });
  });

  it('falls back to the parser intent when the cloud has nothing actionable', async () => {
    const s = stub([{ kind: 'note', title: 'hmm' }]);
    const r = await classifyForVoice(PLAIN, ctx({ classify: s.fn, tier: 'plus' }));
    expect(r.source).toBe('parser');
    expect(r.items).toMatchObject({ kind: 'event', title: 'dentist' });
  });

  it('maps cloud items onto capture intents, dropping notes and contacts', () => {
    expect(toCaptureIntent({ type: 'ramble', content: 'x' })).toBeNull();
    expect(toCaptureIntent({ type: 'contact', name: 'Ana' })).toBeNull();
    expect(
      toCaptureIntent({ type: 'reminder', title: 'Alarm', date: '2026-09-21', time: '10:00', recurrence: 'custom', customInterval: 5, customUnit: 'minutes', until: 'u', tone: 'alarm' }),
    ).toEqual({ kind: 'reminder', title: 'Alarm', date: '2026-09-21', time: '10:00', recurrence: 'custom', customInterval: 5, customUnit: 'minutes', until: 'u', tone: 'alarm' });
    expect(toCaptureIntent({ type: 'task', title: 'buy milk' })).toMatchObject({ kind: 'task', title: 'buy milk' });
  });
});
