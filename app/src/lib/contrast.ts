/**
 * WCAG 2.x contrast math — pure, dependency-free.
 * Used to pick/verify the theme's text tokens (see src/theme/skeypr.ts) so
 * Settings copy stays legible on the dark surfaces without going pure white.
 */

export type RGB = { r: number; g: number; b: number };

/** Parse `#RGB`, `#RRGGBB` or `rgba(r,g,b,a)` into channels (0-255) + alpha (0-1). */
export function parseColor(input: string): RGB & { a: number } {
  const s = input.trim().toLowerCase();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1,
      };
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
    };
  }
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (!m) return { r: 0, g: 0, b: 0, a: 1 };
  const parts = m[1].split(',').map((p) => parseFloat(p.trim()));
  return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts[3] ?? 1 };
}

/** Alpha-composite `fg` over an opaque `bg`, returning the effective opaque color. */
export function compositeOver(fg: string, bg: string): RGB {
  const f = parseColor(fg);
  const b = parseColor(bg);
  return {
    r: f.a * f.r + (1 - f.a) * b.r,
    g: f.a * f.g + (1 - f.a) * b.g,
    b: f.a * f.b + (1 - f.a) * b.b,
  };
}

function channelToLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** WCAG relative luminance of an opaque color. */
function relativeLuminance(color: RGB): number {
  return (
    0.2126 * channelToLinear(color.r) +
    0.7152 * channelToLinear(color.g) +
    0.0722 * channelToLinear(color.b)
  );
}

/**
 * WCAG contrast ratio between a (possibly translucent) foreground and an opaque
 * background. Translucent foregrounds are composited over the background first,
 * matching how they actually render.
 */
export function contrastRatio(fg: string, bg: string): number {
  const lf = relativeLuminance(compositeOver(fg, bg));
  const lb = relativeLuminance(parseColor(bg));
  const lighter = Math.max(lf, lb);
  const darker = Math.min(lf, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** WCAG AA threshold for normal-size body text. */
export const AA_NORMAL = 4.5;
/** WCAG AA threshold for large text (>=18pt regular / 14pt bold). */
export const AA_LARGE = 3;

export function meetsAA(fg: string, bg: string, large = false): boolean {
  return contrastRatio(fg, bg) >= (large ? AA_LARGE : AA_NORMAL);
}
