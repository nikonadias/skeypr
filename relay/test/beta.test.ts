import { beforeAll, describe, expect, it } from 'vitest';

import { apply, cleanEmail, decide, listed, originAllowed, validate } from '../src/beta';
import worker, { type Env } from '../src/index';
import { installTestJwks, MemoryConnectNamespace, MemoryKV, MemoryMeterNamespace, TEST_PROJECT } from './helpers';

/**
 * Beta testers by application from skeypr.com/beta (Eli, 2026-11-03). Pinned:
 * name and a real email are enough, every other answer is optional and capped,
 * one application per email, a decision is never reopened, only the site's
 * origin may post, the owner alone reads the list.
 */

beforeAll(async () => {
  await installTestJwks();
});

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    PAIRINGS: new MemoryKV() as unknown as KVNamespace,
    SESSION: {} as DurableObjectNamespace,
    METER: new MemoryMeterNamespace() as unknown as DurableObjectNamespace,
    CONNECT: new MemoryConnectNamespace() as unknown as DurableObjectNamespace,
    DRY_RUN: 'true',
    TOKEN_SECRET: 'test-token-secret',
    PAIR_SECRET: 'test-pair-secret',
    FIREBASE_PROJECT_ID: TEST_PROJECT,
    ...overrides,
  } as Env;
}

const post = (env: Env, body: unknown, origin = 'https://skeypr.com') =>
  worker.fetch(
    new Request('https://relay.test/beta/apply', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) }),
    
    env,
  );

describe('beta rules', () => {
  it('needs a name and a real email, nothing else', () => {
    expect(validate({ email: 'x', name: 'A' })).toMatchObject({ ok: false, error: 'missing_email' });
    expect(validate({ email: 'a@b.co', name: '  ' })).toMatchObject({ ok: false, error: 'missing_name' });
    const v = validate({ email: ' Eli@Example.com ', name: 'Eli' });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value).toMatchObject({ email: 'eli@example.com', name: 'Eli', does: '', phone: 'other' });
  });

  it('caps and cleans every answer', () => {
    const v = validate({ email: 'a@b.co', name: 'A\u0000B', week: 'x'.repeat(5000), phone: 'iphone' });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.value.name).toBe('AB');
      expect(v.value.week.length).toBe(1000);
      expect(v.value.phone).toBe('iphone');
    }
    expect(cleanEmail('no at sign')).toBeNull();
  });

  it('one per email; a decision is not reopened by applying again', () => {
    const v = validate({ email: 'a@b.co', name: 'A', want: 'first' });
    if (!v.ok) throw new Error('bad');
    let { book } = apply({}, v, 1000);
    const v2 = validate({ email: 'A@B.CO', name: 'A', want: 'second' });
    if (!v2.ok) throw new Error('bad');
    ({ book } = apply(book, v2, 2000));
    expect(Object.keys(book)).toEqual(['a@b.co']);
    expect(book['a@b.co']).toMatchObject({ want: 'second', at: 1000, status: 'pending' });
    book = decide(book, 'A@b.co', 'approved', 3000);
    ({ book } = apply(book, v, 4000));
    expect(book['a@b.co']).toMatchObject({ want: 'second', status: 'approved', decidedAt: 3000 });
    expect(listed(book)[0]!.email).toBe('a@b.co');
  });

  it('only the site and a local preview may post', () => {
    expect(originAllowed('https://skeypr.com')).toBe(true);
    expect(originAllowed('https://www.skeypr.com')).toBe(true);
    expect(originAllowed('http://localhost:18778')).toBe(true);
    expect(originAllowed('https://evil.skeypr.com.test')).toBe(false);
    expect(originAllowed(null)).toBe(false);
  });
});

describe('beta routes', () => {
  it('accepts an application from the site, and the owner reads it', async () => {
    const env = makeEnv();
    const res = await post(env, { email: 'tester@example.com', name: 'Tester', phone: 'iphone', want: 'plan my week' });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://skeypr.com');
    expect(await res.json()).toMatchObject({ ok: true, status: 'pending' });

    const anon = await worker.fetch(new Request('https://relay.test/admin/beta-applications'), env);
    expect(anon.status).toBe(401);
    const list = await worker.fetch(new Request('https://relay.test/admin/beta-applications', { headers: { authorization: 'Bearer test-pair-secret' } }), env);
    expect(list.status).toBe(200);
    const body = (await list.json()) as { applications: { email: string; want: string }[] };
    expect(body.applications).toHaveLength(1);
    expect(body.applications).toMatchObject([{ email: 'tester@example.com', want: 'plan my week' }]);

    const decided = await worker.fetch(
      new Request('https://relay.test/admin/beta-decide', { method: 'POST', headers: { authorization: 'Bearer test-pair-secret', 'content-type': 'application/json' }, body: JSON.stringify({ email: 'Tester@example.com', status: 'approved' }) }),
      
      env,
    );
    expect(await decided.json()).toMatchObject({ application: { status: 'approved' } });
  });

  it('refuses another origin, a bad body and a missing name', async () => {
    const env = makeEnv();
    expect((await post(env, { email: 'a@b.co', name: 'A' }, 'https://other.example')).status).toBe(403);
    expect((await post(env, { email: 'nope', name: 'A' })).status).toBe(400);
    expect((await post(env, { email: 'a@b.co' })).status).toBe(400);
  });

  it('answers the preflight for the site only', async () => {
    const env = makeEnv();
    const ok = await worker.fetch(new Request('https://relay.test/beta/apply', { method: 'OPTIONS', headers: { origin: 'https://www.skeypr.com' } }), env);
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-methods')).toContain('POST');
    const no = await worker.fetch(new Request('https://relay.test/beta/apply', { method: 'OPTIONS', headers: { origin: 'https://other.example' } }), env);
    expect(no.status).toBe(403);
  });
});
