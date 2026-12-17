import React from 'react';
import Svg, { Circle, Polygon } from 'react-native-svg';

import type { SundialBand, SundialDot } from '@/lib/elementBands';

/**
 * Element schedule bands for the Week-view sundial — the RN port of the
 * TestFlight WeeklyCalendarView "Elements Visibility" layer.
 *
 * Each band is a translucent quad over one AM/PM half of a day face:
 * AM = the first half-face (vertex i → face midpoint), PM = the second,
 * with the radial axis running centre (midnight) → outer edge (noon).
 * Purely static SVG (no state, no animation); memoized so it only re-renders
 * when the computed bands change.
 */

const SIDES = 7;
/** Dots on one day sit this share of the face apart, this far out in the centre heptagon. */
const DOT_SPREAD = 0.24;
const DOT_RING = 0.74;

type Props = {
  /** Same square canvas size as the HeptagonRings underneath. */
  size: number;
  /** Same rotation passed to HeptagonRings/HeptagonDays. */
  rotation?: number;
  /** Precomputed via sundialBandsForWeek(elements, weekStart). */
  bands: SundialBand[];
  /** All-day events: a dot in the small centre heptagon, on the event's day. */
  dots?: SundialDot[];
  /** Fraction of the radius the rings' inner hub occupies (match HeptagonRings). */
  innerFraction?: number;
};

export const HeptagonElementBands = React.memo(function HeptagonElementBands({
  size,
  rotation = -90,
  bands,
  dots = [],
  innerFraction = 0.3,
}: Props) {
  if (bands.length === 0 && dots.length === 0) return null;
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size / 2 - 2;
  const rot = (rotation * Math.PI) / 180;
  const step = (2 * Math.PI) / SIDES;

  // frac 0 (midnight) sits on the inner hub edge, frac 1 (noon) on the outer edge.
  const radius = (frac: number) => outerR * (innerFraction + (1 - innerFraction) * frac);

  // A corner at "ring radius r, fraction u along day face i" is the lerp between the
  // scaled heptagon's two face vertices — NOT a polar point at (r, angle). Polar
  // placement pushes mid-face corners ~10% past the ring (a face crosses its bisector
  // at r·cos(π/7)), which is what made the color bands drift off the grey rings.
  const quad = (band: SundialBand): string => {
    // u runs clockwise along a face, which on the face at the bottom of the
    // wheel is right to left. Morning is the left half (Eli, 2026-11-18; it
    // was the right), the same side the day view puts it on.
    const [u0, u1] = band.side === 'am' ? [0.5, 1] : [0, 0.5];
    const a0 = rot + band.dayIndex * step;
    const a1 = rot + (band.dayIndex + 1) * step;
    const r1 = radius(band.startFrac);
    const r2 = radius(band.endFrac);
    const pt = (r: number, u: number) => {
      const x0 = cx + r * Math.cos(a0);
      const y0 = cy + r * Math.sin(a0);
      const x1 = cx + r * Math.cos(a1);
      const y1 = cy + r * Math.sin(a1);
      return `${(x0 + (x1 - x0) * u).toFixed(2)},${(y0 + (y1 - y0) * u).toFixed(2)}`;
    };
    return [pt(r1, u0), pt(r2, u0), pt(r2, u1), pt(r1, u1)].join(' ');
  };

  // Same lerp as the quads, so a dot sits inside its day's face of the centre heptagon.
  const facePoint = (dayIndex: number, r: number, u: number) => {
    const a0 = rot + dayIndex * step;
    const a1 = rot + (dayIndex + 1) * step;
    const x0 = cx + r * Math.cos(a0);
    const y0 = cy + r * Math.sin(a0);
    return { x: x0 + (cx + r * Math.cos(a1) - x0) * u, y: y0 + (cy + r * Math.sin(a1) - y0) * u };
  };

  return (
    <Svg width={size} height={size} style={{ position: 'absolute', top: 0, left: 0 }} pointerEvents="none">
      {bands.map((b) => (
        <Polygon key={b.key} points={quad(b)} fill={b.color} opacity={0.32} />
      ))}
      {dots.map((d) => {
        const u = 0.5 + (d.slot - (d.count - 1) / 2) * DOT_SPREAD;
        const p = facePoint(d.dayIndex, radius(0) * DOT_RING, u);
        return <Circle key={d.key} cx={p.x} cy={p.y} r={3.5} fill={d.color} />;
      })}
    </Svg>
  );
});
