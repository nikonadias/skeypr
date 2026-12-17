// @ts-nocheck: a node test reading sources; the app's tsconfig carries no node types.
import fs from 'node:fs';
import path from 'node:path';

import { buildSnapshot } from '@/ai/snapshot';
import { translate } from '@/lib/translations';
import { featureOn } from '@/lib/releaseChannel';
import { healthEvents, oneOfEach, sleepSessions, withoutDirect, workoutSessions, type HealthSession, type SleepSample } from '@/services/appleHealth';
import { APPLE_HEALTH_PREFIX, isAppleHealthEvent, isHealthEvent, isMirroredEvent, SYNC } from '@/services/sync/specs';
import { suggestedSleepWindow } from '@/services/whoop';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'this-device',
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock("expo-web-browser", () => ({ openAuthSessionAsync: jest.fn(), maybeCompleteAuthSession: jest.fn() }));

const at = (d: string, h: number, m = 0) => new Date(`2026-10-${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`);
const sample = (uuid: string, value: number, start: Date, end: Date, app = 'com.apple.health.a'): SleepSample => ({
  uuid,
  value,
  startDate: start,
  endDate: end,
  sourceRevision: { source: { bundleIdentifier: app } },
});
const session = (id: string, kind: HealthSession['kind'], start: Date, end: Date): HealthSession => ({ id, kind, title: 'whoop.sleep', start: start.getTime(), end: end.getTime() });

describe('reading sleep', () => {
  it('turns one night of stages into one sleep', () => {
    const out = sleepSessions([
      sample('a', 3, at('10', 23), at('11', 1)),
      sample('b', 2, at('11', 1), at('11', 1, 10)),
      sample('c', 5, at('11', 1, 10), at('11', 4)),
      sample('d', 4, at('11', 4), at('11', 7)),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'a', kind: 'sleep', start: at('10', 23).getTime(), end: at('11', 7).getTime() });
  });

  it('prefers asleep over in bed, and uses in bed when that is all a source says', () => {
    const both = sleepSessions([sample('bed', 0, at('10', 22), at('11', 8)), sample('s', 1, at('10', 23), at('11', 7))]);
    expect(both[0]!.id).toBe('s');
    expect(sleepSessions([sample('bed', 0, at('10', 22), at('11', 7))])[0]!.id).toBe('bed');
  });

  it('calls a short sleep a nap and keeps a far apart one separate', () => {
    const out = sleepSessions([sample('n', 1, at('10', 14), at('10', 15)), sample('s', 1, at('10', 23), at('11', 7))]);
    expect(out.map((s) => s.kind)).toEqual(['nap', 'sleep']);
  });

  it('shows one night when two sources recorded it', () => {
    const out = sleepSessions([sample('watch', 1, at('10', 23), at('11', 7)), sample('oura', 1, at('10', 23, 20), at('11', 6, 50), 'com.ouraring')]);
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('watch');
  });

  it('keeps nothing from the sample but times', () => {
    const [s] = sleepSessions([sample('a', 1, at('10', 23), at('11', 7), 'com.secret.app')]);
    expect(JSON.stringify(s)).not.toContain('com.secret.app');
  });

  it('treats an empty store as normal, which is also what denied access looks like', () => {
    expect(sleepSessions([])).toEqual([]);
    expect(workoutSessions([])).toEqual([]);
    expect(healthEvents([])).toEqual([]);
  });
});

describe('reading workouts', () => {
  const w = (uuid: string, type: number, h: number) => ({ uuid, workoutActivityType: type, startDate: at('12', h), endDate: at('12', h + 1), workoutName: 'Secret plan' });

  it('titles come only from our own list', () => {
    const out = workoutSessions([w('r', 37, 8), w('x', 9999, 12)]);
    expect(out.map((s) => s.title)).toEqual(['whoop.running', 'whoop.workout']);
    expect(JSON.stringify(healthEvents(out))).not.toContain('Secret plan');
  });

  it('does not take a run and a sleep for the same thing', () => {
    expect(oneOfEach([session('s', 'sleep', at('10', 1), at('10', 8)), session('w', 'workout', at('10', 2), at('10', 3))])).toHaveLength(2);
  });
});

describe('direct WHOOP and Apple Health together', () => {
  const night = session('h', 'sleep', at('10', 23), at('11', 7));
  const whoop = [
    { externalId: 'whoop:sleep|abc', date: '2026-10-10', startTime: 23, duration: 1 },
    { externalId: 'whoop:sleep|abc|next', date: '2026-10-11', startTime: 0, duration: 7 },
  ];

  it('shows the night once, across midnight', () => {
    expect(withoutDirect([night], whoop)).toEqual([]);
  });

  it('brings it back when WHOOP is gone', () => {
    expect(withoutDirect([night], [])).toEqual([night]);
  });

  it('keeps a night WHOOP did not record, and ignores other calendars', () => {
    const other = session('o', 'sleep', at('12', 23), at('13', 7));
    expect(withoutDirect([other], whoop)).toEqual([other]);
    expect(withoutDirect([night], [{ externalId: 'gcal:c|e', date: '2026-10-10', startTime: 23, duration: 1 }])).toEqual([night]);
  });

  it('does not let a WHOOP sleep hide a workout', () => {
    const lift = session('w', 'workout', at('10', 23), at('11', 0));
    expect(withoutDirect([lift], whoop)).toEqual([lift]);
  });
});

describe('on the calendar', () => {
  it('splits a night at midnight under the health prefix', () => {
    const out = healthEvents([session('x', 'sleep', at('10', 23), at('11', 7))]);
    expect(out.map((e) => [e.date, e.startTime, e.duration])).toEqual([
      ['2026-10-10', 23, 1],
      ['2026-10-11', 0, 7],
    ]);
    expect(out.every((e) => e.externalId!.startsWith(APPLE_HEALTH_PREFIX))).toBe(true);
    expect(out[0]!.title).toBe(translate('en', 'whoop.sleep'));
  });

  it('feeds the five night sleep suggestion from memory', () => {
    const nights = ['20', '21', '22', '23', '24'].flatMap((d) => healthEvents([session(d, 'sleep', at(d, 23), at(String(Number(d) + 1), 7))]));
    expect(suggestedSleepWindow(nights, new Date('2026-10-26T12:00:00'))).toEqual({ from: 23, to: 7 });
  });
});

describe('by channel', () => {
  it('is an early feature: off in the store build, which links no HealthKit (Eli, 2026-11-17)', () => {
    expect(featureOn('health', false)).toBe(false);
    expect(featureOn('health', true)).toBe(true);
  });
});

/** Everything that leaves the phone, or outlives the running app. */
describe('health never leaves', () => {
  const shown = healthEvents([session('private', 'sleep', at('28', 23), at('29', 7))]);

  it('is marked at every door even though it should never reach one', () => {
    for (const e of shown) {
      expect(isAppleHealthEvent(e)).toBe(true);
      expect(isHealthEvent(e)).toBe(true);
      expect(isMirroredEvent(e)).toBe(true);
      expect(SYNC.events.deviceOnly!(e)).toBe(true);
    }
  });

  it('is left out of what assistants get, even if handed in', () => {
    const today = new Date(`${shown[0]!.date}T09:00:00`);
    const snap = buildSnapshot(shown, [], today);
    expect(JSON.stringify(snap)).not.toContain('private');
    expect(JSON.stringify(snap)).not.toContain(translate('en', 'whoop.sleep'));
  });

  const root = path.join(__dirname, '../../..');
  const allSources = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) return /__tests__|__redteam__/.test(f.name) ? [] : allSources(p);
      return /\.tsx?$/.test(f.name) ? [p] : [];
    });

  it('can be reached only by the calendar screens and Settings', () => {
    const reader = /@\/services\/appleHealth|@\/state\/AppleHealthContext|react-native-healthkit/;
    const users = allSources(path.join(root, 'src'))
      .filter((p) => reader.test(fs.readFileSync(p, 'utf8')))
      .map((p) => path.relative(root, p).replace(/\\/g, '/'))
      .sort();
    expect(users).toEqual([
      'src/app/_layout.tsx',
      'src/screens/CalendarFeedsPanel.tsx',
      'src/screens/DayView.tsx',
      'src/screens/MonthView.tsx',
      'src/screens/SettingsView.tsx',
      'src/screens/WeekView.tsx',
      'src/services/appleHealth.ts',
      'src/state/AppleHealthContext.tsx',
    ]);
  });

  it('writes nothing but the on switch, and that to the device Keychain', () => {
    const service = fs.readFileSync(path.join(root, 'src/services/appleHealth.ts'), 'utf8');
    const context = fs.readFileSync(path.join(root, 'src/state/AppleHealthContext.tsx'), 'utf8');
    for (const source of [service, context]) {
      expect(source).not.toMatch(/AsyncStorage\.|from 'firebase|fetch\(|addEvent\(|agentTurn|scheduleNotification/);
    }
    expect(service.match(/setItemAsync\(/g)).toHaveLength(1);
    expect(context).not.toMatch(/setItemAsync/);
    expect(service).toContain('WHEN_UNLOCKED_THIS_DEVICE_ONLY');
  });

  it('keeps an accepted sleep window off backups', () => {
    const source = fs.readFileSync(path.join(root, 'src/services/sleepWindow.ts'), 'utf8');
    expect(source).toContain('WHEN_UNLOCKED_THIS_DEVICE_ONLY');
    expect(source).not.toMatch(/AsyncStorage\.setItem/);
  });

  it('never goes to the translator or the detail screen from the day view', () => {
    const day = fs.readFileSync(path.join(root, 'src/screens/DayView.tsx'), 'utf8');
    expect(day).toContain('isAppleHealthEvent(e) ? e.title : tx(e.title)');
    expect(day).toContain('isAppleHealthEvent(e) ? undefined : () => onEventPress?.(e)');
  });

  it('reads nothing a person did not agree to on the iOS sheet', () => {
    const service = fs.readFileSync(path.join(root, 'src/services/appleHealth.ts'), 'utf8');
    expect(service).toContain('toRead: [SLEEP_TYPE, WORKOUT_TYPE]');
    expect(service).not.toContain('toShare');
  });

  it('is left out of a store binary whole: the pod, the entitlement, the usage strings, and a check that fails the lane', () => {
    // App Review 2.5.1 (2026-11-06) reads the linked framework, so the switch
    // being hidden is not enough. Each of these has to stay in the store lane
    // for as long as health is an early feature.
    const lane = fs.readFileSync(path.join(root, 'scripts/release.sh'), 'utf8');
    expect(lane).toContain('SKEYPR_NO_HEALTHKIT=1 pod install');
    expect(lane).toContain('Delete :com.apple.developer.healthkit');
    expect(lane).toContain('Delete :NSHealthShareUsageDescription');
    expect(lane).toContain('fail healthkit-still-linked');
    expect(fs.readFileSync(path.join(root, 'react-native.config.js'), 'utf8')).toContain('@kingstinct/react-native-healthkit');
    expect(featureOn('health', false)).toBe(false);
  });

  it('asks for no quantity types: the health detail is gone, and so is its reader', () => {
    const service = fs.readFileSync(path.join(root, 'src/services/appleHealth.ts'), 'utf8');
    expect(service.match(/HKQuantityTypeIdentifier\w+/g)).toBeNull();
    const callers = allSources(path.join(root, 'src')).filter((p) => /readDayMetrics|requestDetail/.test(fs.readFileSync(p, 'utf8')) && !p.endsWith('appleHealth.test.ts'));
    expect(callers).toEqual([]);
  });

  it('shows numbers and never interprets them', () => {
    const labels = ['vault.sleepHours', 'vault.restingHr', 'vault.hrv', 'vault.steps', 'vault.energy', 'vault.healthMore'];
    for (const lang of ['en', 'es']) {
      for (const key of labels) expect(translate(lang, key)).not.toMatch(/good|bad|better|worse|score|healthy|because|caused|should|improv|bien|mal|mejor|peor|debes|porque/i);
      expect(translate(lang, 'vault.healthNote')).toMatch(/doctor|médico/);
    }
    const screen = fs.readFileSync(path.join(root, 'src/app/vault.tsx'), 'utf8');
    expect(screen).not.toMatch(/\btx\(|UserString/);
  });

  it('asks in the plist and writes nothing', () => {
    const plist = fs.readFileSync(path.join(root, 'ios/Skeypr/Info.plist'), 'utf8');
    expect(plist).toContain('NSHealthShareUsageDescription');
    // App Store Connect demands the update string with the entitlement (ITMS 90683); ours says the app never writes.
    expect(plist).toMatch(/NSHealthUpdateUsageDescription<\/key>\s*<string>Skeypr never writes to Apple Health/);
    expect(fs.readFileSync(path.join(root, 'ios/Skeypr/Skeypr.entitlements'), 'utf8')).toContain('com.apple.developer.healthkit');
  });
});
