/**
 * What a generation costs, in micro-USD, from the token counts a provider
 * reports. Keyed by LOGICAL route name (the same keys as MODEL_ROUTES) so a
 * route change and a price change land in the same two files.
 *
 * Prices are USD per million tokens from ai.google.dev/gemini-api/docs/pricing
 * on 2026-09-20 (paid tier, text), stored as micro-USD per million tokens:
 *   gemini-3.1-flash-lite   $0.25 in / $1.50 out      → skeypr-capture
 *   gemini-2.5-flash-lite   $0.10 / $0.40             → skeypr-capture-alt
 *   gemini-3.8-flash        $0.75 / $3.75 (doubles to $1.50 / $7.50 on
 *                           2027-01-01 — revisit then)  → skeypr-reason,
 *                           and what `gemini-flash-latest` resolves to today
 *   gemini-3.5-flash-lite   $0.30 / $2.50             → skeypr-reason-alt
 *   google/gemma-4-26b-a4b-it via OpenRouter $0.09 / $0.30 → openrouter-capture
 * An unknown route is charged at the most expensive one — a typo in the table
 * must over-count, never under-count.
 *
 * Thinking tokens are billed as output. Providers that report no counts at
 * all are charged from a characters/4 estimate, so silence is never free.
 */
export interface Price {
  inMicroPerMTok: number;
  outMicroPerMTok: number;
}

export const PRICES: Record<string, Price> = {
  'skeypr-capture': { inMicroPerMTok: 250_000, outMicroPerMTok: 1_500_000 },
  'skeypr-capture-alt': { inMicroPerMTok: 100_000, outMicroPerMTok: 400_000 },
  'skeypr-reason': { inMicroPerMTok: 750_000, outMicroPerMTok: 3_750_000 },
  'skeypr-reason-alt': { inMicroPerMTok: 300_000, outMicroPerMTok: 2_500_000 },
  'gemini-flash-latest': { inMicroPerMTok: 750_000, outMicroPerMTok: 3_750_000 },
  'openrouter-capture': { inMicroPerMTok: 90_000, outMicroPerMTok: 300_000 },
  /** claude-sonnet-5-5 behind POST /ai/agent: $3 in / $15 out assumed from the Sonnet line; check the invoice. */
  'skeypr-agent': { inMicroPerMTok: 3_000_000, outMicroPerMTok: 15_000_000 },
};

export const MOST_EXPENSIVE: Price = Object.values(PRICES).reduce((max, p) =>
  p.inMicroPerMTok + p.outMicroPerMTok > max.inMicroPerMTok + max.outMicroPerMTok ? p : max,
);

/**
 * Pre-charge per request, micro-USD. A capture on the default route is
 * ~600 prompt + ~150 output tokens ≈ 375 µUSD; 5,000 covers a reasoning-route
 * reply with thinking, so the estimate errs high and settle() corrects it.
 */
export const RESERVE_MICROUSD = 5_000;

export function estimateTokens(text: string | undefined): number {
  return text ? Math.ceil(text.length / 4) : 0;
}

export function priceFor(servedBy: string): Price {
  return PRICES[servedBy] ?? MOST_EXPENSIVE;
}

/**
 * What one call can cost at most, for the pre-charge: the prompt it actually
 * sends plus every output token it asked for. A flat estimate lets a handful
 * of large calls in flight pass a cap they will overshoot once they settle.
 * Never below RESERVE_MICROUSD. Characters over four undercounts dense text,
 * which settle() corrects; the caps stay honest to within that margin.
 */
export function reserveMicroUsd(servedBy: string, promptChars: number, maxOutputTokens: number): number {
  const cost = costMicroUsd(servedBy, { promptTokens: Math.ceil(promptChars / 4), outputTokens: maxOutputTokens });
  return Math.max(RESERVE_MICROUSD, cost);
}

export function costMicroUsd(
  servedBy: string,
  usage: { promptTokens?: number; outputTokens?: number; thoughtTokens?: number },
  fallback: { promptChars?: number; outputChars?: number } = {},
): number {
  const price = priceFor(servedBy);
  const reported = Number.isFinite(usage.promptTokens) || Number.isFinite(usage.outputTokens);
  const promptTokens = reported
    ? Math.max(0, usage.promptTokens ?? 0)
    : Math.ceil((fallback.promptChars ?? 0) / 4);
  const outputTokens =
    (reported ? Math.max(0, usage.outputTokens ?? 0) : Math.ceil((fallback.outputChars ?? 0) / 4)) +
    Math.max(0, usage.thoughtTokens ?? 0);
  return Math.ceil((promptTokens * price.inMicroPerMTok + outputTokens * price.outMicroPerMTok) / 1_000_000);
}
