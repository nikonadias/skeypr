// @ts-nocheck -- reads the catalog source with node's fs; those types are not in `types`.
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * The 1.0 pitch was "nothing leaves your phone". 1.1 has accounts, sync and
 * cloud AI, so a stray line of that copy is now a false claim in front of a
 * reviewer. This reads the catalog source and fails on the phrases that belong
 * to the old product, and on any key present in one language and not the other.
 */
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'translations.ts'), 'utf8');

function block(name) {
  const start = source.indexOf(`const ${name}`);
  const end = source.indexOf('} as const', start);
  const text = source.slice(start, end);
  const entries = new Map();
  for (const m of text.matchAll(/^\s+'([a-zA-Z0-9_.]+)':\s*'((?:[^'\\]|\\.)*)'/gm)) entries.set(m[1], m[2]);
  return entries;
}

const en = block('en');
const es = block('es');

const BANNED = [
  /no tracking/i,
  /never leaves/i,
  /no account/i,
  /no skeypr server/i,
  /nothing is sent anywhere/i,
  /sales copilot/i,
  /skeypr desk/i,
  /on-device ai/i,
  /sin cuenta/i,
  /nunca sale/i,
  /no rastrea/i,
];

describe('translations catalog', () => {
  it('parses both catalogs', () => {
    expect(en.size).toBeGreaterThan(300);
    expect(es.size).toBeGreaterThan(300);
  });

  it('has the same keys in English and Spanish', () => {
    const onlyEn = [...en.keys()].filter((k) => !es.has(k));
    const onlyEs = [...es.keys()].filter((k) => !en.has(k));
    expect({ onlyEn, onlyEs }).toEqual({ onlyEn: [], onlyEs: [] });
  });

  it('carries none of the 1.0 privacy-moat pitch', () => {
    const hits = [];
    for (const [catalog, name] of [
      [en, 'en'],
      [es, 'es'],
    ]) {
      for (const [key, value] of catalog) {
        for (const re of BANNED) if (re.test(value)) hits.push(`${name} ${key}: ${value}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('carries the tagline', () => {
    expect(en.get('brand.tagline')).toBe('Align your time with your goals.');
    expect(es.get('brand.tagline')).toBe('Alinea tu tiempo con tus metas.');
  });
});
