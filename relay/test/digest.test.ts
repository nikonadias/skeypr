import { describe, expect, it } from 'vitest';
import {
  composeDigest,
  digestKindForHour,
  EXPO_PUSH_URL,
  runDigests,
  sendExpoPush,
  toExpoPushMessage,
  type AppSnapshot,
} from '../src/digest';
import { MemoryKV } from './helpers';

// Morning cron tick: 2026-07-03T07:00:00Z
const MORNING = Date.UTC(2026, 6, 3, 7, 0, 0);
// Evening cron tick: 2026-07-03T19:00:00Z
const EVENING = Date.UTC(2026, 6, 3, 19, 0, 0);

function snapshot(partial: Partial<AppSnapshot> = {}): AppSnapshot {
  return {
    account: 'acct-1',
    expoPushToken: 'ExponentPushToken[test]',
    capturedAt: MORNING,
    events: [],
    reminders: [],
    followUps: [],
    ...partial,
  };
}

describe('digestKindForHour', () => {
  it('maps cron hours to digest kinds', () => {
    expect(digestKindForHour(7)).toBe('morning');
    expect(digestKindForHour(11)).toBe('morning');
    expect(digestKindForHour(12)).toBe('evening');
    expect(digestKindForHour(19)).toBe('evening');
  });
});

describe('composeDigest — morning', () => {
  it('summarizes today only, ignoring other days', () => {
    const snap = snapshot({
      events: [
        { title: 'Standup', startsAt: MORNING + 2 * 3600_000 },
        { title: 'Demo', startsAt: MORNING + 6 * 3600_000 },
        { title: 'Next week thing', startsAt: MORNING + 7 * 24 * 3600_000 },
      ],
      reminders: [
        { title: 'Pay invoice', dueAt: MORNING + 3600_000 },
        { title: 'No due date' },
      ],
      followUps: [{ name: 'Alex R', dueAt: MORNING + 4 * 3600_000 }],
    });
    const digest = composeDigest(snap, 'morning', MORNING);
    expect(digest.kind).toBe('morning');
    expect(digest.title).toContain('morning');
    expect(digest.body).toContain('2 events: Standup, Demo');
    expect(digest.body).toContain('1 reminder due');
    expect(digest.body).toContain('1 follow-up: Alex R');
    expect(digest.data).toEqual({
      type: 'skeypr-digest',
      kind: 'morning',
      eventCount: 2,
      reminderCount: 1,
      followUpCount: 1,
    });
  });

  it('truncates long event lists with a +N marker', () => {
    const events = ['A', 'B', 'C', 'D', 'E'].map((title, i) => ({
      title,
      startsAt: MORNING + (i + 1) * 3600_000,
    }));
    const digest = composeDigest(snapshot({ events }), 'morning', MORNING);
    expect(digest.body).toContain('A, B, C +2 more');
  });

  it('handles an empty day', () => {
    const digest = composeDigest(snapshot(), 'morning', MORNING);
    expect(digest.body).toBe('Clear day. Nothing scheduled.');
    expect(digest.data.eventCount).toBe(0);
  });
});

describe('composeDigest — evening', () => {
  it('reports remaining events, open reminders, and tomorrow preview', () => {
    const snap = snapshot({
      events: [
        { title: 'Already happened', startsAt: MORNING + 3600_000 },
        { title: 'Dinner', startsAt: EVENING + 3600_000 },
        { title: 'Kickoff', startsAt: EVENING + 14 * 3600_000 }, // tomorrow 09:00Z
      ],
      reminders: [{ title: 'Send recap', dueAt: EVENING + 1800_000 }],
    });
    const digest = composeDigest(snap, 'evening', EVENING);
    expect(digest.kind).toBe('evening');
    expect(digest.body).toContain('1 event left today');
    expect(digest.body).toContain('1 reminder still due');
    expect(digest.body).toContain('Tomorrow: Kickoff');
  });

  it('handles an all-clear evening', () => {
    const digest = composeDigest(snapshot(), 'evening', EVENING);
    expect(digest.body).toBe('All clear. Tomorrow is open.');
  });
});

describe('delivery', () => {
  it('toExpoPushMessage shapes the exp.host payload', () => {
    const digest = composeDigest(snapshot(), 'morning', MORNING);
    const msg = toExpoPushMessage(digest, 'ExponentPushToken[abc]');
    expect(msg.to).toBe('ExponentPushToken[abc]');
    expect(msg.title).toBe(digest.title);
    expect(msg.body).toBe(digest.body);
    expect(msg.sound).toBe('default');
  });

  it('DRY_RUN skips the fetch entirely', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response('{}');
    }) as typeof fetch;
    const digest = composeDigest(snapshot(), 'morning', MORNING);
    const result = await sendExpoPush([toExpoPushMessage(digest, 'tok')], {
      dryRun: true,
      fetchImpl,
    });
    expect(result).toEqual({ sent: 0, dryRun: true });
    expect(called).toBe(false);
  });

  it('live mode POSTs the batch to exp.host', async () => {
    const calls: { url: string; body: unknown }[] = [];
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ data: [{ status: 'ok' }] }), { status: 200 });
    }) as typeof fetch;
    const digest = composeDigest(snapshot(), 'morning', MORNING);
    const result = await sendExpoPush([toExpoPushMessage(digest, 'tok')], {
      dryRun: false,
      fetchImpl,
    });
    expect(result).toEqual({ sent: 1, dryRun: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(EXPO_PUSH_URL);
    expect(Array.isArray(calls[0]!.body)).toBe(true);
  });

  it('runDigests reads snapshots from KV and skips accounts without a push token', async () => {
    const kv = new MemoryKV(() => MORNING);
    await kv.put('snapshot:acct-1', JSON.stringify(snapshot()));
    await kv.put('snapshot:acct-2', JSON.stringify(snapshot({ account: 'acct-2', expoPushToken: undefined })));
    await kv.put('unrelated:key', 'x');

    const sentBodies: unknown[] = [];
    const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body)));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const result = await runDigests(kv, 'morning', MORNING, { dryRun: false, fetchImpl });
    expect(result.sent).toBe(1);
    expect(sentBodies).toHaveLength(1);
  });
});
