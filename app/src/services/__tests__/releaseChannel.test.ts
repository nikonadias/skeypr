import { EARLY_FEATURES, featureOn } from '@/lib/releaseChannel';

describe('release channel', () => {
  it('hides early features from the store build', () => {
    for (const key of EARLY_FEATURES) expect(featureOn(key, false)).toBe(false);
  });
  it('shows early features in the beta build', () => {
    for (const key of EARLY_FEATURES) expect(featureOn(key, true)).toBe(true);
  });
  it('leaves released features on everywhere', () => {
    expect(featureOn('google', false)).toBe(true);
  });
});
