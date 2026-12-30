/**
 * What Skeypr Plus covers, in one place. Skeypr is open
 * source and every AI feature runs on the person's own keys; Plus, from
 * $4.99 a month, is Skeypr providing the AI instead. The calendar is free.
 *
 * Without Plus or own keys an account gets a small daily taste of Skeypr AI
 * (the relay's FREE_DAILY_CAPTURES) and one goal planned free. The goal agent
 * and connected assistants are Plus on the relay; on the person's own
 * Anthropic key the goal agent is never gated (useAgent.ts).
 *
 * The relay is the authority: FREE_PLANNED_GOALS and EVERYONE_PLUS in
 * skeypr-relay/wrangler.toml decide what an account may do, and /me reports
 * the free goal count back. The numbers below are what the app assumes until
 * /me has answered. Prices are never here: they come from the App Store only.
 */
export type PlusFeature = 'goalPlanning' | 'connectedAssistants';

export const PLUS_POLICY = {
  /** Features that need Plus once the relay stops making everyone Plus. Take one out to make it free. */
  plusFeatures: new Set<PlusFeature>(['goalPlanning', 'connectedAssistants']),
  /** Goals a free account may have the agent plan before Plus. Mirror of the relay's FREE_PLANNED_GOALS. */
  freePlannedGoals: 1,
} as const;

export const isPlusFeature = (feature: PlusFeature): boolean => PLUS_POLICY.plusFeatures.has(feature);
