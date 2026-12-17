import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Type } from '@/theme/skeypr';

/**
 * Explanations live behind this, not on the screen (Eli, 2026-11-01: "it cant
 * just be blocks of text everywhere"). A screen says what it is in a few
 * words; anything longer is one tap away.
 */
export function MoreInfo({ text, label }: { text: string; label?: string }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.root}>
      <Pressable onPress={() => setOpen((v) => !v)} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: open }} testID="more-info" style={styles.row}>
        <View style={styles.mark}>
          <Text style={styles.markText}>i</Text>
        </View>
        <Text style={styles.label}>{label ?? t('common.moreInfo')}</Text>
      </Pressable>
      {open ? <Text style={styles.body}>{text}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 6, paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  mark: { width: 16, height: 16, borderRadius: 8, borderWidth: 1, borderColor: Palette.textMuted, alignItems: 'center', justifyContent: 'center' },
  markText: { fontFamily: Fonts.serifBold, color: Palette.textMuted, fontSize: 10, lineHeight: 12 },
  label: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  body: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption, lineHeight: 18 },
});
