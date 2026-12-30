import { beforeAll, describe, expect, it } from 'vitest';

import { claimGoal, goalStanding } from '../src/goals';
import worker, { type Env } from '../src/index';
import { capsFromEnv, emptyState } from '../src/metering';
import { app, makeEnv, setPlus } from './controlHelpers';
import { idToken, installTestJwks, MemoryMeterNamespace } from './helpers';

/**
 * The free goal taste: one goal planned free, then Plus. What is
 * pinned: the count lives on the relay per account, so a new sign in (a
 * reinstall, a second phone) sees the same count; re-planning a claimed goal
 * is free; Plus and EVERYONE_PLUS never spend it; the limit is a var.
 */

beforeAll(installTestJwks);

function envWith(vars: Record<string, string> = {}): Env {
  return { ...makeEnv(), ...vars, METER: new MemoryMeterNamespace(vars) as unknown as DurableObjectNamespace };
}

describe('claimGoal (pure)', () => {
  const now = Date.UTC(2027, 0, 5);

  it('spends the taste once, then refuses a second goal', () => {
    const first = claimGoal(emptyState(now), 'g1', 'free', 1);
    expect(first.reply).toEqual({ ok: true, tier: 'free', goals: { used: 1, limit: 1 } });
    const again = claimGoal(first.state, 'g1', 'free', 1);
    expect(again.reply.ok).toBe(true);
    expect(again.state).toBe(first.state);
    const second = claimGoal(first.state, 'g2', 'free', 1);
    expect(second.reply).toEqual({ ok: false, reason: 'plus_required', tier: 'free', goals: { used: 1, limit: 1 } });
  });

  it('Plus plans anything and keeps the taste untouched', () => {
    const out = claimGoal(emptyState(now), 'g1', 'plus', 1);
    expect(out.reply.ok).toBe(true);
    expect(goalStanding(out.state, 1).used).toBe(0);
  });

  it('a limit of zero means no free goal at all', () => {
    expect(claimGoal(emptyState(now), 'g1', 'free', 0).reply.ok).toBe(false);
  });

  it('FREE_PLANNED_GOALS is read from the env, 1 when unset or junk, 0 allowed', () => {
    expect(capsFromEnv({}).freePlannedGoals).toBe(1);
    expect(capsFromEnv({ FREE_PLANNED_GOALS: '3' }).freePlannedGoals).toBe(3);
    expect(capsFromEnv({ FREE_PLANNED_GOALS: '0' }).freePlannedGoals).toBe(0);
    expect(capsFromEnv({ FREE_PLANNED_GOALS: 'lots' }).freePlannedGoals).toBe(1);
  });
});

describe('POST /me/goals/claim', () => {
  it('a free account plans one goal, re-plans it, and is refused the second with 402', async () => {
    const env = envWith();
    await setPlus(env, 'gf1', 'free');
    const one = await app(env, 'gf1', 'POST', '/me/goals/claim', { goalId: '1767600000000_1' });
    expect(one.status).toBe(200);
    expect(one.body.goals).toEqual({ used: 1, limit: 1 });
    expect((await app(env, 'gf1', 'POST', '/me/goals/claim', { goalId: '1767600000000_1' })).status).toBe(200);
    const two = await app(env, 'gf1', 'POST', '/me/goals/claim', { goalId: '1767600000000_2' });
    expect(two.status).toBe(402);
    expect(two.body.error).toBe('plus_required');
  });

  it('the count follows the account: a fresh sign in (reinstall, second phone) is still refused', async () => {
    const env = envWith();
    await setPlus(env, 'gf2', 'free');
    await app(env, 'gf2', 'POST', '/me/goals/claim', { goalId: 'a1' });
    const fresh = await idToken('gf2', { claims: { auth_time: Math.floor(Date.now() / 1000) } });
    const res = await app(env, 'gf2', 'POST', '/me/goals/claim', { goalId: 'b2' }, fresh);
    expect(res.status).toBe(402);
    const me = await app(env, 'gf2', 'GET', '/me');
    expect(me.body.goals).toEqual({ used: 1, limit: 1 });
  });

  it('Plus plans every goal; a lapse brings the refusal back with the taste still spent only once', async () => {
    const env = envWith();
    await setPlus(env, 'gp1', 'plus');
    for (const id of ['p1', 'p2', 'p3']) expect((await app(env, 'gp1', 'POST', '/me/goals/claim', { goalId: id })).status).toBe(200);
    await setPlus(env, 'gp1', 'lapsed');
    expect((await app(env, 'gp1', 'POST', '/me/goals/claim', { goalId: 'p4' })).status).toBe(200);
    expect((await app(env, 'gp1', 'POST', '/me/goals/claim', { goalId: 'p5' })).status).toBe(402);
  });

  it('EVERYONE_PLUS lets every account plan every goal', async () => {
    const env = envWith({ EVERYONE_PLUS: 'true' });
    for (const id of ['e1', 'e2', 'e3']) expect((await app(env, 'ge1', 'POST', '/me/goals/claim', { goalId: id })).status).toBe(200);
  });

  it('FREE_PLANNED_GOALS sets the taste', async () => {
    const env = envWith({ FREE_PLANNED_GOALS: '2' });
    expect((await app(env, 'gv1', 'POST', '/me/goals/claim', { goalId: 'v1' })).status).toBe(200);
    expect((await app(env, 'gv1', 'POST', '/me/goals/claim', { goalId: 'v2' })).status).toBe(200);
    expect((await app(env, 'gv1', 'POST', '/me/goals/claim', { goalId: 'v3' })).status).toBe(402);
  });

  it('refuses a missing or odd goal id, and an unsigned request', async () => {
    const env = envWith();
    expect((await app(env, 'gb1', 'POST', '/me/goals/claim', {})).status).toBe(400);
    expect((await app(env, 'gb1', 'POST', '/me/goals/claim', { goalId: 'x'.repeat(65) })).status).toBe(400);
    expect((await app(env, 'gb1', 'POST', '/me/goals/claim', { goalId: 'a b' })).status).toBe(400);
    const anon = await worker.fetch(
      new Request('https://relay.test/me/goals/claim', { method: 'POST', body: JSON.stringify({ goalId: 'a' }) }),
      env,
    );
    expect(anon.status).toBe(401);
  });
});
