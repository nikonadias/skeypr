/**
 * RED TEAM — state hydration + parse-defensive persistence.
 *
 * Attacks AsyncStorage-backed hydration in the state contexts
 * (Calendar/Reminders/Ramble/Habits/Sessions), the actionMeter defensive
 * parser, and recordingConsent persistence, with corrupt JSON shapes,
 * missing-field legacy blobs, hostile unicode, and concurrent call sequences.
 *
 * FAILING TESTS ARE THE LOG: each failure demonstrates a real defect in
 * current code (crash, data loss, clobber, or silently-wrong state).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import {
  loadMeterState,
  meterAction,
  normalizeMeterState,
  TRIAL_BUNDLE,
} from '@/services/actionMeter';
import {
  loadConsentAck,
  normalizeStoredAck,
  persistSessionConfirmation,
  persistUnderstood,
} from '@/services/recordingConsent';
import { CalendarProvider, useCalendar } from '@/state/CalendarContext';
import { HabitsProvider, useHabits } from '@/state/HabitsContext';
import { RambleProvider, useRamble } from '@/state/RambleContext';
import { RemindersProvider, useReminders } from '@/state/RemindersContext';
import { SessionsProvider, useSessions } from '@/state/SessionsContext';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('@/services/notifications', () => ({
  cancelNotification: jest.fn(async () => {}),
  scheduleReminderNotification: jest.fn(async () => null),
}));

jest.mock('@/services/location', () => ({
  processCommuteSample: jest.fn(async () => {}),
  consumePendingCommutes: jest.fn(async () => []),
  getSavedPlaces: jest.fn(async () => []),
}));

// ── harness ─────────────────────────────────────────────────────────────────

interface Mounted<T> {
  ctx: () => T;
  unmount: () => void;
}

/** Mount a provider with a probe consumer; flush hydration; return live ctx. */
async function mountProvider<T>(
  Provider: ComponentType<{ children: ReactNode }>,
  useHook: () => T,
): Promise<Mounted<T>> {
  const ref: { current: T | null } = { current: null };
  function Probe() {
    ref.current = useHook();
    return null;
  }
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    tree = create(createElement(Provider, null, createElement(Probe)));
  });
  // flush hydration microtasks + resulting re-renders/effects
  await act(async () => {});
  return {
    ctx: () => {
      if (ref.current === null) throw new Error('probe never rendered');
      return ref.current;
    },
    unmount: () => {
      act(() => tree?.unmount());
    },
  };
}

const HOSTILE_STRINGS = [
  '‮evil‬ rtl override',
  'zero​width‍﻿soup',
  '👩‍👩‍👧‍👧🏳️‍🌈'.repeat(50),
  '"; DROP TABLE events; --',
  '</script><script>alert(1)</script>',
  '{"__proto__":{"polluted":true}}',
  'a'.repeat(100_000),
];

beforeEach(async () => {
  await AsyncStorage.clear();
});

// ── CalendarContext hydration ───────────────────────────────────────────────

describe('CalendarContext hydration vs corrupt storage', () => {
  it('object-shaped skeypr_events blob still yields an events ARRAY', async () => {
    await AsyncStorage.setItem('skeypr_events', '{"pwned":1}');
    const m = await mountProvider(CalendarProvider, useCalendar);
    expect(m.ctx().ready).toBe(true);
    // Hydration casts JSON.parse blindly — a non-array blob becomes state.
    expect(Array.isArray(m.ctx().events)).toBe(true);
    m.unmount();
  });

  it('deleteEvent does not crash after a non-array events blob hydrates', async () => {
    await AsyncStorage.setItem('skeypr_events', '{"pwned":1}');
    const m = await mountProvider(CalendarProvider, useCalendar);
    expect(() => m.ctx().deleteEvent('nope')).not.toThrow();
    m.unmount();
  });

  it('hydration write-back must not clobber a concurrent external write (mirror-clobber)', async () => {
    // Simulate a slow cold-start read that snapshots storage BEFORE another
    // writer (widget / background handler / second provider mount) lands.
    // NOTE: AsyncStorage.getItem is already a jest.fn (the official mock), so
    // jest.spyOn would return the mock itself and mockRestore() would strip its
    // implementation for the rest of the file — swap implementations manually.
    const getItemMock = AsyncStorage.getItem as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    getItemMock.mockImplementation((key: string) => {
      const snapshot = realImpl(key); // value as of call time
      return gate.then(() => snapshot) as Promise<string | null>;
    });

    const mountedP = mountProvider(CalendarProvider, useCalendar); // hydration read pending
    // External writer lands while hydration is in flight.
    getItemMock.mockImplementation(realImpl);
    const external = [{ id: 'ext_1', title: 'do not lose me', date: '2026-07-17' }];
    await AsyncStorage.setItem('skeypr_events', JSON.stringify(external));

    release();
    const m = await mountedP;
    await act(async () => {});
    expect(m.ctx().ready).toBe(true);

    const stored = JSON.parse((await AsyncStorage.getItem('skeypr_events')) ?? 'null');
    // The provider's post-hydration mirror effect writes its stale snapshot
    // back over the external write — the event is gone.
    expect(stored).toEqual(external);
    m.unmount();
  });

  it('double-mount: second provider instance clobbers events added through the first (data loss on remount)', async () => {
    // Two live provider instances (StrictMode remount overlap, nested route
    // mounting the provider twice) each mirror their OWN state array to the
    // same key — last writer wins, silently discarding the other's events.
    const a = await mountProvider(CalendarProvider, useCalendar);
    const b = await mountProvider(CalendarProvider, useCalendar);
    act(() => {
      a.ctx().addEvent({ title: 'added via A', date: '2026-03-08' } as never);
    });
    await act(async () => {});
    act(() => {
      b.ctx().addEvent({ title: 'added via B', date: '2026-03-08' } as never);
    });
    await act(async () => {});
    a.unmount();
    b.unmount();

    // Fresh mount = what the user sees on next launch.
    const c = await mountProvider(CalendarProvider, useCalendar);
    const titles = c.ctx().events.map((e: { title: string }) => e.title);
    expect(titles).toContain('added via A'); // BUG: A's event was clobbered by B's mirror
    expect(titles).toContain('added via B');
    c.unmount();
  });

  it('round-trips hostile-unicode event titles intact (control — should pass)', async () => {
    const m = await mountProvider(CalendarProvider, useCalendar);
    for (const s of HOSTILE_STRINGS.slice(0, 5)) {
      act(() => {
        m.ctx().addEvent({ title: s, date: '2026-02-29' } as never);
      });
    }
    await act(async () => {});
    const stored = JSON.parse((await AsyncStorage.getItem('skeypr_events')) ?? '[]');
    expect(stored.map((e: { title: string }) => e.title)).toEqual(HOSTILE_STRINGS.slice(0, 5));
    m.unmount();
  });
});

// ── RemindersContext hydration ──────────────────────────────────────────────

describe('RemindersContext hydration vs corrupt storage', () => {
  it('string-shaped reminders blob must not explode into characters on addReminder', async () => {
    await AsyncStorage.setItem('skeypr_reminders', '"pwned"');
    const m = await mountProvider(RemindersProvider, useReminders);
    expect(m.ctx().ready).toBe(true);
    act(() => {
      m.ctx().addReminder({ title: 'real one', date: '2026-07-17', time: '10:00' } as never);
    });
    // BUG: [...'pwned', reminder] — the corrupt string spreads into 5 single
    // characters that then get PERSISTED as reminders.
    expect(m.ctx().reminders).toHaveLength(1);
    m.unmount();
  });

  it('legacy reminder without `completed` toggles sanely (control — should pass)', async () => {
    await AsyncStorage.setItem(
      'skeypr_reminders',
      JSON.stringify([{ id: 'old1', title: 'legacy', date: '2020-02-30', time: '25:99' }]),
    );
    const m = await mountProvider(RemindersProvider, useReminders);
    act(() => m.ctx().toggleComplete('old1'));
    expect(m.ctx().reminders[0].completed).toBe(true);
    m.unmount();
  });
});

// ── RambleContext hydration ─────────────────────────────────────────────────

describe('RambleContext hydration vs corrupt storage', () => {
  it('survives an object-shaped journal blob without crashing the render', async () => {
    await AsyncStorage.setItem('skeypr_journal', '{"pwned":1}');
    // BUG: computeDebriefDue does journal.length === 0 (undefined !== 0) then
    // journal[0].at → TypeError thrown DURING RENDER → whole tree crashes.
    const m = await mountProvider(RambleProvider, useRamble);
    expect(m.ctx().ready).toBe(true);
    m.unmount();
  });

  it('survives literal null journal blob without crashing the render', async () => {
    await AsyncStorage.setItem('skeypr_journal', 'null');
    const m = await mountProvider(RambleProvider, useRamble);
    expect(m.ctx().ready).toBe(true);
    m.unmount();
  });

  it('unparseable lastDebriefAt does not permanently suppress debriefDue', async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
    await AsyncStorage.setItem(
      'skeypr_journal',
      JSON.stringify([{ id: 'j1', at: eightDaysAgo, kind: 'note', content: 'old note' }]),
    );
    await AsyncStorage.setItem('skeypr_last_debrief', JSON.stringify('‮not a date'));
    const m = await mountProvider(RambleProvider, useRamble);
    // NaN date math makes `Date.now() - NaN >= WEEK_MS` false forever —
    // debrief silently never comes due again.
    expect(m.ctx().debriefDue).toBe(true);
    m.unmount();
  });

  it('legacy Goal without createdAt hydrates and updates (control — should pass)', async () => {
    await AsyncStorage.setItem('skeypr_goals', JSON.stringify([{ id: 'g1', text: 'old goal' }]));
    const m = await mountProvider(RambleProvider, useRamble);
    act(() => m.ctx().updateGoal('g1', { why: 'because' }));
    expect(m.ctx().goals[0].why).toBe('because');
    m.unmount();
  });
});

// ── HabitsContext hydration ─────────────────────────────────────────────────

describe('HabitsContext hydration vs corrupt storage', () => {
  it('legacy habit blob without `log` does not crash incrementToday', async () => {
    await AsyncStorage.setItem(
      'skeypr_habits',
      JSON.stringify([{ id: 'h_old', name: 'Old', color: '#fff', kind: 'manual', target: 3 }]),
    );
    const m = await mountProvider(HabitsProvider, useHabits);
    expect(m.ctx().ready).toBe(true);
    // BUG: (h.log[k] ?? 0) — h.log is undefined on the legacy blob → TypeError.
    expect(() => {
      act(() => m.ctx().incrementToday('h_old'));
    }).not.toThrow();
    m.unmount();
  });

  it('non-array habits blob still yields an array', async () => {
    await AsyncStorage.setItem('skeypr_habits', '{"pwned":true}');
    const m = await mountProvider(HabitsProvider, useHabits);
    expect(Array.isArray(m.ctx().habits)).toBe(true);
    m.unmount();
  });
});

// ── SessionsContext hydration ───────────────────────────────────────────────

describe('SessionsContext hydration vs corrupt storage', () => {
  it('literal null sessions blob still finishes hydration (ready flips true)', async () => {
    await AsyncStorage.setItem('skeypr_sessions', 'null');
    // BUG: load() returns null (raw "null" is truthy → JSON.parse → null),
    // trim(null) throws inside the hydration IIFE → unhandled rejection and
    // ready stays false forever — the sessions UI hangs on every launch.
    const m = await mountProvider(SessionsProvider, useSessions);
    expect(m.ctx().ready).toBe(true);
    m.unmount();
  });

  it('object-shaped sessions blob does not crash the render', async () => {
    await AsyncStorage.setItem('skeypr_sessions', '{"pwned":1}');
    // BUG: trim({}) passes it through ({}.length > 2000 is false) →
    // activeSession useMemo calls sessions.find → TypeError during render.
    const m = await mountProvider(SessionsProvider, useSessions);
    expect(m.ctx().ready).toBe(true);
    m.unmount();
  });

  it('caps a 100k-session stored array at MAX_SESSIONS (control — should pass)', async () => {
    const huge = Array.from({ length: 5000 }, (_, i) => ({
      id: `s${i}`,
      kind: 'study',
      label: `s${i}`,
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T01:00:00.000Z',
      source: 'manual',
    }));
    await AsyncStorage.setItem('skeypr_sessions', JSON.stringify(huge));
    const m = await mountProvider(SessionsProvider, useSessions);
    expect(m.ctx().sessions.length).toBeLessThanOrEqual(2000);
    m.unmount();
  });
});

// ── actionMeter defensive parsing + concurrency ─────────────────────────────

describe('actionMeter.normalizeMeterState fuzzing (controls — should pass)', () => {
  const NOW = new Date(2026, 6, 17);
  const garbage: unknown[] = [
    null,
    undefined,
    [],
    'string',
    42,
    { monthKey: 12, usedThisMonth: 'many', trialUsed: {} },
    { monthKey: '2026-07', usedThisMonth: Number.NaN, trialUsed: Number.POSITIVE_INFINITY },
    { monthKey: '2026-07', usedThisMonth: -5, trialUsed: -0 },
    { monthKey: '‮2026-07', usedThisMonth: 3.9, trialUsed: 1e308 },
    { monthKey: '0000-00', usedThisMonth: 1, trialUsed: 1 },
  ];
  it.each(garbage.map((g, i) => [i, g] as const))('garbage #%d → sane state', (_i, g) => {
    const s = normalizeMeterState(g, NOW);
    expect(s.monthKey).toMatch(/^\d{4}-\d{2}$/);
    expect(Number.isFinite(s.usedThisMonth)).toBe(true);
    expect(s.usedThisMonth).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(s.trialUsed)).toBe(true);
    expect(s.trialUsed).toBeGreaterThanOrEqual(0);
  });

  it('corrupt persisted blob falls back cleanly in loadMeterState', async () => {
    await AsyncStorage.setItem('skeypr_action_meter', '{"monthKey": not json');
    const s = await loadMeterState(NOW);
    expect(s.usedThisMonth).toBe(0);
  });
});

describe('actionMeter concurrency', () => {
  it('two concurrent meterAction calls must both be counted', async () => {
    await Promise.all([meterAction('free'), meterAction('free')]);
    const stored = JSON.parse((await AsyncStorage.getItem('skeypr_action_meter')) ?? 'null');
    // BUG: load→consume→save is not atomic; both calls load the same base
    // state and the second save clobbers the first — one paid/trial action
    // vanishes from the ledger (free tier gets >TRIAL_BUNDLE cloud calls).
    expect(stored.trialUsed).toBe(2);
  });

  it('ten concurrent pro actions all land in usedThisMonth', async () => {
    await Promise.all(Array.from({ length: 10 }, () => meterAction('pro')));
    const stored = JSON.parse((await AsyncStorage.getItem('skeypr_action_meter')) ?? 'null');
    expect(stored.usedThisMonth).toBe(10);
  });

  it('trial bundle cannot be exceeded sequentially (control — should pass)', async () => {
    for (let i = 0; i < TRIAL_BUNDLE; i++) await meterAction('free');
    await expect(meterAction('free')).rejects.toThrow('trial bundle');
  });
});

// ── recordingConsent persistence ────────────────────────────────────────────

describe('recordingConsent persistence', () => {
  it('normalizeStoredAck shrugs off hostile shapes (control — should pass)', () => {
    for (const raw of [null, [], 'x', 9, { understoodAt: 5, confirmations: 'no' }, { confirmations: [1, null, 'ok'] }]) {
      const a = normalizeStoredAck(raw);
      expect(a.confirmations.every((c) => typeof c === 'string')).toBe(true);
      expect(a.understoodAt === null || typeof a.understoodAt === 'string').toBe(true);
    }
  });

  it('concurrent understood + session confirmation both persist (compliance audit)', async () => {
    await Promise.all([persistUnderstood(), persistSessionConfirmation()]);
    const stored = normalizeStoredAck(
      JSON.parse((await AsyncStorage.getItem('skeypr_recording_consent')) ?? 'null'),
    );
    // BUG: read-modify-write race — whichever save lands last erases the
    // other acknowledgement from the audit record.
    expect(stored.understoodAt).not.toBeNull();
    expect(stored.confirmations).toHaveLength(1);
  });

  it('two concurrent session confirmations are both audited', async () => {
    await Promise.all([persistSessionConfirmation(), persistSessionConfirmation()]);
    const ack = await loadConsentAck();
    expect(ack.confirmations).toHaveLength(2);
  });
});
