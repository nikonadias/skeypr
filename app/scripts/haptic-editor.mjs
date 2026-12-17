#!/usr/bin/env node
/**
 * Desktop editor for the launch film's haptic score.
 *
 *   npm run haptics
 *
 * Opens a browser on a local page with the film, a scrub slider, and the
 * whole 125-tap score on a timeline you can drag — drawn over the film's own
 * waveform, with a rule at every point where the mix hits. Saving writes
 * straight back to src/lib/introHapticTrack.ts, so there is no copy-paste step
 * and no round-trip through anyone: edit, save, rebuild the app.
 *
 * This is now the ONLY editor. The app shipped on-device ones up to 1.0.0(6);
 * they were cut, because an editor in a consumer build reads as unfinished and
 * invites questions nobody wants in launch week.
 *
 * Why the desktop and not the phone: a 70-second film with taps 90ms apart
 * needs a wide timeline and a mouse. The trade is that a browser cannot drive
 * the Taptic Engine, so the preview here is AUDIBLE — every tap is a click,
 * pitched and levelled by weight. A haptic pattern is a rhythm, and a rhythm
 * is judged by ear; the weight of it still has to be checked on the device,
 * which now means a rebuild rather than a seven-tap unlock in Settings.
 *
 * Nothing here ships. The app reads the generated file, nothing else.
 */

import { execFile } from 'node:child_process';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readTrackFile, validateTrack, writeTrackFile } from './lib/trackFile.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VIDEO = join(ROOT, 'assets/onboarding/intro.mp4');
const TRACK = join(ROOT, 'src/lib/introHapticTrack.ts');
const PORT = Number(process.env.PORT) || 8770;

const NOTE = ` * Cut by \`node scripts/gen-intro-haptics.mjs\`, then hand-tuned in the desktop
 * editor (\`npm run haptics\`), which last wrote this file. Re-running the
 * generator DISCARDS that tuning — open the editor instead to adjust it.`;

// Read per request rather than once at boot: editing the page and hitting
// refresh should show the change without restarting the server.
const PAGE = () => readFileSync(join(ROOT, 'scripts/haptic-editor.html'), 'utf8');

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (process.env.HAPTIC_EDITOR_LOG) {
    process.stderr.write(`${req.method} ${url.pathname} ${req.headers.range ?? ''}\n`);
  }

  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE());
    return;
  }

  if (url.pathname === '/track') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(readTrackFile(TRACK)));
    return;
  }

  // Ranged so the browser can scrub without downloading the whole clip first.
  if (url.pathname === '/video') {
    const size = statSync(VIDEO).size;
    const range = req.headers.range;
    if (range) {
      const [s, e] = range.replace(/bytes=/, '').split('-');
      const start = parseInt(s, 10);
      const end = e ? parseInt(e, 10) : size - 1;
      res.writeHead(206, {
        'content-range': `bytes ${start}-${end}/${size}`,
        'accept-ranges': 'bytes',
        'content-length': end - start + 1,
        'content-type': 'video/mp4',
      });
      createReadStream(VIDEO, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { 'content-length': size, 'content-type': 'video/mp4' });
      createReadStream(VIDEO).pipe(res);
    }
    return;
  }

  if (url.pathname === '/save' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        const { events, duration } = JSON.parse(body);
        validateTrack(events);
        const r = writeTrackFile(TRACK, events, Number(duration) || 70, NOTE);
        process.stderr.write(
          `saved ${r.count} taps (${r.shaped} shaped) → ${TRACK}\n`,
        );
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...r }));
      } catch (err) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      }
    });
    return;
  }

  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, () => {
  const url = `http://localhost:${PORT}/`;
  process.stderr.write(
    `\nHaptic editor: ${url}\n` +
    `  Save writes ${TRACK.replace(ROOT + '/', '')} directly.\n` +
    `  Rebuild the app afterwards to feel it.  Ctrl-C to stop.\n\n`,
  );
  execFile('open', [url], () => {});
});
