/**
 * The free goal taste: a free account may have the agent plan
 * FREE_PLANNED_GOALS goals, and the next one needs Skeypr Plus. The goal ids live on the account's own MeterDO, keyed by
 * the Firebase uid, so deleting the app, reinstalling it or signing in on a
 * second phone cannot hand the taste back. Pure, like metering.ts, so every
 * rule is unit tested without a Durable Object.
 *
 * Plus (and EVERYONE_PLUS, which makes every account Plus) plans without
 * spending the taste. A goal already claimed can be planned again (a revised
 * plan, more steps) at no cost.
 */
import type { MeterState, Tier } from './metering';

/** The app's goal ids are `<ms>_<n>`; anything else is refused before it is stored. */
export const GOAL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Never keep more ids than this, whatever the limit is set to. */
const KEPT_MAX = 50;

export interface GoalStanding {
  /** Goals planned on the free taste so far. */
  used: number;
  /** How many the free taste allows (FREE_PLANNED_GOALS). */
  limit: number;
}

export type GoalClaimReply =
  | { ok: true; tier: Tier; goals: GoalStanding }
  | { ok: false; reason: 'plus_required'; tier: Tier; goals: GoalStanding };

export function goalStanding(state: MeterState, limit: number): GoalStanding {
  return { used: (state.freeGoals ?? []).length, limit };
}

/** May this account plan `goalId`? Records the id when it spends the free taste. */
export function claimGoal(
  state: MeterState,
  goalId: string,
  tier: Tier,
  limit: number,
): { state: MeterState; reply: GoalClaimReply } {
  const claimed = state.freeGoals ?? [];
  if (tier === 'plus' || claimed.includes(goalId)) {
    return { state, reply: { ok: true, tier, goals: goalStanding(state, limit) } };
  }
  if (claimed.length >= limit) {
    return { state, reply: { ok: false, reason: 'plus_required', tier, goals: goalStanding(state, limit) } };
  }
  const next: MeterState = { ...state, freeGoals: [...claimed, goalId].slice(-KEPT_MAX) };
  return { state: next, reply: { ok: true, tier, goals: goalStanding(next, limit) } };
}
