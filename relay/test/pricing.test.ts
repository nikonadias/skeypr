import { describe, expect, it } from 'vitest';

import { MODEL_ROUTES } from '../src/ai';
import { costMicroUsd, estimateTokens, MOST_EXPENSIVE, PRICES, RESERVE_MICROUSD } from '../src/pricing';

describe('pricing', () => {
  it('has a price for every route in the table', () => {
    for (const name of Object.keys(MODEL_ROUTES)) expect(PRICES[name]).toBeDefined();
  });

  it('bills a typical capture at a fraction of a cent', () => {
    // ~600 prompt tokens, ~150 output tokens on gemini-3.1-flash-lite: 150 + 225 µUSD.
    expect(costMicroUsd('skeypr-capture', { promptTokens: 600, outputTokens: 150 })).toBe(375);
  });

  it('bills thinking tokens as output', () => {
    const quiet = costMicroUsd('skeypr-reason', { promptTokens: 100, outputTokens: 50 });
    const thinking = costMicroUsd('skeypr-reason', { promptTokens: 100, outputTokens: 50, thoughtTokens: 1_000 });
    expect(thinking).toBeGreaterThan(quiet);
    // 1,000 thought tokens at gemini-3.8-flash's $3.75 / M output.
    expect(thinking - quiet).toBe(3_750);
  });

  it('charges an unknown route at the most expensive price, never for free', () => {
    const cost = costMicroUsd('skeypr-mystery', { promptTokens: 1_000_000, outputTokens: 0 });
    expect(cost).toBe(MOST_EXPENSIVE.inMicroPerMTok);
  });

  it('estimates from characters when the provider reports no counts', () => {
    expect(estimateTokens('a'.repeat(400))).toBe(100);
    const cost = costMicroUsd('skeypr-capture', {}, { promptChars: 4_000, outputChars: 400 });
    expect(cost).toBeGreaterThan(0);
    expect(costMicroUsd('skeypr-capture', {}, {})).toBe(0);
  });

  it('the pre-charge covers a reasoning-route reply so the estimate errs high', () => {
    const worst = costMicroUsd('skeypr-reason', { promptTokens: 1_500, outputTokens: 300, thoughtTokens: 600 });
    expect(RESERVE_MICROUSD).toBeGreaterThanOrEqual(worst);
  });
});
