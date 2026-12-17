import { StyleSheet, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import Svg, { Polyline } from 'react-native-svg';

import { useLanguage } from '@/state/LanguageContext';
import { Palette } from '@/theme/skeypr';

type Props = {
  onPress: () => void;
  /** What VoiceOver says (Back, Done, Close, a list's name). Never drawn: the control is the chevron. */
  label?: string;
  /** Pin it to the top left corner of the nearest positioned parent, the way the gear sits top right. */
  float?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Kept for callers that styled the old text link; ignored. */
  textStyle?: StyleProp<TextStyle>;
  testID?: string;
};

export const BACK_SIZE = 40;

/**
 * The chevron is two sides of Skeypr's heptagon meeting at a vertex: the
 * interior angle of a regular heptagon, 900 / 7 = 128.57 degrees, so each
 * arm leaves the axis at 64.29 degrees. Eli, 2026-11-03: "the same angle as
 * two sides of the heptagon, and slightly bolder." Arm length 11 on a 40 pt
 * button, apex at the left, stroke 2.6 with round ends.
 */
const ARM = 11;
const HALF = (Math.PI * (900 / 7)) / 360; // half the interior angle, in radians
const APEX_X = BACK_SIZE / 2 - 2;
const APEX_Y = BACK_SIZE / 2;
const DX = ARM * Math.cos(HALF);
const DY = ARM * Math.sin(HALF);
const CHEVRON = `${APEX_X + DX},${APEX_Y - DY} ${APEX_X},${APEX_Y} ${APEX_X + DX},${APEX_Y + DY}`;

/**
 * The one way back, everywhere.
 *
 * Eli, 2026-11-03: "a permanent back button on the top left, our back
 * buttons are not consistent." Before this the app had a serif "‹ Back"
 * link, a "Done" in a bottom corner, a "Close", a "Cancel", a ✕ at the top
 * right of every sheet, and a bare "Lists" in the importer. They are all this
 * now: a 40 pt round button with the heptagon chevron, the mirror of the gear
 * at the top right of the calendar, at the top left of whatever it closes.
 * The label is still passed for VoiceOver, so "Done" reads as Done, but it
 * is never drawn.
 */
export function BackLink({ onPress, label, float, style, testID }: Props) {
  const { t } = useLanguage();
  const text = label ?? t('common.back');
  return (
    <Pressable
      onPress={onPress}
      hitSlop={10}
      style={[styles.root, float && styles.float, style]}
      accessibilityRole="button"
      accessibilityLabel={text}
      testID={testID ?? 'back-button'}>
      <Svg width={BACK_SIZE} height={BACK_SIZE} viewBox={`0 0 ${BACK_SIZE} ${BACK_SIZE}`}>
        <Polyline points={CHEVRON} fill="none" stroke={Palette.text} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    width: BACK_SIZE,
    height: BACK_SIZE,
    borderRadius: BACK_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Palette.ink08,
  },
  float: { position: 'absolute', top: 6, left: 14, zIndex: 20 },
});
