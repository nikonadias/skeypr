import React from 'react';
import Svg, { Circle, Line, Polygon, Text as SvgText } from 'react-native-svg';

import { Fonts, Palette } from '@/theme/skeypr';

/**
 * FIFA-style radar over the week's Elements: a polygon web with one spoke per
 * Element, the plan drawn as a target ring, and actual hours drawn as a
 * connected polygon over it. With seven Elements this is Skeypr's heptagon.
 *
 * Category names are NOT drawn inside the chart — at seven spokes there is no
 * room for them without collisions, so they live in a legend beside it (see
 * ElementRadarCard in app/you.tsx) where each also carries its hours.
 */

/** Ratio at the outermost ring. The plan (1.0) therefore sits at 1/1.25. */
export const RADAR_MAX = 1.25;
/** Where the plan ring falls, as a fraction of the outer radius. */
export const TARGET_FRACTION = 1 / RADAR_MAX;

export interface RadarAxis {
  id: string;
  color: string;
  /** Hours actually spent this week. */
  actual: number;
  /** Hours the Element's schedule plans for. 0 = unplanned. */
  planned: number;
}

/**
 * Adherence per axis as a 0–1 fraction of the outer radius.
 * An unplanned Element has nothing to be measured against, so any time spent
 * reads as "on plan" rather than as a hole in the shape.
 */
export function axisFraction(axis: Pick<RadarAxis, 'actual' | 'planned'>): number {
  const ratio =
    axis.planned > 0 ? axis.actual / axis.planned : axis.actual > 0 ? 1 : 0;
  return Math.max(0, Math.min(RADAR_MAX, ratio)) / RADAR_MAX;
}

/**
 * Vertices of a regular n-gon at `fraction` of `radius`, first point at 12
 * o'clock and running clockwise so axis i lines up with legend row i.
 * `fractions` may be a single number (a ring) or one value per axis (a shape).
 */
export function radarPoints(
  count: number,
  radius: number,
  cx: number,
  cy: number,
  fractions: number | number[],
): string {
  if (count < 3) return '';
  const at = (i: number) => (Array.isArray(fractions) ? (fractions[i] ?? 0) : fractions);
  const pts: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / count;
    const r = radius * at(i);
    pts.push(`${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`);
  }
  return pts.join(' ');
}

type Props = {
  axes: RadarAxis[];
  size?: number;
};

export function HeptagonRadar({ axes, size = 156 }: Props) {
  const n = axes.length;
  // Below three spokes there is no polygon to draw — the legend still tells
  // the whole story, so the caller renders that alone.
  if (n < 3) return null;

  const cx = size / 2;
  const cy = size / 2;
  // Leave a little air so the outermost ring's stroke is not clipped.
  const radius = size / 2 - 6;
  const fractions = axes.map(axisFraction);

  return (
    <Svg width={size} height={size}>
      {/* Web: rings at 25/50/75/100% of the outer ratio. */}
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <Polygon
          key={`ring${f}`}
          points={radarPoints(n, radius, cx, cy, f)}
          fill="none"
          stroke={Palette.ringDim}
          strokeWidth={f === 1 ? 1 : 0.5}
        />
      ))}

      {/* Spokes */}
      {axes.map((axis, i) => {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / n;
        return (
          <Line
            key={`spoke${axis.id}`}
            x1={cx}
            y1={cy}
            x2={cx + radius * Math.cos(angle)}
            y2={cy + radius * Math.sin(angle)}
            stroke={Palette.ringDim}
            strokeWidth={0.5}
          />
        );
      })}

      {/* The plan: hitting it exactly lands your shape on this ring. */}
      <Polygon
        points={radarPoints(n, radius, cx, cy, TARGET_FRACTION)}
        fill="none"
        stroke={Palette.green}
        strokeWidth={1}
        strokeDasharray="3 3"
        opacity={0.75}
      />

      {/* Actual — the connected line graph over the web. */}
      <Polygon
        points={radarPoints(n, radius, cx, cy, fractions)}
        fill={Palette.green}
        fillOpacity={0.22}
        stroke={Palette.green}
        strokeWidth={1.75}
        strokeLinejoin="round"
      />

      {/* A dot per axis in that Element's own colour, so the legend's swatches
          map onto the shape without needing labels inside the chart. */}
      {axes.map((axis, i) => {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / n;
        const r = radius * fractions[i];
        return (
          <Circle
            key={`dot${axis.id}`}
            cx={cx + r * Math.cos(angle)}
            cy={cy + r * Math.sin(angle)}
            r={2.6}
            fill={axis.color}
            stroke={Palette.bg}
            strokeWidth={0.75}
          />
        );
      })}

      {/* Index numbers tie each spoke to its legend row. */}
      {axes.map((axis, i) => {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / n;
        const r = radius + 1;
        return (
          <SvgText
            key={`num${axis.id}`}
            x={cx + r * Math.cos(angle)}
            y={cy + r * Math.sin(angle) + 3}
            fill={Palette.textMuted}
            fontSize={7}
            fontFamily={Fonts.serif}
            textAnchor="middle">
            {i + 1}
          </SvgText>
        );
      })}
    </Svg>
  );
}
