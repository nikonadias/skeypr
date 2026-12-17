import { useColorScheme } from 'react-native';
import Svg, { Line, Text as SvgText } from 'react-native-svg';

import { Fonts, LabelType, Lines, Palette } from '@/theme/skeypr';

/**
 * Day grid for the Week-view heptagon: spokes from the centre to each vertex split
 * it into 7 day-wedges (the lines that divide the days), with the weekday labels
 * placed OUTSIDE the heptagon so they stay legible, and the active day highlighted.
 * Drawn on a padded canvas (offset by -PAD) so the outside labels have room.
 */

const SIDES = 7;
const PAD = 44; // room around the rings for the outside labels

export function HeptagonDays({
  size,
  labels,
  activeDay,
  rotation = -90,
  hubFraction = 0,
}: {
  size: number;
  labels: string[];
  activeDay?: number;
  rotation?: number;
  /** Spokes start at this share of the radius, leaving the centre heptagon solid (Eli, 2026-11-14). */
  hubFraction?: number;
}) {
  const mode = useColorScheme() === 'light' ? 'light' : 'dark';
  const canvas = size + PAD * 2;
  const cx = canvas / 2;
  const cy = canvas / 2;
  const R = size / 2 - 2;
  const step = (2 * Math.PI) / SIDES;
  const rot = (rotation * Math.PI) / 180;

  const vertex = (i: number) => ({ x: cx + R * Math.cos(rot + i * step), y: cy + R * Math.sin(rot + i * step) });
  const faceAngle = (i: number) => rot + (i + 0.5) * step;
  const labelR = R + 14; // just outside the ring edge

  return (
    <Svg width={canvas} height={canvas} style={{ position: 'absolute', top: -PAD, left: -PAD }} pointerEvents="none">
      {/* Day boundaries: centre → each vertex, splitting the heptagon into 7 wedges. */}
      {Array.from({ length: SIDES }, (_, i) => {
        const v = vertex(i);
        return <Line key={`b${i}`} x1={cx + (v.x - cx) * hubFraction} y1={cy + (v.y - cy) * hubFraction} x2={v.x} y2={v.y} stroke={Palette.wheelSpoke} strokeWidth={Lines.spoke[mode]} />;
      })}
      {/* A "half line" through the middle of every day: centre → the midpoint of each
          face (the day's bisector), matching the day view's middle line. */}
      {Array.from({ length: SIDES }, (_, i) => {
        const v1 = vertex(i);
        const v2 = vertex((i + 1) % SIDES);
        const mx = (v1.x + v2.x) / 2;
        const my = (v1.y + v2.y) / 2;
        return <Line key={`s${i}`} x1={cx + (mx - cx) * hubFraction} y1={cy + (my - cy) * hubFraction} x2={mx} y2={my} stroke={Palette.wheelSpoke} strokeWidth={Lines.spoke[mode]} />;
      })}
      {/* Weekday labels, outside the heptagon. */}
      {labels.slice(0, SIDES).map((label, i) => {
        const a = faceAngle(i);
        const x = cx + labelR * Math.cos(a);
        const y = cy + labelR * Math.sin(a);
        const active = i === activeDay;
        return (
          <SvgText
            key={`l${i}`}
            x={x}
            y={y}
            fill={active ? Palette.green : Palette.text}
            fontSize={active ? 15 : LabelType.daySize[mode]}
            fontFamily={active ? Fonts.serifBold : LabelType.dayFont[mode]}
            textAnchor="middle"
            alignmentBaseline="central">
            {label}
          </SvgText>
        );
      })}
    </Svg>
  );
}

/**
 * Which day-face a tap at (x, y) inside a `size`×`size` heptagon falls on (0–6).
 */
export function faceIndexForPoint(x: number, y: number, size: number, rotation = -90): number {
  const cx = size / 2;
  const cy = size / 2;
  const step = 360 / SIDES;
  const angle = (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
  let best = 0;
  let bestDist = 999;
  for (let i = 0; i < SIDES; i++) {
    const fa = rotation + (i + 0.5) * step;
    const d = Math.abs(((angle - fa + 540) % 360) - 180);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}
