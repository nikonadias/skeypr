/**
 * The app ships no editors.
 *
 * Build 5 put the Haptic Lab and the film-score editor in a consumer build,
 * reachable from Settings by anyone. Build 6 hid them behind a seven-tap
 * unlock, which is not the same thing as them being gone — the screens, their
 * routes and ~1,500 lines of tuning UI were all still in the bundle. They are
 * now removed outright, and the film's score is tuned on the desktop instead
 * (`npm run haptics`, scripts/haptic-editor.html).
 *
 * This reads the tree rather than rendering anything, because what must not
 * come back is a FILE. A render test can only check what is wired up; it
 * cannot notice a screen that exists again.
 */

declare const __dirname: string;

const { existsSync, readdirSync, readFileSync } = jest.requireActual<{
  existsSync: (p: string) => boolean;
  readdirSync: (p: string) => string[];
  readFileSync: (p: string, enc: string) => string;
}>('fs');

const ROOT = `${__dirname}/../..`;
const read = (rel: string): string => readFileSync(`${ROOT}/${rel}`, 'utf8');

/**
 * Every shipping .ts/.tsx file under src/, so nothing hides in a folder.
 * Tests are skipped: this file names the deleted screens itself, and a test
 * naming them is the opposite of the problem.
 */
function sources(dir = `${ROOT}/src`): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === '__tests__') continue;
    const path = `${dir}/${name}`;
    if (name.endsWith('.ts') || name.endsWith('.tsx')) out.push(path);
    else if (!name.includes('.')) out.push(...sources(path));
  }
  return out;
}

describe('no haptic editor ships in the app', () => {
  it('has no editor screens or routes left in the tree', () => {
    for (const gone of [
      'src/app/haptic-lab.tsx',
      'src/app/intro-haptics.tsx',
      'src/screens/HapticLabView.tsx',
      'src/screens/IntroHapticEditorView.tsx',
      'src/services/devTools.ts',
    ]) {
      expect(existsSync(`${ROOT}/${gone}`)).toBe(false);
    }
  });

  it('has nothing importing or routing to them', () => {
    for (const path of sources()) {
      const src = readFileSync(path, 'utf8');
      expect(src).not.toMatch(/HapticLabView|IntroHapticEditorView/);
      expect(src).not.toMatch(/['"]\/haptic-lab['"]|['"]\/intro-haptics['"]/);
      expect(src).not.toMatch(/@\/services\/devTools/);
    }
  });

  it('has no hidden unlock on the version line', () => {
    // The seven taps existed only to reveal the editors. With them gone the
    // gesture is a trap: taps that silently do nothing.
    const settings = read('src/screens/SettingsView.tsx');
    expect(settings).not.toMatch(/registerTap|devUnlocked|tapsRemaining/);
  });

  it('still plays the film score it can no longer edit', () => {
    // The runtime is the part that has to survive this: the track, the player,
    // and the saved overrides anyone tuned while the Lab existed.
    expect(existsSync(`${ROOT}/src/lib/introHapticTrack.ts`)).toBe(true);
    expect(read('src/services/introHaptics.ts')).toMatch(/INTRO_HAPTIC_TRACK/);
    expect(read('src/services/haptics.ts')).toMatch(/export async function loadHapticWaves/);
  });
});
