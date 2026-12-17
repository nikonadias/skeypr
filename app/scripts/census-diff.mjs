#!/usr/bin/env node
/**
 * The app-update data census, compared.
 *
 *   node scripts/census-diff.mjs before.json after.json
 *   npm run census:diff -- ~/Documents/SKeypr/census/before-1.1.json ~/Documents/SKeypr/census/after-1.1.json
 *
 * Both files are backups exported from Settings › Data & backup › Export
 * backup (a BackupBundle: {formatVersion, census, stores}). A bare census
 * ({takenAt, counts, integrity, …}) is accepted too.
 *
 * The rule (2026-08-29): no update ships when a count went DOWN, a frozen
 * store exists, or an integrity check fails in the "after" census — there is
 * no automatic "acceptable shrink". Exit 0 = safe to ship, 1 = blocked,
 * 2 = could not read the files.
 *
 * Mirrors censusPasses() in src/services/dataCensus.ts, on the exported
 * files instead of the live device.
 */
import { readFileSync } from 'node:fs';

function load(path) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    console.error(`cannot read ${path}: ${error.message}`);
    process.exit(2);
  }
  const census = parsed && typeof parsed === 'object' && parsed.census ? parsed.census : parsed;
  if (!census || typeof census !== 'object' || typeof census.counts !== 'object') {
    console.error(`${path} is not a Skeypr backup or census (no counts)`);
    process.exit(2);
  }
  return { census, stores: parsed.stores ?? null };
}

const [, , beforePath, afterPath] = process.argv;
if (!beforePath || !afterPath) {
  console.error('usage: census-diff.mjs before.json after.json');
  process.exit(2);
}

const before = load(beforePath);
const after = load(afterPath);

const labels = [...new Set([...Object.keys(before.census.counts), ...Object.keys(after.census.counts)])].sort();
const rows = labels.map((label) => {
  const b = before.census.counts[label] ?? 0;
  const a = after.census.counts[label] ?? 0;
  return { label, b, a, d: a - b };
});

const width = Math.max(12, ...labels.map((l) => l.length));
console.log(`Skeypr data census — before ${before.census.takenAt} (v${before.census.appVersion}) → after ${after.census.takenAt} (v${after.census.appVersion})`);
console.log('');
console.log(`${'count'.padEnd(width)}  before   after   delta`);
for (const r of rows) {
  const mark = r.d < 0 ? '  ◀ DROP' : r.d > 0 ? '  ▲' : '';
  console.log(`${r.label.padEnd(width)}  ${String(r.b).padStart(6)}  ${String(r.a).padStart(6)}  ${String(r.d).padStart(6)}${mark}`);
}

const drops = rows.filter((r) => r.d < 0);
const failedIntegrity = (after.census.integrity ?? []).filter((i) => !i.ok);
const faults = after.census.faults ?? [];
const quarantined = after.census.quarantined ?? [];

// Keys that existed before and are gone after — a renamed store that nobody migrated.
const beforeKeys = new Set((before.census.keys ?? []).filter((k) => k.present).map((k) => k.key));
const afterKeys = new Set((after.census.keys ?? []).filter((k) => k.present).map((k) => k.key));
const lostKeys = [...beforeKeys].filter((k) => !afterKeys.has(k));

console.log('');
for (const i of after.census.integrity ?? []) console.log(`[${i.ok ? 'ok ' : 'FAIL'}] ${i.label} — ${i.detail}`);
if (faults.length) {
  console.log('');
  console.log('FROZEN STORES in the after census:');
  for (const f of faults) console.log(`  ${f.key}: ${f.reason}`);
}
if (quarantined.length) {
  console.log('');
  console.log(`QUARANTINED BLOBS: ${quarantined.join(', ')}`);
}
if (lostKeys.length) {
  console.log('');
  console.log(`KEYS PRESENT BEFORE, ABSENT AFTER: ${lostKeys.join(', ')}`);
}

const blocked = drops.length > 0 || failedIntegrity.length > 0 || faults.length > 0 || lostKeys.length > 0;
console.log('');
if (blocked) {
  console.log('BLOCKED — do not ship. Every drop above needs a named reason, and a frozen or failing store needs a fix first.');
  process.exit(1);
}
console.log('PASS — nothing went down, nothing is frozen, integrity holds.');
