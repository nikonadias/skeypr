import React from 'react';
import { useColorScheme } from 'react-native';
import Svg, { Defs, Polygon, RadialGradient, Stop } from 'react-native-svg';

import { Lines, Palette, faces } from '@/theme/skeypr';
import { lerpHex, polygonPoints } from './polygon';

type Props = {
  /** Square pixel size of the SVG canvas. */
  size: number;
  /** Number of concentric heptagons. */
  rings?: number;
  /** Vertex-up by default (matches the Figma orientation). */
  rotation?: number;
  /** 'filled' = stepped grey rings (Week view). 'outline' = stroked rings on black (Signup). */
  variant?: 'filled' | 'outline';
  /** For 'outline': index (0 = outermost) of the ring that glows neon green. */
  activeRing?: number;
  /** Fraction of the radius the innermost ring occupies. */
  innerFraction?: number;
  /** The centre heptagon in one flat colour instead of the dome. */
  solidHub?: boolean;
  /** That flat colour, when it is not the wheel's own face colour. */
  hubFill?: string;
};

const SIDES = 7;

export function HeptagonRings({
  size,
  rings = 7,
  rotation = -90,
  variant = 'filled',
  activeRing,
  innerFraction = 0.3,
  solidHub = false,
  hubFill,
}: Props) {
  // Light mode (Eli, 2026-11-04): the wheel was still night grey on a white
  // page. In light the faces go pale and the grooves between them dark.
  const mode = useColorScheme() === 'light' ? 'light' : 'dark';
  const faceFrom = faces.wheelFaceFrom[mode];
  const faceTo = faces.wheelFaceTo[mode];
  const groove = faces.wheelGroove[mode];
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size / 2 - 2;
  const step = (1 - innerFraction) / Math.max(rings - 1, 1);
  const radii = Array.from({ length: rings }, (_, i) => outerR * (1 - i * step));

  return (
    <Svg width={size} height={size}>
      {variant === 'filled' && (
        <Defs>
          {/* The centre heptagon, the way in to Add: a soft dome, light at the top.
              Dark keeps the original silver; light stays within the off white faces
              so the centre never reads as a dark blob on the pale wheel. */}
          <RadialGradient id="hepFace" cx="50%" cy="42%" r="65%">
            {/* raw face strings: a DynamicColorIOS object is not a colour to svg, the
                gradient silently drops its stops ("No stops in gradient"). */}
            <Stop offset="0%" stopColor={mode === 'light' ? faceTo : faces.ringBright[mode]} stopOpacity={0.95} />
            <Stop offset="100%" stopColor={mode === 'light' ? faceFrom : faces.ringDim[mode]} stopOpacity={0.9} />
          </RadialGradient>
        </Defs>
      )}

      {radii.map((r, i) => {
        const pts = polygonPoints(cx, cy, r, SIDES, rotation);

        if (variant === 'filled') {
          // Stepped concentric grey rings: lighter toward the centre, dark grooves between.
          const t = i / Math.max(rings - 1, 1);
          const hub = solidHub ? (hubFill ?? (mode === 'light' ? faceTo : faces.ringBright[mode])) : 'url(#hepFace)';
          const fill = i === rings - 1 ? hub : lerpHex(faceFrom, faceTo, t);
          return (
            <Polygon
              key={i}
              points={pts}
              fill={fill}
              stroke={groove}
              strokeWidth={Lines.groove[mode]}
              strokeLinejoin="round"
            />
          );
        }

        // outline variant
        const isActive = i === activeRing;
        if (!isActive) {
          return (
            <Polygon
              key={i}
              points={pts}
              fill="none"
              stroke={Palette.ringDim}
              strokeOpacity={0.7}
              strokeWidth={1.25}
              strokeLinejoin="round"
            />
          );
        }
        // Neon-green glow faked with layered strokes (no SVG filters → works web + native).
        return (
          <React.Fragment key={i}>
            <Polygon points={pts} fill="none" stroke={Palette.green} strokeOpacity={0.18} strokeWidth={10} strokeLinejoin="round" />
            <Polygon points={pts} fill="none" stroke={Palette.green} strokeOpacity={0.4} strokeWidth={5} strokeLinejoin="round" />
            <Polygon points={pts} fill="none" stroke={Palette.green} strokeWidth={2.25} strokeLinejoin="round" />
            <Polygon points={pts} fill="none" stroke="#CFFFD0" strokeOpacity={0.9} strokeWidth={0.75} strokeLinejoin="round" />
          </React.Fragment>
        );
      })}
    </Svg>
  );
}
