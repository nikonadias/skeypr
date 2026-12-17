/**
 * Read and write src/lib/introHapticTrack.ts.
 *
 * Shared by the generator (which cuts a fresh score from the film) and the
 * desktop editor (which hand-tunes one), so the two can never disagree about
 * the format.
 *
 * The event array is emitted as strict JSON inside the TS module — double
 * quoted keys, which are perfectly good TypeScript and lint clean here. That
 * means reading it back is `JSON.parse` on the text between two markers
 * rather than a regex over hand-formatted object literals, which stopped being
 * viable the moment an event could carry a drawn shape.
 */

import { readFileSync, writeFileSync } from 'node:fs';

const OPEN = 'export const INTRO_HAPTIC_TRACK: readonly IntroHapticEvent[] = ';
const DUR = 'export const INTRO_HAPTIC_DURATION = ';

export const WEIGHTS = ['soft', 'light', 'medium', 'heavy', 'rigid', 'success'];
export const CURVES = ['linear', 'smooth', 'step'];

/** Parse the generated module. Returns { events, duration }. */
export function readTrackFile(path) {
  const src = readFileSync(path, 'utf8');
  const start = src.indexOf(OPEN);
  if (start < 0) throw new Error(`no INTRO_HAPTIC_TRACK in ${path}`);
  const from = start + OPEN.length;
  const end = src.indexOf(';', from);
  const events = JSON.parse(src.slice(from, end));
  const dm = src.indexOf(DUR);
  const duration = dm < 0 ? 70 : Number(src.slice(dm + DUR.length, src.indexOf(';', dm)));
  return { events, duration };
}

/**
 * Validate a score. Throws with a message naming the offending event, so a bad
 * POST from the editor says what is wrong instead of writing a broken file.
 */
export function validateTrack(events) {
  if (!Array.isArray(events)) throw new Error('events must be an array');
  events.forEach((e, k) => {
    const at = `event ${k}`;
    if (typeof e?.t !== 'number' || !Number.isFinite(e.t) || e.t < 0) {
      throw new Error(`${at}: bad time ${JSON.stringify(e?.t)}`);
    }
    if (!WEIGHTS.includes(e.w)) throw new Error(`${at}: bad weight ${JSON.stringify(e.w)}`);
    if (e.shape === undefined) return;

    const pts = e.shape?.points;
    if (!Array.isArray(pts) || pts.length < 1) {
      throw new Error(`${at}: shape needs at least one point`);
    }
    let last = -Infinity;
    pts.forEach((p, j) => {
      if (typeof p?.t !== 'number' || !Number.isFinite(p.t) || p.t < 0) {
        throw new Error(`${at}: shape point ${j} has bad time`);
      }
      if (typeof p?.i !== 'number' || !Number.isFinite(p.i) || p.i < 0 || p.i > 1) {
        throw new Error(`${at}: shape point ${j} intensity must be 0..1`);
      }
      // Ascending, because the sampler walks the curve forwards and would
      // silently mis-read a curve whose points doubled back.
      if (p.t < last) throw new Error(`${at}: shape points must ascend in time`);
      last = p.t;
    });
    if (e.shape.curve !== undefined && !CURVES.includes(e.shape.curve)) {
      throw new Error(`${at}: bad curve ${JSON.stringify(e.shape.curve)}`);
    }
  });
}

/** One event as a single line of JSON — readable, and diffable per tap. */
function line(e) {
  const parts = [`"t": ${e.t.toFixed(3)}`, `"w": "${e.w}"`];
  if (e.shape) {
    const pts = e.shape.points
      .map((p) => `{ "t": ${(+p.t).toFixed(3)}, "i": ${(+p.i).toFixed(3)} }`)
      .join(', ');
    const curve = e.shape.curve ? `, "curve": "${e.shape.curve}"` : '';
    parts.push(`"shape": { "points": [${pts}]${curve} }`);
  }
  return `  { ${parts.join(', ')} }`;
}

/**
 * Write the module. `note` explains what last touched it, so the file always
 * says whether it is an automatic cut or a hand-tuned one.
 */
export function writeTrackFile(path, events, duration, note) {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const shaped = sorted.filter((e) => e.shape).length;
  const src = `/**
 * GENERATED FILE — do not hand-edit.
 *
${note}
 *
 * The haptic score for the launch film: ${sorted.length} taps across
 * ${duration.toFixed(2)}s${shaped ? `, ${shaped} of them drawn shapes` : ''}.
 *
 * A plain tap is one impact at weight \`w\`. A tap that carries a \`shape\` is a
 * little burst instead: the curve is intensity over time, relative to that
 * tap's own start, rendered by the same engine as every other haptic in the
 * app (src/services/hapticWave.ts). Draw them with \`npm run haptics\`.
 */

/** A point on a drawn shape: \`t\` seconds from the tap, at intensity \`i\` (0..1). */
export interface HapticShapePoint {
  readonly t: number;
  readonly i: number;
}

/** One tap: \`t\` seconds into the video. */
export interface IntroHapticEvent {
  readonly t: number;
  /** Weight of the plain single impact. Ignored when \`shape\` is present. */
  readonly w: 'soft' | 'light' | 'medium' | 'heavy' | 'rigid' | 'success';
  /** A drawn burst, replacing the single impact. */
  readonly shape?: {
    readonly points: readonly HapticShapePoint[];
    readonly curve?: 'linear' | 'smooth' | 'step';
  };
}

/** Ascending by \`t\`. */
export const INTRO_HAPTIC_TRACK: readonly IntroHapticEvent[] = [
${sorted.map(line).join(',\n')}
];

/** Length of the film the track was cut against, in seconds. */
export const INTRO_HAPTIC_DURATION = ${duration.toFixed(3)};
`;
  writeFileSync(path, src);
  return { count: sorted.length, shaped };
}
