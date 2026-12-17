import { StyleSheet, Text, View } from 'react-native';
import Svg, { Polygon } from 'react-native-svg';

import { Fonts, Palette, Type } from '@/theme/skeypr';

import { polygonPoints } from './polygon';

/** Length of the outline of a regular heptagon of circumradius r. */
export function heptagonPerimeter(r: number): number {
  return 14 * r * Math.sin(Math.PI / 7);
}

/** The dash that draws `fraction` of the outline, clockwise from the top vertex. */
export function progressDash(fraction: number, r: number): string {
  const p = heptagonPerimeter(r);
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  return `${(p * f).toFixed(2)} ${p.toFixed(2)}`;
}

/**
 * A goal's progress as a heptagon outline filling clockwise from the top
 * vertex: the same vertex up heptagon as the week wheel and the radar.
 */
export function HeptagonProgress({ fraction, label, size = 52, color = Palette.green }: { fraction: number; label?: string; size?: number; color?: string }) {
  const stroke = 3.5;
  const r = size / 2 - stroke;
  const pts = polygonPoints(size / 2, size / 2, r);
  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size}>
        <Polygon points={pts} fill="none" stroke={Palette.ringDim} strokeWidth={stroke} strokeLinejoin="round" />
        {fraction > 0 && (
          <Polygon points={pts} fill="none" stroke={color} strokeWidth={stroke} strokeLinejoin="round" strokeDasharray={progressDash(fraction, r)} />
        )}
      </Svg>
      {label ? (
        <View style={styles.center} pointerEvents="none">
          <Text style={styles.label}>{label}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  label: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption },
});
