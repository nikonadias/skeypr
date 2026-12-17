import { AA_LARGE, AA_NORMAL, compositeOver, contrastRatio, meetsAA, parseColor } from '../contrast';
import { faces } from '../../theme/skeypr';

/** The dark face of each token: what the contrast pass was written against. */
const Palette = Object.fromEntries(Object.entries(faces).map(([k, v]) => [k, v.dark])) as Record<keyof typeof faces, string>;

describe('contrast math', () => {
  it('parses hex and rgba', () => {
    expect(parseColor('#FFFFFF')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('rgba(255,255,255,0.5)')).toEqual({ r: 255, g: 255, b: 255, a: 0.5 });
    expect(parseColor('#abc')).toEqual({ r: 170, g: 187, b: 204, a: 1 });
  });

  it('composites translucent foregrounds before measuring', () => {
    const grey = compositeOver('rgba(255,255,255,0.5)', '#000000');
    expect(Math.round(grey.r)).toBe(128);
  });

  it('reproduces the canonical white-on-black ratio of 21', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 1);
  });

  it('is symmetric in lightness ordering', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(contrastRatio('#FFFFFF', '#000000'), 5);
  });
});

/**
 * Guardrails for the Settings contrast pass: the theme's text tokens must stay
 * WCAG AA on the surfaces they actually sit on. If a future palette tweak lowers
 * any of these below threshold, this test fails before a human has to squint.
 */
describe('Skeypr theme tokens meet WCAG AA', () => {
  const surfaces = {
    bg: Palette.bg, // #000000 screen background
    input: '#1c1c1c', // text inputs / sheets
    card: Palette.card, // grey Settings tiles
  };

  it('primary text is AA-normal everywhere', () => {
    for (const bg of Object.values(surfaces)) {
      expect(contrastRatio(Palette.text, bg)).toBeGreaterThanOrEqual(AA_NORMAL);
    }
  });

  it('secondary text (textDim) is AA-normal everywhere, without being pure white', () => {
    for (const bg of Object.values(surfaces)) {
      expect(contrastRatio(Palette.textDim, bg)).toBeGreaterThanOrEqual(AA_NORMAL);
    }
    expect(parseColor(Palette.textDim).a).toBeLessThan(1);
  });

  it('muted text is AA-normal on dark surfaces and at least AA-large on cards', () => {
    expect(meetsAA(Palette.textMuted, surfaces.bg)).toBe(true);
    expect(meetsAA(Palette.textMuted, surfaces.input)).toBe(true);
    expect(contrastRatio(Palette.textMuted, surfaces.card)).toBeGreaterThanOrEqual(AA_LARGE);
  });

  it('keeps the dim/muted hierarchy (dim brighter than muted)', () => {
    expect(contrastRatio(Palette.textDim, surfaces.bg)).toBeGreaterThan(
      contrastRatio(Palette.textMuted, surfaces.bg),
    );
  });
});
