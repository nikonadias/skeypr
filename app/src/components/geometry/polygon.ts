/** Geometry helpers for the heptagon / pyramid "Time Matrix" visuals. */

/**
 * Points string for a regular N-gon inscribed in radius `r` about (cx, cy).
 * rotationDeg = -90 puts a vertex at the top (the Skeypr heptagon orientation).
 */
export function polygonPoints(
  cx: number,
  cy: number,
  r: number,
  sides = 7,
  rotationDeg = -90,
): string {
  const rot = (rotationDeg * Math.PI) / 180;
  const step = (2 * Math.PI) / sides;
  const pts: string[] = [];
  for (let i = 0; i < sides; i++) {
    const a = rot + i * step;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

/** Linear interpolate between two hex colors (#rrggbb). t clamped to [0,1]. */
export function lerpHex(a: string, b: string, t: number): string {
  const pa = hexToRgb(a);
  const pb = hexToRgb(b);
  const tt = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  const c = (k: 'r' | 'g' | 'b') => {
    const v = Math.round(pa[k] + (pb[k] - pa[k]) * tt);
    return Math.min(255, Math.max(0, v)).toString(16).padStart(2, '0');
  };
  return `#${c('r')}${c('g')}${c('b')}`;
}

function hexToRgb(hex: string) {
  const h = (typeof hex === 'string' ? hex : '').replace('#', '');
  const n = h.length === 3 ? h.split('').map((x) => x + x).join('') : h;
  // A malformed channel parses to NaN; fall back to 0 so we never emit "#NaNNaN".
  const ch = (s: string) => {
    const v = parseInt(s, 16);
    return Number.isFinite(v) ? v : 0;
  };
  return { r: ch(n.slice(0, 2)), g: ch(n.slice(2, 4)), b: ch(n.slice(4, 6)) };
}
