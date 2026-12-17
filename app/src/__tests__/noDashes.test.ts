// @ts-nocheck: a node test; the app's tsconfig carries no node types.
import fs from 'node:fs';
import path from 'node:path';

/**
 * The rule (Eli, 2026-11-01): nothing a person reads in Skeypr uses a dash as
 * punctuation. No em dash, no en dash, no spaced hyphen, in any language.
 * Hyphens inside real words and the minus glyph on a stepper are fine.
 */
const DASH = /[\u2014\u2013]| - /;

describe('no dashes', () => {
  it('holds for every string in the catalog', () => {
    const src = fs.readFileSync(path.join(__dirname, '../lib/translations.ts'), 'utf8');
    const strings = [...src.matchAll(/^\s*'[^']+':\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"),?\s*$/gm)].map((m) => m[1] ?? m[2] ?? '');
    expect(strings.length).toBeGreaterThan(1500);
    expect(strings.filter((s) => DASH.test(s))).toEqual([]);
  });

  it('holds for text written straight into a screen', () => {
    const roots = ['../app', '../screens', '../components'].map((d) => path.join(__dirname, d));
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) {
          if (f.name !== '__tests__') walk(p);
        } else if (f.name.endsWith('.tsx')) {
          for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
            if (line.trim().startsWith('*') || line.trim().startsWith('//') || line.includes('{/*')) continue;
            if (/>[^<{]*[\u2014\u2013][^<{]*</.test(line) || /['"`][^'"`]*[\u2014\u2013][^'"`]*['"`]/.test(line)) bad.push(`${f.name}: ${line.trim()}`);
          }
        }
      }
    };
    roots.forEach(walk);
    expect(bad).toEqual([]);
  });
});
