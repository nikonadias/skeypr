import Svg, { Circle, Line, Polygon, Polyline, Rect } from 'react-native-svg';

import { polygonPoints } from '@/components/geometry/polygon';
import { Palette } from '@/theme/skeypr';

/**
 * All nav icons are 7-sided HEPTAGONS with a vertex at the top (the Skeypr shell
 * geometry). The points string is generated once from the shared helper so every
 * icon shares the exact same silhouette.
 */
const HEPTAGON = polygonPoints(50, 50, 45, 7, -90);

type IconProps = { size?: number; color?: string; fill?: boolean };

/** Add — heptagon + plus (the centre, primary-action tab). */
export function AddIcon({ size = 34, color = Palette.text, fill = true }: IconProps) {
  // On the filled state, punch the plus out in the canvas color so it reads on the swatch.
  const plus = fill ? Palette.bg : color;
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon
        points={HEPTAGON}
        fill={fill ? color : 'none'}
        stroke={color}
        strokeWidth={5}
        strokeLinejoin="round"
      />
      <Line x1={50} y1={34} x2={50} y2={66} stroke={plus} strokeWidth={8} strokeLinecap="round" />
      <Line x1={34} y1={50} x2={66} y2={50} stroke={plus} strokeWidth={8} strokeLinecap="round" />
    </Svg>
  );
}

/** Upcoming / Events — heptagon outline + 3 rounded bars (list). */
export function EventsIcon({ size = 28, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon points={HEPTAGON} fill="none" stroke={color} strokeWidth={5} strokeLinejoin="round" />
      <Rect x={33} y={38} width={34} height={7} rx={3.5} fill={color} />
      <Rect x={33} y={49} width={34} height={7} rx={3.5} fill={color} />
      <Rect x={33} y={60} width={34} height={7} rx={3.5} fill={color} />
    </Svg>
  );
}

/** Calendar — FILLED heptagon (active state green). */
export function CalendarIcon({ size = 32, color = Palette.text, fill = true }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon
        points={HEPTAGON}
        fill={fill ? color : 'none'}
        stroke={color}
        strokeWidth={5}
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** Habits — heptagon outline + checkmark (streaks / done). */
export function HabitsIcon({ size = 28, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon points={HEPTAGON} fill="none" stroke={color} strokeWidth={5} strokeLinejoin="round" />
      <Polyline
        points="34,53 46,66 68,38"
        fill="none"
        stroke={color}
        strokeWidth={7}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** Settings — heptagon outline + small inner concentric circle. */
export function SettingsIcon({ size = 28, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon points={HEPTAGON} fill="none" stroke={color} strokeWidth={5} strokeLinejoin="round" />
      <Circle cx={50} cy={52} r={16} fill="none" stroke={color} strokeWidth={5} />
    </Svg>
  );
}

/** Goals: a target, three rings and the centre, in the house line weight (Eli, 2026-11-04). */
export function GoalsIcon({ size = 28, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Circle cx={50} cy={50} r={40} fill="none" stroke={color} strokeWidth={5} />
      <Circle cx={50} cy={50} r={24} fill="none" stroke={color} strokeWidth={5} />
      <Circle cx={50} cy={50} r={7} fill={color} />
    </Svg>
  );
}

/** Connect — heptagon + two linked nodes (an assistant joined to Skeypr). */
export function ConnectIcon({ size = 28, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon points={HEPTAGON} fill="none" stroke={color} strokeWidth={5} strokeLinejoin="round" />
      <Line x1={38} y1={50} x2={62} y2={50} stroke={color} strokeWidth={5} strokeLinecap="round" />
      <Circle cx={34} cy={50} r={7} fill="none" stroke={color} strokeWidth={5} />
      <Circle cx={66} cy={50} r={7} fill="none" stroke={color} strokeWidth={5} />
    </Svg>
  );
}

/** Notes — heptagon outline + a page with two lines and a short third (something being written). */
export function NotesIcon({ size = 28, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon points={HEPTAGON} fill="none" stroke={color} strokeWidth={5} strokeLinejoin="round" />
      <Rect x={34} y={30} width={32} height={40} rx={4} fill="none" stroke={color} strokeWidth={5} />
      <Line x1={41} y1={43} x2={59} y2={43} stroke={color} strokeWidth={4.5} strokeLinecap="round" />
      <Line x1={41} y1={52} x2={59} y2={52} stroke={color} strokeWidth={4.5} strokeLinecap="round" />
      <Line x1={41} y1={61} x2={51} y2={61} stroke={color} strokeWidth={4.5} strokeLinecap="round" />
    </Svg>
  );
}

/** Voice: a microphone. */
export function MicIcon({ size = 24, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Rect x={38} y={14} width={24} height={46} rx={12} fill={color} />
      <Line x1={24} y1={50} x2={24} y2={52} stroke={color} strokeWidth={6} strokeLinecap="round" />
      <Line x1={76} y1={50} x2={76} y2={52} stroke={color} strokeWidth={6} strokeLinecap="round" />
      <Polyline points="24,52 30,66 42,73 58,73 70,66 76,52" fill="none" stroke={color} strokeWidth={6} strokeLinejoin="round" strokeLinecap="round" />
      <Line x1={50} y1={74} x2={50} y2={88} stroke={color} strokeWidth={6} strokeLinecap="round" />
    </Svg>
  );
}

/** Today: a heptagon ring with the day at its heart. */
export function TodayIcon({ size = 24, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon points={HEPTAGON} fill="none" stroke={color} strokeWidth={7} strokeLinejoin="round" />
      <Circle cx={50} cy={52} r={13} fill={Palette.green} />
    </Svg>
  );
}

/** Day: the day pyramid under its heptagon head. */
export function DayIcon({ size = 24, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon points={polygonPoints(50, 22, 18, 7, -90)} fill={color} />
      <Polygon points="42,38 58,38 76,92 24,92" fill={color} />
    </Svg>
  );
}

/** Week: the wheel. */
export function WeekIcon({ size = 24, color = Palette.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Polygon points={HEPTAGON} fill={color} />
      <Polygon points={polygonPoints(50, 50, 22, 7, -90)} fill="none" stroke={Palette.bg} strokeWidth={5} />
    </Svg>
  );
}
