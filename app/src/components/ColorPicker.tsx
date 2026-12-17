import { StyleSheet, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { Palette, RacingSwatches } from '@/theme/skeypr';

/** The seven racing colours (Eli, 2026-11-04): the only colours a picker offers. */
const COLOR_PALETTE = RacingSwatches;

type Props = {
  value: string;
  onChange: (color: string) => void;
  shape?: 'square' | 'circle';
};

/**
 * The colour picker is the seven racing swatches and nothing else (Eli,
 * 2026-11-04: "limit the colors to a couple of predefined colors that we can
 * guarantee look good"). The spectrum wheel, hue slider and hex field are gone;
 * a colour saved before today that is not in the set still shows as the active
 * swatch's absence, and stays on the item until the user picks one.
 */
export function ColorPicker({ value, onChange, shape = 'circle' }: Props) {
  const radius = shape === 'circle' ? 13 : 5;

  return (
    <View style={styles.container}>
      {/* Quick presets */}
      <View style={styles.grid}>
        {COLOR_PALETTE.map((c) => {
          const active = c.toLowerCase() === value.toLowerCase();
          return (
            <Pressable
              key={c}
              onPress={() => onChange(c)}
              hitSlop={4}
              style={[styles.wrap, active && styles.active]}
            >
              <View style={[styles.swatch, { backgroundColor: c, borderRadius: radius }]} />
            </Pressable>
          );
        })}
      </View>

    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 16 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  wrap: { padding: 2, borderRadius: 20, borderWidth: 2, borderColor: 'transparent' },
  active: { borderColor: Palette.text },
  swatch: { width: 34, height: 34 },

});
