#!/usr/bin/env node
/**
 * capture-audit — replay a phrase table through the app's real capture code
 * and print what every phrase turns into. This is the layer 411 green tests
 * never gave us: the parser exercised in the user's words, counted.
 *
 *   npm run capture:audit                     # deterministic parser, typed + voice paths
 *   npm run capture:audit -- --expect         # exit 1 on any mismatch with scripts/lib/capture-phrases.json
 *   npm run capture:audit -- --now "2026-09-21T10:00:00"
 *   npm run capture:audit -- --cloud          # also send each phrase through the live relay
 *   npm run capture:audit -- --cloud --model reason   # force a model: capture | reason | auto (default)
 *   npm run capture:audit -- --phrases my.json        # another phrase table, same shape
 *
 * --cloud needs a Firebase test account and the project's web API key:
 *   AUDIT_EMAIL, AUDIT_PASSWORD, EXPO_PUBLIC_FIREBASE_API_KEY (read from .env too)
 *   RELAY_URL (optional, defaults to production)
 *
 * The TypeScript sources are loaded through tsx, so what runs here is the same
 * code the app ships — no copy of the parser lives in this script.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { register as registerCjs } from 'tsx/cjs/api';
import { tsImport } from 'tsx/esm/api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

// --- args -------------------------------------------------------------------
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const wantExpect = flag('expect');
const wantCloud = flag('cloud');
const nowArg = opt('now');
// auto = what the app does: the reasoning model for lists and long entries.
const modelArg = opt('model') ?? 'auto';

// A fixed "now" makes the table reproducible: every relative date in the
// parser goes through `new Date()` / `Date.now()`.
if (nowArg) {
  const fixed = new Date(nowArg).getTime();
  if (Number.isNaN(fixed)) {
    console.error(`--now: cannot parse "${nowArg}"`);
    process.exit(2);
  }
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : [fixed]));
    }
    static now() {
      return fixed;
    }
  }
  globalThis.Date = FixedDate;
}

// --- load the app code ------------------------------------------------------
// The package is CommonJS, so node lowers the TypeScript to require() calls;
// the CJS hook resolves those (`./captureText` → .ts) and tsImport handles the
// entry points and the `@/` path alias from tsconfig.
registerCjs();
const mod = (p) => tsImport(pathToFileURL(path.join(root, p)).href, import.meta.url);
const { heuristicClassifyMulti, parserOutOfDepth } = await mod('src/ai/classify.ts');
const { heuristicCapture } = await mod('src/ai/captureText.ts');
const { isHardCapture } = await mod('src/ai/nameList.ts');
const { buildSystemPrompt, CAPTURE_JSON_SCHEMA, normalizeCloudItems } = await mod('src/ai/captureSchema.ts');

// --phrases <file> swaps in another table (same shape) without touching the pinned one.
const tablePath = opt('phrases') ? path.resolve(opt('phrases')) : path.join(root, 'scripts/lib/capture-phrases.json');
const table = JSON.parse(readFileSync(tablePath, 'utf8'));
const now = new Date();

// --- formatting -------------------------------------------------------------
const pad2 = (n) => String(n).padStart(2, '0');
const clockOf = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const localDate = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function seriesFires(item) {
  if (!item.customInterval || !item.until || !item.date || !item.time) return null;
  const [h, m] = item.time.split(':').map(Number);
  const start = localDate(item.date);
  start.setHours(h, m, 0, 0);
  const step = item.customInterval * (item.customUnit === 'hours' ? 60 : 1) * 60_000;
  const until = new Date(item.until);
  if (until <= start) return 0;
  return Math.floor((until - start) / step);
}

function describe(item) {
  if (!item) return '—';
  const t = item.type ?? item.kind;
  if (t === 'ramble' || t === 'note') return `note “${(item.content ?? '').slice(0, 40)}”`;
  if (t === 'task') return `task “${item.title}”${item.date ? ` · ${item.date}` : ''}`;
  if (t === 'contact') return `contact ${item.name}`;
  if (t === 'event') {
    const wd = item.weekdays?.length ? ` · ${item.weekdays.map((d) => DAY[d]).join(' ')}` : '';
    return `event “${item.title}” · ${item.date} ${clockOf(new Date(0, 0, 0, Math.floor(item.startTime), Math.round((item.startTime % 1) * 60)))} · ${item.duration}h${wd}`;
  }
  // reminder
  let rep = '';
  if (item.customInterval) {
    const until = item.until ? new Date(item.until) : null;
    const fires = seriesFires(item);
    rep = ` · every ${item.customInterval} ${item.customUnit === 'hours' ? 'h' : 'min'}${until ? ` until ${clockOf(until)}` : ' (open)'}${fires !== null ? ` (${fires} fires)` : ''}`;
  } else if (item.weekdays?.length) rep = ` · ${item.recurrence ?? 'weekly'} ${item.weekdays.map((d) => DAY[d]).join(' ')}`;
  else if (item.recurrence && item.recurrence !== 'once') rep = ` · ${item.recurrence}`;
  return `reminder “${item.title}” · ${item.date} ${item.time}${rep}${item.tone === 'alarm' ? ' · alarm' : ''}`;
}

// --- expectation matching ---------------------------------------------------
function check(items, expect, fires) {
  const problems = [];
  const type = expect.type;
  const item = items.find((i) => (i.type ?? i.kind) === type);
  if (!item) {
    problems.push(`no ${type} item (got ${items.map((i) => i.type ?? i.kind).join(', ') || 'nothing'})`);
    return problems;
  }
  for (const [key, want] of Object.entries(expect)) {
    if (key === 'type') continue;
    // How many items of the expected type: a list of three people is three contacts.
    if (key === 'count') {
      const got = items.filter((i) => (i.type ?? i.kind) === type).length;
      if (got !== want) problems.push(`${got} ${type} items ≠ ${want}`);
      continue;
    }
    // The names (or titles) of every item of that type, in order.
    if (key === 'names') {
      const got = items.filter((i) => (i.type ?? i.kind) === type).map((i) => i.name ?? i.title);
      if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`names ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
      continue;
    }
    if (key === 'untilMinutesFromNow') {
      const until = item.until ? new Date(item.until) : null;
      if (!until) problems.push('no until');
      else if (Math.abs(until - now - want * 60_000) > 90_000) problems.push(`until ${clockOf(until)} is not ${want} min from now`);
      continue;
    }
    if (key === 'untilClock') {
      const until = item.until ? new Date(item.until) : null;
      if (!until) problems.push('no until');
      else if (clockOf(until) !== want) problems.push(`until ${clockOf(until)} ≠ ${want}`);
      continue;
    }
    if (key === 'weekday') {
      if (!item.date) problems.push('no date');
      else if (localDate(item.date).getDay() !== want) problems.push(`date ${item.date} is a ${DAY[localDate(item.date).getDay()]}, wanted ${DAY[want]}`);
      continue;
    }
    if (key === 'dateOffsetDays') {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + want);
      const ymd = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      if (item.date !== ymd) problems.push(`date ${item.date} ≠ ${ymd}`);
      continue;
    }
    const got = item[key];
    if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${key} ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
  }
  if (fires !== undefined) {
    const got = seriesFires(item);
    if (got !== fires) problems.push(`${got} fires ≠ ${fires}`);
  }
  return problems;
}

// --- cloud (optional) --------------------------------------------------------
function loadDotEnv() {
  const p = path.join(root, '.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"#]*)"?\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim();
  }
}

async function cloudSession() {
  loadDotEnv();
  const apiKey = process.env.EXPO_PUBLIC_FIREBASE_API_KEY;
  const email = process.env.AUDIT_EMAIL;
  const password = process.env.AUDIT_PASSWORD;
  const relay = process.env.RELAY_URL ?? 'https://skeypr-relay.skeypr.workers.dev';
  if (!apiKey || !email || !password) {
    throw new Error('--cloud needs EXPO_PUBLIC_FIREBASE_API_KEY, AUDIT_EMAIL and AUDIT_PASSWORD');
  }
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const body = await res.json();
  if (!res.ok || !body.idToken) throw new Error(`sign-in failed: ${JSON.stringify(body.error ?? body)}`);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    relay,
    async classify(text) {
      const r = await fetch(`${relay}/ai/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${body.idToken}` },
        body: JSON.stringify({
          model: modelFor(text),
          system: buildSystemPrompt(now, timezone),
          messages: [{ role: 'user', content: text }],
          maxOutputTokens: modelFor(text) === 'skeypr-reason' ? 2048 : 1024,
          temperature: 0,
          json: true,
          jsonSchema: CAPTURE_JSON_SCHEMA,
        }),
      });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) return { error: `${r.status} ${out.error ?? ''}`.trim(), allowance: out.allowance ?? out };
      let items = [];
      try {
        items = normalizeCloudItems(JSON.parse(out.text).items ?? [], now);
      } catch {
        return { error: 'unparseable completion', raw: out.text };
      }
      return { items, servedBy: out.servedBy, allowance: out.allowance ?? out.usage };
    },
  };
}

// --- run -------------------------------------------------------------------
function modelFor(text) {
  if (modelArg === 'reason') return 'skeypr-reason';
  if (modelArg === 'capture') return 'skeypr-capture';
  return isHardCapture(text) ? 'skeypr-reason' : 'skeypr-capture';
}

const cloud = wantCloud ? await cloudSession() : null;
let failures = 0;
let cloudAsked = 0;
let cloudFailures = 0;
console.log(`capture-audit · now ${now.toString()}${cloud ? ` · relay ${cloud.relay}` : ''}\n`);

for (const row of table.phrases) {
  const typed = heuristicClassifyMulti(row.text);
  const voice = heuristicCapture(row.text);
  const problems = row.expect ? check(typed, row.expect, row.fires) : [];
  const mark = problems.length ? '✘' : '✔';
  if (problems.length) failures++;
  console.log(`${mark} ${row.text}`);
  console.log(`    typed: ${typed.map(describe).join(' | ')}${parserOutOfDepth(row.text, typed) ? '   [out of depth → cloud]' : ''}`);
  console.log(`    voice: ${describe(voice)}`);
  if (cloud) {
    const c = await cloud.classify(row.text);
    if (c.error) console.log(`    cloud: ✘ ${c.error}${c.allowance ? ` ${JSON.stringify(c.allowance)}` : ''}`);
    else {
      const left = c.allowance?.remaining ?? c.allowance?.remainingToday;
      // `cloudExpect` is what only the model can deliver ("remind me to call each of them").
      const want = row.cloudExpect ?? row.expect;
      const cloudProblems = want ? check(c.items, want, row.cloudExpect ? undefined : row.fires) : [];
      cloudAsked++;
      if (cloudProblems.length) cloudFailures++;
      console.log(`    cloud: ${cloudProblems.length ? '✘' : '✔'} ${c.items.map(describe).join(' | ') || '—'} · ${modelFor(row.text)}${c.servedBy ? ` → ${c.servedBy}` : ''}${left !== undefined ? ` · ${left} left` : ''}`);
      for (const p of cloudProblems) console.log(`      ↳ cloud: ${p}`);
    }
  }
  for (const p of problems) console.log(`    ↳ ${p}`);
}

console.log(`\n${table.phrases.length - failures}/${table.phrases.length} phrases match the table.`);
if (cloud) console.log(`${cloudAsked - cloudFailures}/${cloudAsked} cloud answers match (model: ${modelArg}).`);
if (wantExpect && failures) process.exit(1);
