#!/usr/bin/env node
/**
 * Build and publish a language pack for the Skeypr app.
 *
 *   node scripts/i18n-build.mjs pt "Portuguese" [--date-lang es] [--relay https://mcp.skeypr.com]
 *
 * Reads the English catalog out of ../skeypr-app/src/lib/translations.ts,
 * fetches the pack already published (if any) so only missing keys are
 * translated, asks POST /admin/i18n/translate in slices of sixty, and PUTs
 * the pack. The owner secret comes from ~/.skeypr/pair-secret.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [code, language, ...rest] = process.argv.slice(2);
if (!code || !language) {
  console.error('usage: node scripts/i18n-build.mjs <code> "<Language name>" [--date-lang en|es] [--relay url]');
  process.exit(2);
}
const flag = (name, fallback) => {
  const i = rest.indexOf(name);
  return i >= 0 && rest[i + 1] ? rest[i + 1] : fallback;
};
const RELAY = flag('--relay', process.env.RELAY ?? 'https://mcp.skeypr.com');
const DATE_LANG = flag('--date-lang', 'en');
const SECRET = fs.readFileSync(path.join(os.homedir(), '.skeypr', 'pair-secret'), 'utf8').trim();

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.resolve(here, '..', '..', 'skeypr-app', 'src', 'lib', 'translations.ts');
const source = fs.readFileSync(catalogPath, 'utf8');
const enStart = source.indexOf('const en = {');
const enEnd = source.indexOf('const es: Catalog', enStart);
const enBlock = source.slice(enStart, enEnd);

/** 'key': 'value' lines; the value is a TS single-quoted string with \' escapes. */
const en = {};
const re = /^\s*'([^']+)':\s*'((?:[^'\\]|\\.)*)',?\s*(?:\/\/.*)?$/gm;
let m;
while ((m = re.exec(enBlock))) en[m[1]] = m[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
const keys = Object.keys(en);
console.log(`${keys.length} English strings`);

const headers = { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` };
const existing = await fetch(`${RELAY}/i18n/${code}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
// --force starts over, for when the English itself changed.
const strings = rest.includes('--force') ? {} : { ...(existing?.strings ?? {}) };
const todo = keys.filter((k) => !strings[k]);
console.log(`${Object.keys(strings).length} already published, ${todo.length} to translate`);

/**
 * One batch; a reply that is not clean JSON (a stray quote, a long batch cut
 * off) splits it in two and tries again. A single string that still fails is
 * skipped and falls back to English in the app, rather than losing the pack.
 */
const skipped = [];
async function translate(batch) {
  const slice = Object.fromEntries(batch.map((k) => [k, en[k]]));
  const res = await fetch(`${RELAY}/admin/i18n/translate`, { method: 'POST', headers, body: JSON.stringify({ target: code, language, entries: slice }) });
  const body = await res.json().catch(() => ({}));
  if (res.ok && body.ok) {
    Object.assign(strings, body.translated);
    if (body.missing?.length) await translate(body.missing.length < batch.length ? body.missing : []);
    return;
  }
  if (res.status !== 502) {
    console.error(`stopped: ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
    process.exit(1);
  }
  if (batch.length === 1) {
    skipped.push(batch[0]);
    return;
  }
  const mid = Math.ceil(batch.length / 2);
  await translate(batch.slice(0, mid));
  await translate(batch.slice(mid));
}

for (let i = 0; i < todo.length; i += 60) {
  await translate(todo.slice(i, i + 60));
  console.log(`slice ${i / 60 + 1}/${Math.ceil(todo.length / 60)}: ${Object.keys(strings).length} strings so far`);
}
if (skipped.length) console.log(`skipped, English in the app: ${skipped.join(', ')}`);

const put = await fetch(`${RELAY}/admin/i18n/${code}`, { method: 'PUT', headers, body: JSON.stringify({ dateLang: DATE_LANG, strings }) });
console.log('publish', put.status, await put.text());
