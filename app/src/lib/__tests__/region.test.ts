import { aiAllowedFor, AI_ALLOWED, REGION, RegionBlockedError, requireAiRegion } from '../region';

describe('build region', () => {
  it('defaults to global, with AI allowed', () => {
    expect(REGION).toBe('global');
    expect(AI_ALLOWED).toBe(true);
    expect(() => requireAiRegion()).not.toThrow();
  });

  it('cn turns generative AI off, nothing else does', () => {
    expect(aiAllowedFor('cn')).toBe(false);
    expect(aiAllowedFor(' CN ')).toBe(false);
    expect(aiAllowedFor('global')).toBe(true);
    expect(aiAllowedFor(undefined)).toBe(true);
    expect(aiAllowedFor('china')).toBe(true);
  });

  it('names the region in the error', () => {
    const e = new RegionBlockedError('cn');
    expect(e.name).toBe('RegionBlockedError');
    expect(e.region).toBe('cn');
    expect(e.message).toMatch(/cn build/);
  });
});
