// @ts-nocheck -- node's fs/path types are not in this project's `types`; this
// test only reads source files and runs under jest's node runtime.
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Every `Stack.Screen` declared in the root layout must have a route file.
 * Three dead declarations (scripts, roleplay, coach) survived the 08-23 cut for
 * a month because nothing checked; a stale name is a navigation target that
 * renders nothing.
 */
const fs = require('node:fs');
const path = require('node:path');

const appDir = path.join(__dirname, '..', 'app');

function routeExists(name) {
  const base = path.join(appDir, name);
  if (fs.existsSync(`${base}.tsx`) || fs.existsSync(`${base}.ts`)) return true;
  return fs.existsSync(base) && fs.statSync(base).isDirectory();
}

describe('root Stack.Screen declarations', () => {
  const source = fs.readFileSync(path.join(appDir, '_layout.tsx'), 'utf8');
  const names = [...source.matchAll(/<Stack\.Screen\s+name="([^"]+)"/g)].map((m) => m[1]);

  it('declares the routes the app actually has', () => {
    expect(names.length).toBeGreaterThan(5);
    expect(names.filter((n) => !routeExists(n))).toEqual([]);
  });

  it('every modal route can be left: it renders a close, a done, or a back', () => {
    const modals = [...source.matchAll(/<Stack\.Screen\s+name="([^"]+)"\s+options=\{\{\s*presentation:\s*'modal'/g)].map((m) => m[1]);
    const missing = modals.filter((n) => {
      const file = path.join(appDir, `${n}.tsx`);
      if (!fs.existsSync(file)) return true;
      let src = fs.readFileSync(file, 'utf8');
      // A route that only redirects has no chrome of its own and needs none.
      if (/<Redirect\b/.test(src)) return false;
      // A thin route file hands the whole screen to src/screens: the way out is there.
      for (const m of src.matchAll(/from '@\/screens\/(\w+)'/g)) {
        const screen = path.join(appDir, '..', 'screens', `${m[1]}.tsx`);
        if (fs.existsSync(screen)) src += fs.readFileSync(screen, 'utf8');
      }
      return !/BackLink|SheetHeader|common\.close|common\.done|router\.back\(\)|onBack=|goBack\(/.test(src);
    });
    expect(missing).toEqual([]);
  });
});
