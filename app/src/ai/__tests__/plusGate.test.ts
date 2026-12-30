import { makeSteps } from '@/lib/goals';
import { PLUS_POLICY, isPlusFeature } from '@/lib/plusPolicy';
import type { Goal, GoalStep } from '@/state/RambleContext';

import { PLUS_REQUIRED_TO_MODEL, runGoalTool, type GoalControls } from '../goalTools';
import { claimGoalPlan, fetchMe } from '../relayAccount';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/**
 * Skeypr Plus: one goal planned free, then the paywall. The relay
 * keeps the count; these pin the phone's half: a refusal saves nothing and
 * opens the options, a yes saves as before, and a broken check never locks
 * anyone out.
 */

function controls(claim?: GoalControls['claimPlan']) {
  const goal: Goal = { id: 'g1', text: 'Run a half marathon', createdAt: '2027-01-01T00:00:00.000Z' };
  let steps: GoalStep[] = [];
  const needPlus = jest.fn();
  const ctl: GoalControls = {
    goals: () => [goal],
    steps: () => steps,
    addGoal: () => null,
    removeGoal: () => undefined,
    addSteps: (goalId, list) => {
      const made = makeSteps(goalId, list, () => `s${steps.length + 1}`);
      steps = [...steps, ...made];
      return made;
    },
    updateStep: () => undefined,
    removeSteps: () => undefined,
    restoreSteps: () => undefined,
    elements: [],
    events: [],
    sessions: [],
    createEvent: async () => ({ id: null }),
    ...(claim ? { claimPlan: claim, needPlus } : {}),
  };
  return { ctl, needPlus, steps: () => steps };
}

const PLAN = { goal_id: 'g1', steps: [{ title: 'Run 3 km', due: '2027-01-08', size_minutes: 30 }] };

function res(status: number, body: unknown = {}): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

describe('plan_goal behind Skeypr Plus', () => {
  it('a refusal saves nothing, opens the options and tells the model why', async () => {
    const h = controls(async () => 'plus_required');
    const out = await runGoalTool('plan_goal', PLAN, h.ctl);
    expect(out.isError).toBe(true);
    expect(JSON.stringify(out.result)).toContain(PLUS_REQUIRED_TO_MODEL);
    expect(h.steps()).toHaveLength(0);
    expect(h.needPlus).toHaveBeenCalledTimes(1);
  });

  it('a yes saves the plan and opens nothing', async () => {
    const claim = jest.fn(async () => 'ok' as const);
    const h = controls(claim);
    const out = await runGoalTool('plan_goal', PLAN, h.ctl);
    expect(out.isError).toBeFalsy();
    expect(claim).toHaveBeenCalledWith('g1');
    expect(h.steps()).toHaveLength(1);
    expect(h.needPlus).not.toHaveBeenCalled();
  });

  it('without a gate it plans as it always did', async () => {
    const h = controls();
    await runGoalTool('plan_goal', PLAN, h.ctl);
    expect(h.steps()).toHaveLength(1);
  });

  it('bad steps are refused before the relay is asked, so a typo never spends the free goal', async () => {
    const claim = jest.fn(async () => 'ok' as const);
    const h = controls(claim);
    await expect(runGoalTool('plan_goal', { goal_id: 'g1', steps: [] }, h.ctl)).rejects.toThrow();
    expect(claim).not.toHaveBeenCalled();
  });
});

describe('the relay half', () => {
  it('only a 402 is a no; a missing route, a 500 or no network lets the plan through', async () => {
    expect(await claimGoalPlan('t', 'g1', jest.fn(async () => res(402, { error: 'plus_required' })) as unknown as typeof fetch)).toBe('plus_required');
    expect(await claimGoalPlan('t', 'g1', jest.fn(async () => res(200, { ok: true })) as unknown as typeof fetch)).toBe('ok');
    expect(await claimGoalPlan('t', 'g1', jest.fn(async () => res(404)) as unknown as typeof fetch)).toBe('ok');
    expect(await claimGoalPlan('t', 'g1', jest.fn(async () => res(500)) as unknown as typeof fetch)).toBe('ok');
    expect(await claimGoalPlan('t', 'g1', jest.fn(async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch)).toBe('ok');
  });

  it('sends the goal id with the account token', async () => {
    const f = jest.fn(async () => res(200));
    await claimGoalPlan('tok', '1767600000000_1', f as unknown as typeof fetch);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/me\/goals\/claim$/);
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({ goalId: '1767600000000_1' });
  });

  it('/me carries the free goal count, and an older relay without it reads as the policy default', async () => {
    const base = { uid: 'u', tier: 'free', appAccountToken: 'a', usage: { tier: 'free', used: 0, limit: 200 } };
    const withGoals = await fetchMe('t', { fetchImpl: (async () => res(200, { ...base, goals: { used: 1, limit: 1 } })) as unknown as typeof fetch });
    expect(withGoals.goals).toEqual({ used: 1, limit: 1 });
    const older = await fetchMe('t', { fetchImpl: (async () => res(200, base)) as unknown as typeof fetch });
    expect(older.goals).toEqual({ used: 0, limit: PLUS_POLICY.freePlannedGoals });
  });
});

describe('the policy', () => {
  it('the goal agent is Plus, one goal free', () => {
    expect(isPlusFeature('goalPlanning')).toBe(true);
    expect(PLUS_POLICY.freePlannedGoals).toBe(1);
  });
});
