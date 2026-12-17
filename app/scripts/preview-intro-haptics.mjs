#!/usr/bin/env node
/**
 * Renders a review copy of the launch film with its haptic score made
 * audible and visible, so the pattern can be judged on a laptop before
 * anyone installs a build to feel it.
 *
 *   node scripts/preview-intro-haptics.mjs [outfile.mp4]
 *
 * Each event becomes:
 *   - a click in the audio, pitched and levelled by weight (this is the one
 *     that matters — a haptic pattern is a rhythm, and you judge a rhythm
 *     by ear), mixed over the film's own score;
 *   - a bar along the bottom of the picture, height and colour by weight,
 *     so a tap can be checked against the frame it is supposed to land on.
 *
 * Output is a review artefact only. Nothing in the app reads it.
 */

import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VIDEO = join(ROOT, 'assets/onboarding/intro.mp4');
const OUT = resolve(process.argv[2] ?? join(ROOT, 'intro-haptics-preview.mp4'));

// The generated track is a TS module; pull the literal rows out of it rather
// than adding a transpile step to a review script.
const trackSrc = execFileSync('cat', [join(ROOT, 'src/lib/introHapticTrack.ts')], { encoding: 'utf8' });
const EVENTS = [...trackSrc.matchAll(/\{ t: ([\d.]+), w: '(\w+)' \}/g)].map((m) => ({
  t: +m[1],
  w: m[2],
}));
if (!EVENTS.length) throw new Error('no events parsed from introHapticTrack.ts');

/** Per-weight click voice and bar. Pitch and level rise with weight. */
const VOICE = {
  soft: { hz: 850, ms: 20, amp: 0.11, h: 22, color: '0x1F6F63' },
  light: { hz: 1100, ms: 17, amp: 0.19, h: 42, color: '0x3DDC97' },
  medium: { hz: 1450, ms: 14, amp: 0.31, h: 68, color: '0xFFC24B' },
  heavy: { hz: 1850, ms: 12, amp: 0.46, h: 98, color: '0xFF8A3D' },
  rigid: { hz: 2400, ms: 10, amp: 0.62, h: 132, color: '0xFF3B30' },
  success: { hz: 1600, ms: 22, amp: 0.5, h: 132, color: '0x6FE3B0' },
};

const SR = 44100;
const duration = +execFileSync('ffprobe', [
  '-v', 'error', '-show_entries', 'format=duration',
  '-of', 'default=nw=1:nk=1', VIDEO,
], { encoding: 'utf8' }).trim();

const tmp = mkdtempSync(join(tmpdir(), 'skeypr-hpreview-'));
try {
  // --- click track -----------------------------------------------------
  const n = Math.ceil((duration + 0.5) * SR);
  const buf = new Float32Array(n);

  const strike = (at, hz, ms, amp) => {
    const start = Math.round(at * SR);
    const len = Math.round((ms / 1000) * SR);
    for (let i = 0; i < len; i++) {
      const k = start + i;
      if (k < 0 || k >= n) break;
      // Exponential decay so it reads as a click, not a tone.
      const env = Math.exp(-6 * (i / len));
      buf[k] += amp * env * Math.sin((2 * Math.PI * hz * i) / SR);
    }
  };

  for (const e of EVENTS) {
    const v = VOICE[e.w];
    if (!v) throw new Error(`unknown weight ${e.w}`);
    strike(e.t, v.hz, v.ms, v.amp);
    // The success notification is a two-part feel; give it two clicks.
    if (e.w === 'success') strike(e.t + 0.09, 2400, 16, 0.45);
  }

  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, buf[i]));
    pcm.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  const clickRaw = join(tmp, 'clicks.raw');
  writeFileSync(clickRaw, pcm);

  // --- visual bars -----------------------------------------------------
  // One drawbox per event, shown for 120ms. Anchored to the bottom edge.
  const FLASH = 0.12;
  const boxes = EVENTS.map((e) => {
    const v = VOICE[e.w];
    return (
      `drawbox=x=0:y=ih-${v.h}:w=iw:h=${v.h}:color=${v.color}@0.55:t=fill:` +
      `enable='between(t,${e.t.toFixed(3)},${(e.t + FLASH).toFixed(3)})'`
    );
  }).join(',');

  const script = join(tmp, 'filters.txt');
  writeFileSync(
    script,
    `[0:v]${boxes}[v];` +
    // Film audio ducked under the clicks so the pattern is clearly audible.
    `[0:a]volume=0.55[a0];[1:a]volume=1.0[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=0[a]`,
  );

  execFileSync('ffmpeg', [
    '-hide_banner', '-v', 'error',
    '-i', VIDEO,
    '-f', 's16le', '-ar', String(SR), '-ac', '1', '-i', clickRaw,
    '-filter_complex_script', script,
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-c:a', 'aac', '-b:a', '160k',
    '-movflags', '+faststart',
    OUT, '-y',
  ], { stdio: ['ignore', 'inherit', 'inherit'] });

  const counts = {};
  for (const e of EVENTS) counts[e.w] = (counts[e.w] ?? 0) + 1;
  process.stderr.write(
    `preview: ${EVENTS.length} events over ${duration.toFixed(2)}s ` +
    `(${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' ')})\n${OUT}\n`,
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
