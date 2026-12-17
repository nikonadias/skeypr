import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { ColorPicker } from '@/components/ColorPicker';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

type Props = {
  value: string;
  onChange: (color: string) => void;
  shape?: 'square' | 'circle';
};

/**
 * TestFlight-parity color field: collapsed, it shows only the current swatch
 * (the web app rendered just the swatch with a native color input behind it).
 * The heavy full-spectrum picker (reanimated-color-picker panel + hue slider)
 * mounts ONLY after the user taps to change the color, and unmounts on Done —
 * so Settings editors no longer pay for gesture/reanimated picker instances
 * they are not using.
 */
export function ColorPickerField({ value, onChange, shape = 'circle' }: Props) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const radius = shape === 'circle' ? 13 : 5;

  if (!open) {
    return (
      <Pressable
        style={styles.row}
        onPress={() => setOpen(true)}
        hitSlop={6}
        accessibilityLabel={t('editor.selectColor')}>
        <View style={[styles.swatch, { backgroundColor: value, borderRadius: radius }]} />
        <Text style={styles.hint}>{`${t('editor.color')} · ${t('settings.tapToChange')}`}</Text>
      </Pressable>
    );
  }

  return (
    <View style={styles.expanded}>
      <ColorPicker value={value} onChange={onChange} shape={shape} />
      <Pressable style={styles.doneBtn} onPress={() => setOpen(false)} hitSlop={4}>
        <Text style={styles.doneText}>{t('common.done')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 2 },
  swatch: { width: 26, height: 26, borderWidth: 1, borderColor: Palette.ink25 },
  hint: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  expanded: { gap: 10 },
  doneBtn: {
    alignSelf: 'flex-end',
    backgroundColor: 'rgba(0,128,0,0.25)',
    borderRadius: Radius.pill,
    paddingHorizontal: 18,
    paddingVertical: 8,
  },
  doneText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
});
