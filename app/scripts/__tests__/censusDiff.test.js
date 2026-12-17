/**
 * scripts/census-diff.mjs is the ship gate run on two exported backups. Pin
 * its verdicts: a pure gain passes, any drop blocks, a frozen store blocks,
 * a lost key blocks, and junk input is a usage error rather than a pass.
 *
 * Plain JS on purpose: the app's tsconfig has no Node types, and this test is
 * about a Node script, not the app.
 */
/* global describe, it, expect, __dirname */
const { execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const SCRIPT = join(__dirname, '..', 'census-diff.mjs');

function census(counts, extra = {}) {
  return {
    formatVersion: 1,
    census: {
      takenAt: '2026-09-20T00:00:00.000Z',
      appVersion: '1.1.0',
      keys: Object.keys(counts).map((k) => ({ key: `skeypr_${k}`, present: true, bytes: 10, version: 1 })),
      counts,
      integrity: [{ label: 'every contact belongs to a real list', ok: true, detail: 'ok' }],
      faults: [],
      quarantined: [],
      ...extra,
    },
    stores: {},
  };
}

function run(before, after) {
  const dir = mkdtempSync(join(tmpdir(), 'census-'));
  const b = join(dir, 'before.json');
  const a = join(dir, 'after.json');
  writeFileSync(b, typeof before === 'string' ? before : JSON.stringify(before));
  writeFileSync(a, typeof after === 'string' ? after : JSON.stringify(after));
  try {
    return { code: 0, out: execFileSync('node', [SCRIPT, b, a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (error) {
    return { code: error.status, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
}

describe('census-diff', () => {
  it('passes when nothing went down', () => {
    const r = run(census({ events: 10, reminders: 3 }), census({ events: 12, reminders: 3, habits: 1 }));
    expect(r.code).toBe(0);
    expect(r.out).toContain('PASS');
    expect(r.out).toMatch(/events\s+10\s+12\s+2/);
  });

  it('blocks on any drop and names it', () => {
    const r = run(census({ events: 10, reminders: 3 }), census({ events: 10, reminders: 2 }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('DROP');
    expect(r.out).toContain('BLOCKED');
  });

  it('blocks on a frozen store or a failed integrity check even with equal counts', () => {
    const frozen = run(
      census({ events: 1 }),
      census({ events: 1 }, { faults: [{ key: 'skeypr_events', reason: 'JSON.parse failed' }] }),
    );
    expect(frozen.code).toBe(1);
    expect(frozen.out).toContain('FROZEN');
    const failing = run(
      census({ events: 1 }),
      census({ events: 1 }, { integrity: [{ label: 'x', ok: false, detail: '2 orphaned contact(s)' }] }),
    );
    expect(failing.code).toBe(1);
    expect(failing.out).toContain('[FAIL]');
  });

  it('blocks when a key that existed before is gone after', () => {
    const r = run(census({ events: 1, habits: 2 }), census({ events: 1 }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('skeypr_habits');
  });

  it('refuses files that are not censuses', () => {
    expect(run('not json', census({ events: 1 })).code).toBe(2);
    expect(run({ hello: 1 }, census({ events: 1 })).code).toBe(2);
  });
});
