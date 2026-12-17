#!/usr/bin/env node
/**
 * Generates src/lib/introHapticTrack.ts from assets/onboarding/intro.mp4.
 *
 *   node scripts/gen-intro-haptics.mjs          # write the track
 *   node scripts/gen-intro-haptics.mjs --print  # print it, touch nothing
 *
 * Requires ffmpeg/ffprobe on PATH. Nothing at runtime does audio analysis —
 * the track is committed as plain data, so a build needs neither ffmpeg nor
 * a decode pass on a cold launch.
 *
 * ---------------------------------------------------------------------------
 * HOW THE TRACK IS BUILT
 *
 * Three inputs, in order of authority:
 *
 *   1. CUTS      — ffmpeg scene detection. Drives *when* a tap lands during
 *                  montage passages, so the phone hits on the edit.
 *   2. LOUDNESS  — a 20ms RMS envelope of the audio. Drives *how hard*: the
 *                  weight of every generated tap is the level under it. This
 *                  is what makes the near-silent open almost mute and the
 *                  16s music entry hit like a wall, with no hand-tuning.
 *   3. STORY     — the SECTIONS table below. Hand-authored, and it wins.
 *                  Cuts and loudness cannot know that 39.5-42.6s is a person
 *                  raising their arms into a sunrise, or that the shape
 *                  assembling at 62.2s is a heptagon and heptagons have
 *                  seven sides. Those moments are written out by hand.
 *
 * Section boundaries were read off the film frame by frame; if the clip is
 * ever recut, re-run with --print and check the reported cut list against the
 * SECTIONS table before trusting the output.
 *
 * ---------------------------------------------------------------------------
 * THE FILM (70.43s, 30fps, portrait)
 *
 *   0.0  sunrise over mountains, sundial, a seed pressed into cracked earth.
 *        Audio is ~-45 dBFS: effectively silent.
 *   4.0  elements — salt flat, glacier, waterfall, forest, clasped hands,
 *        sleep, bootlaces, rain. Cuts land on a clean 1.000s pulse.
 *   9.0  a one-second flicker: seven cuts inside a second.
 *  15.9  MUSIC ENTERS (-22 dBFS -> -11 dBFS) and the cut rate doubles to
 *        0.500s. Striving: a corridor, welding sparks, a rocket, the city,
 *        a banknote, the galaxy.
 *  35.0  one continuous 9.5s shot. A person on a cliff, dead still, camera
 *        pulling back. No cuts at all — the film stops moving.
 *  39.5  their arms begin to rise.
 *  42.6  arms fully up against the sun. Held.
 *  44.5  cut: a face, eyes closed. Then a runner.
 *  51.9  a point of light in black. It grows...
 *  55.0  ...into a clock face filling the screen.
 *  58.5  the clock multiplies into a grid of dials — the Time Matrix.
 *  62.2  the grid dissolves and the heptagon assembles.
 *  64.6  SKEYPR ghosts in. 66.0 the mark locks. 66.8 "Welcome".
 *  67.0  hold and fade to 70.43.
 * ---------------------------------------------------------------------------
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateTrack, writeTrackFile } from './lib/trackFile.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VIDEO = join(ROOT, 'assets/onboarding/intro.mp4');
const OUT = join(ROOT, 'src/lib/introHapticTrack.ts');
const PRINT_ONLY = process.argv.includes('--print');

/**
 * Minimum spacing between two taps, in seconds.
 *
 * Expo's haptics docs state no rate limit, so this is a legibility choice, not
 * a documented hardware one: src/services/haptics.ts already relies on impacts
 * ~30ms apart *blending* into a single swell, which is exactly what we do not
 * want between two taps meant to be counted. 60ms is comfortably the other
 * side of that line. Sections that want a tighter burst set their own minGap.
 */
const MIN_GAP = 0.06;

/** Weight names, ordered. The runtime maps these onto ImpactFeedbackStyle. */
const W = ['soft', 'light', 'medium', 'heavy', 'rigid'];

// --- 1. analysis --------------------------------------------------------

const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', ...args]);

/** Scene-change timestamps, in seconds, with their 0..1 change score. */
function detectCuts(tmp) {
  const log = join(tmp, 'scenes.txt');
  ff(['-i', VIDEO, '-filter_complex', `select='gt(scene,0.12)',metadata=print:file=${log}`,
      '-an', '-f', 'null', '-']);
  const txt = readFileSync(log, 'utf8');
  const times = [...txt.matchAll(/pts_time:([\d.]+)/g)].map((m) => +m[1]);
  const scores = [...txt.matchAll(/scene_score=([\d.]+)/g)].map((m) => +m[1]);
  return times.map((t, i) => ({ t, score: scores[i] ?? 0 }));
}

/** RMS of the audio in 20ms frames, 0..1. */
function loudness(tmp) {
  const raw = join(tmp, 'mono.raw');
  ff(['-i', VIDEO, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-acodec', 'pcm_s16le', raw, '-y']);
  const buf = readFileSync(raw);
  const n = buf.length / 2;
  const hop = 160; // 20ms at 8kHz
  const env = [];
  for (let i = 0; i + hop <= n; i += hop) {
    let sum = 0;
    for (let j = 0; j < hop; j++) {
      const v = buf.readInt16LE((i + j) * 2) / 32768;
      sum += v * v;
    }
    env.push(Math.sqrt(sum / hop));
  }
  return { env, frameDur: hop / 8000 };
}

// --- 2. loudness -> weight ---------------------------------------------

/**
 * Level under a moment, as a 0..1 fraction of the film's loudest passage,
 * taken as the max over a short window so a tap landing a frame before a hit
 * still gets the hit's weight.
 */
function levelAt(a, t) {
  const i = Math.round(t / a.frameDur);
  let peak = 0;
  for (let k = i - 2; k <= i + 4; k++) {
    if (k >= 0 && k < a.env.length) peak = Math.max(peak, a.env[k]);
  }
  return Math.min(1, peak / a.peak);
}

/** Map a 0..1 level onto a weight index, optionally nudged by `bias` steps. */
function weightFor(level, bias = 0) {
  // Thresholds sit where this mix actually lives: the quiet open reads 0.02,
  // the pre-music bed 0.16-0.22, the full music 0.52-1.0.
  let i;
  if (level < 0.22) i = 0;
  else if (level < 0.42) i = 1;
  else if (level < 0.62) i = 2;
  else if (level < 0.85) i = 3;
  else i = 4;
  return Math.max(0, Math.min(W.length - 1, i + bias));
}

// --- 3. the story -------------------------------------------------------

/**
 * Hand-authored, in film order. `kind` picks the generator:
 *
 *  'silent'  nothing at all — the film is holding its breath, so we do too.
 *  'cuts'    one tap per detected cut, weight from the audio under it.
 *  'pulse'   a steady beat at `every` seconds, ignoring the cuts.
 *  'ramp'    an accelerating swell: gaps interpolate `from`->`to`, weight
 *            climbs across the span. This is the swipe-roll idea stretched
 *            over seconds instead of milliseconds.
 *  'beats'   literal, hand-placed events. Used where the meaning is specific.
 */
const SECTIONS = [
  {
    name: 'open',
    note: 'Sunrise, sundial, a seed. Audio is silent; so is the phone, almost.',
    from: 0, to: 4.0, kind: 'beats',
    beats: [
      // One breath as the sun clears the ridge. The whole film's restraint
      // budget is spent here: feeling nothing for three seconds is what makes
      // the 16s music entry land.
      [0.55, 'soft'],
      [2.05, 'soft'],
    ],
  },
  {
    name: 'elements',
    note: 'Nature and hands, cut on a 1.000s pulse under a rising bed.',
    from: 4.0, to: 9.0, kind: 'cuts', bias: 0,
  },
  {
    name: 'flicker',
    note: 'Seven cuts inside one second — a stutter, felt as a stutter.',
    from: 9.0, to: 10.05, kind: 'cuts', bias: 1, minGap: 0.075,
  },
  {
    name: 'elements2',
    note: 'Back to the 1s pulse: forest, hands, sleep, laces, rain.',
    from: 10.05, to: 15.85, kind: 'cuts', bias: 0,
  },
  {
    name: 'drive',
    note: 'Music enters and the cut rate doubles. Every edit is a hit.',
    from: 15.85, to: 35.0, kind: 'cuts', bias: 0, accentAbove: 0.65,
  },
  {
    name: 'still',
    note: 'The 9.5s unbroken shot. Nobody moves. A slow heartbeat, nothing more.',
    from: 35.0, to: 39.5, kind: 'pulse', every: 1.5, weight: 'soft',
    // A heartbeat is two beats, not one — the second lands 140ms after.
    double: 0.14,
  },
  {
    name: 'swell',
    note: 'Their arms rise. Three seconds of accelerating, deepening pressure.',
    from: 39.5, to: 42.6, kind: 'ramp', from_gap: 0.42, to_gap: 0.1,
    from_w: 'soft', to_w: 'heavy',
  },
  {
    name: 'peak',
    note: 'Arms full open against the sun. One strike, then two seconds of nothing.',
    from: 42.6, to: 44.45, kind: 'beats',
    beats: [[42.62, 'rigid']],
  },
  {
    name: 'exhale',
    note: 'A face, eyes closed. A runner. Back to breathing.',
    from: 44.45, to: 51.9, kind: 'cuts', bias: -1,
  },
  {
    name: 'birth',
    note: 'A point of light in black grows into a clock filling the screen.',
    from: 51.9, to: 58.5, kind: 'beats',
    beats: [
      [51.95, 'soft'],   // the point appears
      [52.75, 'soft'],
      [53.45, 'light'],  // hands become visible on the disc
      [53.95, 'light'],
      [54.35, 'medium'],
      [54.68, 'medium'],
      [55.00, 'rigid'],  // the clock fills the frame
      [56.20, 'light'],  // it recedes
      [57.05, 'medium'], // the teal orbit ring swings through
    ],
  },
  {
    name: 'matrix',
    note: 'The clock multiplies into a grid of dials. Ticking, accelerating.',
    from: 58.5, to: 62.15, kind: 'ramp', from_gap: 0.33, to_gap: 0.135,
    from_w: 'light', to_w: 'medium',
  },
  {
    name: 'heptagon',
    note:
      'The grid dissolves and the heptagon assembles over 0.6s. Seven taps ' +
      'for seven sides, closing on the frame where it locks. This is the one ' +
      'the room should notice.',
    from: 62.15, to: 63.4, kind: 'beats',
    beats: [
      [62.22, 'soft'],
      [62.31, 'soft'],
      [62.40, 'light'],
      [62.49, 'light'],
      [62.58, 'medium'],
      [62.67, 'medium'],
      [62.76, 'heavy'],
      [62.87, 'rigid'],  // closed
    ],
  },
  {
    name: 'wordmark',
    note: 'SKEYPR ghosts in; a second heptagon sweeps closed around it.',
    from: 63.4, to: 66.6, kind: 'beats',
    beats: [
      [64.62, 'soft'],   // the letters appear
      [65.42, 'light'],  // the outer mark starts sweeping in
      [65.62, 'light'],
      [65.80, 'medium'],
      [65.92, 'heavy'],
      [66.02, 'rigid'],  // locked
    ],
  },
  {
    name: 'welcome',
    note: '"Welcome". The one notification-class haptic in the film.',
    from: 66.6, to: 67.4, kind: 'beats',
    beats: [[66.82, 'success']],
  },
  {
    name: 'rest',
    note: 'Three and a half seconds of held frame under a fading score. Let it go.',
    from: 67.4, to: 71, kind: 'silent',
  },
];

// --- 4. build -----------------------------------------------------------

/**
 * Rank used when two events land too close to coexist. Authored story beats
 * outrank generated ones, and within a tier the heavier tap wins — so the
 * strike at the top of the swell survives the ramp step that ran into it,
 * rather than being dropped for arriving second.
 */
const rank = (e) => (e.pri << 4) | (e.w === 'success' ? 5 : W.indexOf(e.w));

function build(cuts, a) {
  const out = [];
  // pri: 1 = hand-authored beat, 0 = generated from cuts/loudness.
  const push = (t, w, pri = 0) => out.push({ t: +t.toFixed(3), w, pri });

  for (const s of SECTIONS) {
    const inSpan = (t) => t >= s.from && t < s.to;

    if (s.kind === 'silent') continue;

    if (s.kind === 'beats') {
      for (const [t, w] of s.beats) push(t, w, 1);
      continue;
    }

    if (s.kind === 'cuts') {
      for (const c of cuts) {
        if (!inSpan(c.t)) continue;
        const accent = s.accentAbove && c.score >= s.accentAbove ? 1 : 0;
        push(c.t, W[weightFor(levelAt(a, c.t), (s.bias ?? 0) + accent)]);
      }
      continue;
    }

    if (s.kind === 'pulse') {
      for (let t = s.from; t < s.to; t += s.every) {
        push(t, s.weight);
        if (s.double) push(t + s.double, s.weight);
      }
      continue;
    }

    if (s.kind === 'ramp') {
      const wi0 = W.indexOf(s.from_w);
      const wi1 = W.indexOf(s.to_w);
      let t = s.from;
      while (t < s.to) {
        const p = (t - s.from) / (s.to - s.from);
        push(t, W[Math.round(wi0 + (wi1 - wi0) * p)]);
        t += s.from_gap + (s.to_gap - s.from_gap) * p;
      }
      continue;
    }

    throw new Error(`unknown section kind: ${s.kind}`);
  }

  out.sort((x, y) => x.t - y.t);

  // Enforce the hardware floor. A dropped tap is better than two taps the
  // Taptic Engine smears into one indistinct buzz — but which of the two goes
  // is decided by rank(), not by which came first.
  const spaced = [];
  let dropped = 0;
  for (const e of out) {
    const gapFor = SECTIONS.find((s) => e.t >= s.from && e.t < s.to)?.minGap ?? MIN_GAP;
    const prev = spaced[spaced.length - 1];
    if (prev && e.t - prev.t < gapFor) {
      dropped++;
      if (rank(e) > rank(prev)) spaced[spaced.length - 1] = e;
      continue;
    }
    spaced.push(e);
  }
  return { events: spaced, dropped };
}

// --- 5. emit ------------------------------------------------------------
// Serialisation lives in scripts/lib/trackFile.mjs, shared with the desktop
// editor so a fresh cut and a hand-tuned save write the identical format.

const NOTE = ` * Cut by \`node scripts/gen-intro-haptics.mjs\` from assets/onboarding/intro.mp4.
 * Hand-tune it with \`npm run haptics\` — but note that re-running the generator
 * DISCARDS that tuning and goes back to this automatic cut.`;

// --- main ---------------------------------------------------------------

const tmp = mkdtempSync(join(tmpdir(), 'skeypr-haptics-'));
try {
  const duration = +execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=nw=1:nk=1', VIDEO,
  ], { encoding: 'utf8' }).trim();

  const cuts = detectCuts(tmp);
  const a = loudness(tmp);
  a.peak = Math.max(...a.env);

  const { events, dropped } = build(cuts, a);
  // The generator only ever makes plain taps; shapes are drawn by hand.
  const track = events.map((e) => ({ t: e.t, w: e.w }));
  validateTrack(track);

  const byWeight = {};
  for (const e of events) byWeight[e.w] = (byWeight[e.w] ?? 0) + 1;

  process.stderr.write(
    `intro haptics: ${events.length} events over ${duration.toFixed(2)}s ` +
    `(${(events.length / duration).toFixed(1)}/s avg)\n` +
    `  cuts detected: ${cuts.length}   dropped under the ${MIN_GAP * 1000}ms floor: ${dropped}\n` +
    `  weights: ${Object.entries(byWeight).map(([k, v]) => `${k}=${v}`).join(' ')}\n`,
  );
  for (const s of SECTIONS) {
    const n = events.filter((e) => e.t >= s.from && e.t < s.to).length;
    process.stderr.write(`  ${s.from.toFixed(1).padStart(5)}-${s.to.toFixed(1).padEnd(5)} ${s.name.padEnd(10)} ${String(n).padStart(3)} events\n`);
  }

  if (PRINT_ONLY) {
    process.stdout.write(JSON.stringify(track, null, 1) + '\n');
  } else {
    writeTrackFile(OUT, track, duration, NOTE);
    process.stderr.write(`\nwrote ${OUT}\n`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
