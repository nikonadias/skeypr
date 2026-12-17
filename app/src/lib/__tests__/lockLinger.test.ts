import { LINGER_FADE_MS, LINGER_HOLD_MS } from '@/lib/lockLinger';

describe('the line after the unlock', () => {
  it('holds long enough to read, then goes in under a second', () => {
    expect(LINGER_HOLD_MS).toBeGreaterThanOrEqual(2000);
    expect(LINGER_HOLD_MS).toBeLessThanOrEqual(3000);
    expect(LINGER_FADE_MS).toBeLessThan(1000);
  });
});
