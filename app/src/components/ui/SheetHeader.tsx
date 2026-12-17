import type { ReactNode } from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import { BackLink } from '@/components/ui/BackLink';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette } from '@/theme/skeypr';

type Props = {
  title?: string;
  onClose: () => void;
  /** Extra control at the right end (a mic, a save), rendered as given. */
  right?: ReactNode;
  style?: StyleProp<ViewStyle>;
  titleStyle?: StyleProp<TextStyle>;
};

/**
 * The one header every sheet and popover uses: the back button at the top
 * left, the title beside it, an optional control at the right end.
 *
 * A sheet without a visible exit is a dead end. The add-event sheet shipped
 * that way, an 88% tall panel with the keyboard up and only a sliver of
 * backdrop to tap, which is the bug report that produced this component. It
 * used to close with a ✕ at the top right; since 2026-11-03 the exit is the
 * same round chevron every screen has at the top left (Eli: "a permanent
 * back button on the top left"), so a sheet and a pushed screen leave the
 * same way.
 */
export function SheetHeader({ title, onClose, right, style, titleStyle }: Props) {
  const { t } = useLanguage();
  return (
    <View style={[styles.row, style]}>
      <BackLink onPress={onClose} label={t('common.close')} testID="sheet-close" />
      {title ? (
        <Text style={[styles.title, titleStyle]} numberOfLines={1}>
          {title}
        </Text>
      ) : (
        <View style={styles.flex} />
      )}
      {right ? <View style={styles.right}>{right}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 },
  flex: { flex: 1 },
  title: { flex: 1, fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 20 },
  right: { alignItems: 'center', justifyContent: 'center' },
});
