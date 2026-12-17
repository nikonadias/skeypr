import * as Haptics from 'expo-haptics';

import { __resetHapticsForTest, setHapticsEnabled } from '@/services/haptics';
import { startIntroHaptics } from '@/services/introHaptics';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: {
    Light: 'light',
    Medium: 'medium',
    Heavy: 'heavy',
    Soft: 'soft',
    Rigid: 'rigid',
  },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));

const impact = Haptics.impactAsync as jest.Mock;
const notify = Haptics.notificationAsync as jest.Mock;

/** A short stand-in track, so cases assert on beats they can name. */
const TRACK = [
  { t: 0.0, w: 'soft' },
  { t: 0.5, w: 'light' },
  { t: 1.0, w: 'medium' },
  { t: 2.0, w: 'heavy' },
  { t: 3.0, w: 'rigid' },
  { t: 4.0, w: 'success' },
] as const;

/** Drives a fake playhead, advancing it the way the poll interval samples it. */
function scrub() {
  let now = 0;
  const handle = startIntroHaptics(() => now, TRACK);
  return {
    handle,
    /** Put the playhead at `t` and let one poll happen. */
    to(t: number) {
      now = t;
      jest.advanceTimersByTime(50);
    },
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  __resetHapticsForTest();
  jest.clearAllMocks();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('the intro haptic score', () => {
  it('fires each event once, in order, as the film reaches it', () => {
    const s = scrub();
    // The opening event is at t=0 and plays on the first pass, not a tick late.
    expect(impact.mock.calls.map((c) => c[0])).toEqual(['soft']);

    s.to(0.5);
    s.to(1.0);
    s.to(2.0);
    expect(impact.mock.calls.map((c) => c[0])).toEqual(['soft', 'light', 'medium', 'heavy']);

    // Holding still replays nothing.
    s.to(2.0);
    s.to(2.0);
    expect(impact).toHaveBeenCalledTimes(4);
    s.handle.stop();
  });

  it('routes the success beat to a notification, not an impact', () => {
    const s = scrub();
    s.to(4.0);
    expect(notify).toHaveBeenCalledWith('success');
    expect(impact.mock.calls.map((c) => c[0])).not.toContain('success');
    s.handle.stop();
  });

  it('drops a backlog instead of machine-gunning it', () => {
    // The app was backgrounded at 0 and comes back at 3.4: three events are
    // now behind the playhead, all of them long past due.
    const s = scrub();
    impact.mockClear();
    s.to(3.4);
    expect(impact).not.toHaveBeenCalled();

    // ...but the next event still lands normally.
    s.to(4.0);
    expect(notify).toHaveBeenCalledTimes(1);
    s.handle.stop();
  });

  it('still plays an event a poll interval late — that is ordinary jitter', () => {
    const s = scrub();
    s.to(1.0);
    impact.mockClear();
    // The playhead lands 80ms past the t=2.0 beat: inside tolerance, so the
    // beat is played rather than discarded.
    s.to(2.08);
    expect(impact.mock.calls.map((c) => c[0])).toEqual(['heavy']);
    s.handle.stop();
  });

  it('still plays a tap the poll was too late to catch — the launch case', () => {
    // A cold launch hydrates thirty stored keys on this same thread, so the
    // first polls of a film land hundreds of milliseconds behind. The taps
    // they cross were being discarded as stale, and the film opened silent.
    const s = scrub();
    impact.mockClear();
    s.to(0.95); // one poll, 450ms after the 0.5 beat was due
    expect(impact.mock.calls.map((c) => c[0])).toEqual(['light']);
    s.handle.stop();
  });

  it('caps what one poll may fire, so a blocked thread does not buzz', () => {
    // A dense passage — five taps inside 250ms — crossed by a single late
    // poll. Firing all five into one instant is one shapeless buzz rather
    // than five taps, so only the most recent play.
    let now = 0;
    const dense = [
      { t: 0.1, w: 'soft' },
      { t: 0.15, w: 'light' },
      { t: 0.2, w: 'medium' },
      { t: 0.25, w: 'heavy' },
      { t: 0.3, w: 'rigid' },
    ] as const;
    const handle = startIntroHaptics(() => now, dense);
    impact.mockClear();
    now = 0.35;
    jest.advanceTimersByTime(50);
    expect(impact.mock.calls.map((c) => c[0])).toEqual(['heavy', 'rigid']);
    handle.stop();
  });

  it('re-points the cursor when the film restarts, so a replay is felt again', () => {
    const s = scrub();
    s.to(2.0);
    impact.mockClear();

    s.to(0.0); // seek back to the top
    s.to(0.5);
    s.to(1.0);
    expect(impact.mock.calls.map((c) => c[0])).toEqual(['soft', 'light', 'medium']);
    s.handle.stop();
  });

  it('goes silent while the video is paused', () => {
    const s = scrub();
    s.to(1.0);
    impact.mockClear();
    // currentTime stops advancing, so the score stops with it — no timer
    // bookkeeping needed on the pause path.
    for (let i = 0; i < 10; i++) s.to(1.0);
    expect(impact).not.toHaveBeenCalled();
    s.handle.stop();
  });

  it('honours the global haptics toggle, mid-film', async () => {
    const s = scrub();
    impact.mockClear();
    await setHapticsEnabled(false);
    s.to(0.5);
    s.to(1.0);
    expect(impact).not.toHaveBeenCalled();

    await setHapticsEnabled(true);
    s.to(2.0);
    expect(impact.mock.calls.map((c) => c[0])).toEqual(['heavy']);
    s.handle.stop();
  });

  it('stops for good once stopped, and tolerates a second stop', () => {
    const s = scrub();
    impact.mockClear();
    s.handle.stop();
    s.handle.stop();
    s.to(0.5);
    s.to(1.0);
    expect(impact).not.toHaveBeenCalled();
  });

  it('survives a player that throws once it is released', () => {
    const handle = startIntroHaptics(() => {
      throw new Error('player released');
    }, TRACK);
    expect(() => jest.advanceTimersByTime(500)).not.toThrow();
    expect(impact).not.toHaveBeenCalled();
    handle.stop();
  });

  it('ignores a player that has not reported a time yet', () => {
    const handle = startIntroHaptics(() => null, TRACK);
    jest.advanceTimersByTime(500);
    expect(impact).not.toHaveBeenCalled();
    handle.stop();
  });
});

describe('drawn shapes', () => {
  const SHAPED = [
    { t: 1.0, w: 'medium' as const },
    // A hard strike that decays — three control points, so it renders to a
    // burst rather than a single impact.
    {
      t: 2.0,
      w: 'rigid' as const,
      shape: {
        points: [
          { t: 0, i: 1 },
          { t: 0.12, i: 0.55 },
          { t: 0.3, i: 0.08 },
        ],
        curve: 'smooth' as const,
      },
    },
  ];

  function scrubShaped() {
    let now = 0;
    const handle = startIntroHaptics(() => now, SHAPED);
    return {
      handle,
      to(t: number) {
        now = t;
        jest.advanceTimersByTime(50);
      },
    };
  }

  it('plays a plain tap as one impact and a shaped tap as a burst', () => {
    const s = scrubShaped();
    s.to(1.0);
    expect(impact).toHaveBeenCalledTimes(1); // plain

    impact.mockClear();
    s.to(2.0);
    // The first impact of the shape lands on the tap's own time...
    expect(impact).toHaveBeenCalledTimes(1);
    expect(impact.mock.calls[0][0]).toBe('rigid');
    // ...and the rest follow as the curve falls away.
    jest.advanceTimersByTime(400);
    expect(impact.mock.calls.length).toBeGreaterThan(2);
    s.handle.stop();
  });

  it('gets lighter as the drawn curve falls', () => {
    const s = scrubShaped();
    s.to(2.0);
    jest.advanceTimersByTime(400);
    const order = impact.mock.calls.map((c) => c[0]);
    const rank = ['soft', 'light', 'medium', 'heavy', 'rigid'];
    // A decaying curve must not produce a rising sequence.
    expect(rank.indexOf(order[order.length - 1])).toBeLessThan(rank.indexOf(order[0]));
    s.handle.stop();
  });

  it('stopping the film cancels a burst still in flight', () => {
    const s = scrubShaped();
    s.to(2.0);
    const landed = impact.mock.calls.length;
    s.handle.stop();
    jest.advanceTimersByTime(600);
    expect(impact).toHaveBeenCalledTimes(landed);
  });

  it('silences the rest of a burst when haptics are switched off mid-shape', async () => {
    const s = scrubShaped();
    s.to(2.0);
    const landed = impact.mock.calls.length;
    await setHapticsEnabled(false);
    jest.advanceTimersByTime(600);
    expect(impact).toHaveBeenCalledTimes(landed);
    s.handle.stop();
  });

  it('ignores the weight of a shaped tap — the curve decides', () => {
    // `w` stays on the event so a shape can be removed again, but a shaped tap
    // must not ALSO fire it, or every burst would carry a stray extra impact.
    // The curve here never leaves the 'medium' band while `w` is 'rigid': if
    // the weight leaked through, a rigid would appear.
    let now = 0;
    const handle = startIntroHaptics(() => now, [
      {
        t: 1,
        w: 'rigid' as const,
        shape: { points: [{ t: 0, i: 0.5 }, { t: 0.2, i: 0.5 }], curve: 'linear' as const },
      },
    ]);
    now = 1;
    jest.advanceTimersByTime(50);
    jest.advanceTimersByTime(400);
    const styles = impact.mock.calls.map((c) => c[0]);
    expect(styles.length).toBeGreaterThan(1);
    expect(new Set(styles)).toEqual(new Set(['medium']));
    handle.stop();
  });
});
