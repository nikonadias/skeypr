import { DEFAULT_SLOTS, type HapticSlot } from '@/services/haptics';
import { sampleWave } from '@/services/hapticWave';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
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

// This project has no @types/node (see the standing src/__redteam__ errors),
// so `fs` comes in through jest and __dirname is declared locally. Declaring
// `require` here instead would shadow the real one and break Babel's
// jest.mock hoisting check.
declare const __dirname: string;

const { readFileSync } = jest.requireActual<{
  readFileSync: (p: string, enc: string) => string;
}>('fs');

const ROOT = `${__dirname}/../../..`;
const read = (rel: string): string => readFileSync(`${ROOT}/${rel}`, 'utf8');

/**
 * The week wheel shipped with no haptics at all — every other surface buzzed
 * and it silently did not. These read the source rather than the runtime
 * because the gap was never a broken function; it was a call that was never
 * written. A rendering test cannot catch a missing line.
 */
describe('the week wheel is wired for feel', () => {
  const week = read('src/screens/WeekView.tsx');

  it('buzzes when the wheel clicks round to another day', () => {
    // commitTurn lands the wheel on another face; it must ask for a feel as it commits.
    const body = week.slice(week.indexOf('const commitTurn'), week.indexOf('const changeWeek'));
    expect(body).toMatch(/rollFeedback\('tick'\)/);
  });

  it('buzzes, more heavily, when a whole week reels past', () => {
    const body = week.slice(week.indexOf('const changeWeek'), week.indexOf('const handleTap'));
    expect(body).toMatch(/rollFeedback\('swipe'\)/);
  });

  it('gives the week reel more weight than a single day step', () => {
    const spec = (s: HapticSlot) => DEFAULT_SLOTS.find((d) => d.slot === s)!;
    const peak = (s: HapticSlot) =>
      Math.max(...sampleWave(spec(s).wave, spec(s).sample).map((x) => x.i));
    // A bigger movement has to land harder, or the two read as the same thing.
    expect(peak('swipe')).toBeGreaterThan(peak('tick'));
  });
});

describe('the docked events / reminders bar is wired for feel', () => {
  const bar = read('src/components/RemindersBar.tsx');

  it('buzzes when an event or a reminder is opened', () => {
    // Two cards and the day view's compact "Next" items, all opening a detail
    // sheet: all press like a button.
    expect(bar.match(/tapFeedback\(\)/g) ?? []).toHaveLength(3);
  });

  it('marks completing a reminder differently from un-completing it', () => {
    const box = bar.slice(bar.indexOf('toggleComplete'), bar.indexOf('onResponderTerminationRequest'));
    // Finishing something earns the weightier feel...
    expect(box).toMatch(/rollFeedback\('complete'\)/);
    // ...and taking the tick back deliberately does not.
    expect(box).toMatch(/selectionFeedback\(\)/);
  });

  it('makes completing land harder than undoing it', () => {
    const spec = (s: HapticSlot) => DEFAULT_SLOTS.find((d) => d.slot === s)!;
    const peak = (s: HapticSlot) =>
      Math.max(...sampleWave(spec(s).wave, spec(s).sample).map((x) => x.i));
    expect(peak('complete')).toBeGreaterThan(peak('selection'));
  });
});

describe('every slot is real', () => {
  it('renders to at least one impact, so no slot is silently mute', () => {
    for (const spec of DEFAULT_SLOTS) {
      expect(sampleWave(spec.wave, spec.sample).length).toBeGreaterThan(0);
    }
  });

  it('names where each one fires, because the table is the only map of them', () => {
    for (const spec of DEFAULT_SLOTS) {
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.where.length).toBeGreaterThan(0);
    }
  });
});

describe('shaped taps prefer the real thing', () => {
  const runtime = read('src/services/introHaptics.ts');

  it('asks Core Haptics first and only then approximates', () => {
    const block = runtime.slice(runtime.indexOf('if (e.shape)'), runtime.indexOf('if (e.w ==='));
    // Continuous is attempted before the discrete sampler is reached.
    expect(block.indexOf('continuousNow')).toBeLessThan(block.indexOf('sampleWave'));
    expect(block).toMatch(/if \(handled\) return;/);
  });

  it('decides synchronously, so it never races both paths', () => {
    // playContinuous is async, but whether it WILL run is a hardware check.
    // Awaiting it would risk firing the discrete burst as well.
    const fn = runtime.slice(runtime.indexOf('function continuousNow'), runtime.indexOf('function fire('));
    expect(fn).toMatch(/if \(!continuousSupported\(\)\) return false;/);
    expect(fn).toMatch(/void playContinuous\(shape\);/);
    expect(fn).not.toMatch(/await/);
  });

  it('stops a continuous swell when the film stops', () => {
    expect(runtime).toMatch(/stopContinuous\(\)/);
  });
});

/**
 * Skip sits over a film being shown to someone, and dismissing it has no undo.
 * A hold is the point: a tap cannot trigger it by accident.
 */
describe('hold to skip', () => {
  const src = read('src/components/HoldToSkip.tsx');
  // The film itself is the overlay component; src/app/intro.tsx is only the
  // route that hosts it on replay launches.
  const intro = read('src/components/IntroVideo.tsx');

  it('is a hold, not a tap', () => {
    expect(src).toMatch(/Gesture\.LongPress\(\)/);
    expect(src).toMatch(/\.minDuration\(HOLD_MS\)/);
    // No onPress anywhere: a single tap must not be able to skip the film.
    expect(src).not.toMatch(/onPress=/);
    expect(intro).not.toMatch(/onPress=\{done\}/);
  });

  it('holds long enough to be deliberate, not so long it feels broken', () => {
    const ms = Number(/const HOLD_MS = (\d+)/.exec(src)![1]);
    expect(ms).toBeGreaterThanOrEqual(600);
    expect(ms).toBeLessThanOrEqual(1500);
  });

  it('fills a ring over exactly the hold duration', () => {
    // The ring is the whole affordance; if it and the gesture disagree it
    // either closes early or skips before it looks finished.
    expect(src).toMatch(/withTiming\(1, \{ duration: HOLD_MS \}\)/);
    expect(src).toMatch(/strokeDashoffset: C \* \(1 - progress\.value\)/);
  });

  it('unwinds when you let go, so an abandoned hold is visibly abandoned', () => {
    const fin = src.slice(src.indexOf('.onFinalize'), src.indexOf('const ring'));
    expect(fin).toMatch(/withTiming\(0/);
  });

  it('starts the ring at twelve o’clock', () => {
    expect(src).toMatch(/rotate\(-90 /);
  });

  it('sits bottom-right, clear of the home indicator', () => {
    expect(intro).toMatch(/right: 22/);
    expect(intro).toMatch(/bottom: Math\.max\(insets\.bottom/);
    // The old placement was a top offset; it must be gone, not just unused.
    expect(intro).not.toMatch(/SKIP_DROP/);
  });

  it('says what to do, because a ring that fills on hold is not discoverable', () => {
    expect(src).toMatch(/hint/);
    const t = read('src/lib/translations.ts');
    expect(t).toMatch(/'intro\.skipHold': 'hold to skip'/);
  });

  it('acknowledges the hold and strikes on completion, without competing with the score', () => {
    // Two events only. A crescendo under the finger would fight the film's own
    // haptic track, which is playing the whole time.
    expect(src).toMatch(/selectionFeedback\(\)/);
    expect(src).toMatch(/heavyFeedback\(\)/);
    expect(src).not.toMatch(/playContinuous/);
  });
});
