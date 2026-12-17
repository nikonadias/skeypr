import { beforeAll, describe, expect, it } from 'vitest';

import { apply, cleanNote, decide, listed, NOTE_MAX } from '../src/applications';
import worker, { type Env } from '../src/index';
import { idToken, installTestJwks, MemoryConnectNamespace, MemoryKV, MemoryMeterNamespace, TEST_PROJECT } from './helpers';

/**
 * Skeypr Plus by application while Skeypr is free. What is pinned: asking
 * queues one application per account, the owner alone can read the list,
 * granting Plus answers it, a decision is never reopened by asking again,
 * account deletion forgets it, and free accounts are no longer held to a
 * taste-sized daily count while the per-account spend ceiling still holds.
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
  };
}


async function call(env: Env, path: string, init: RequestInit & { token?: string; owner?: boolean } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.owner) headers.Authorization = `Bearer ${env.PAIR_SECRET}`;
  const res = await worker.fetch(new Request(`https://relay.test${path}`, { ...init, headers }), env);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
}

describe('the application book (pure)', () => {
  it('cleans and caps the note', () => {
    expect(cleanNote('  hi\u0007 there  ')).toBe('hi there');
    expect(cleanNote('x'.repeat(NOTE_MAX + 50))).toHaveLength(NOTE_MAX);
    expect(cleanNote(42)).toBe('');
  });

  it('keeps the first date on a re-ask and never reopens a decision', () => {
    let { book } = apply({}, { uid: 'a', email: null, note: 'one' }, 100);
    ({ book } = apply(book, { uid: 'a', email: null, note: 'two' }, 200));
    expect(book.a).toMatchObject({ note: 'two', at: 100, status: 'pending' });
    book = decide(book, 'a', 'declined', 300);
    const again = apply(book, { uid: 'a', email: null, note: 'three' }, 400);
    expect(again.application).toMatchObject({ status: 'declined', note: 'two' });
  });

  it('lists waiting first, oldest first', () => {
    let { book } = apply({}, { uid: 'late', email: null, note: '' }, 300);
    ({ book } = apply(book, { uid: 'early', email: null, note: '' }, 100));
    ({ book } = apply(book, { uid: 'done', email: null, note: '' }, 50));
    book = decide(book, 'done', 'approved', 400);
    expect(listed(book).map((a) => a.uid)).toEqual(['early', 'late', 'done']);
  });
});

describe('POST /me/plus-application and the owner routes', () => {
  it('queues an application, shows it on /me, and granting Plus answers it', async () => {
    const env = makeEnv();
    const token = await idToken('ap1');

    const asked = await call(env, '/me/plus-application', { method: 'POST', token, body: JSON.stringify({ note: 'Claude on my calendar' }) });
    expect(asked.status).toBe(200);
    expect(asked.body.application.status).toBe('pending');

    const me = await call(env, '/me', { token });
    expect(me.body.application.status).toBe('pending');
    expect(me.body.tier).toBe('free');

    const list = await call(env, '/admin/applications', { owner: true });
    expect(list.body.applications).toHaveLength(1);
    expect(list.body.applications[0]).toMatchObject({ uid: 'ap1', email: 'ap1@example.test', note: 'Claude on my calendar' });

    const granted = await call(env, '/admin/tier', { method: 'POST', owner: true, body: JSON.stringify({ uid: 'ap1', tier: 'plus' }) });
    expect(granted.body.application.status).toBe('approved');

    const after = await call(env, '/me', { token });
    expect(after.body.tier).toBe('plus');
    expect(after.body.application.status).toBe('approved');

    const reask = await call(env, '/me/plus-application', { method: 'POST', token, body: '{}' });
    expect(reask.body.alreadyPlus).toBe(true);
  });

  it('an owner can decline, and the list is owner-only', async () => {
    const env = makeEnv();
    const token = await idToken('ap2');
    await call(env, '/me/plus-application', { method: 'POST', token, body: '{}' });
    expect((await call(env, '/admin/applications', { token })).status).toBe(401);
    expect((await call(env, '/admin/applications')).status).toBe(401);
    const declined = await call(env, '/admin/tier', { method: 'POST', owner: true, body: JSON.stringify({ uid: 'ap2', tier: 'free', decline: true }) });
    expect(declined.body.application.status).toBe('declined');
  });

  it('asking needs an account, and deleting the account forgets the application', async () => {
    const env = makeEnv();
    expect((await call(env, '/me/plus-application', { method: 'POST', body: '{}' })).status).toBe(401);
    const token = await idToken('ap3');
    await call(env, '/me/plus-application', { method: 'POST', token, body: '{}' });
    await call(env, '/me', { method: 'DELETE', token: await idToken('ap3', { claims: { auth_time: Math.floor(Date.now() / 1000) - 30 } }) });
    expect((await call(env, '/admin/applications', { owner: true })).body.applications).toHaveLength(0);
  });

  it('free accounts get the new ceiling, not a taste', async () => {
    const env = makeEnv();
    const me = await call(env, '/me', { token: await idToken('ap4') });
    expect(me.body.usage.limit).toBe(200);
  });
});
