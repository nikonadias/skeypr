import { StyleSheet, Text, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { Fonts, Palette, Type } from '@/theme/skeypr';

/** Design-system button radius (buttons = 16; pills use Radius.pill, cards Radius.card). */
export const BUTTON_RADIUS = 16;

type ButtonProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
};

/** Filled CTA: deep-green background, white serif-bold label. Green is never the text color. */
export function PrimaryButton({ label, onPress, disabled, style, textStyle }: ButtonProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[styles.primary, disabled && styles.primaryDisabled, style]}>
      <Text style={[styles.primaryText, textStyle]}>{label}</Text>
    </Pressable>
  );
}

/** Secondary action: transparent with a hairline border and dim label. */
export function GhostButton({ label, onPress, disabled, style, textStyle }: ButtonProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[styles.ghost, disabled && styles.ghostDisabled, style]}>
      <Text style={[styles.ghostText, textStyle]}>{label}</Text>
    </Pressable>
  );
}

/** Destructive plain-text action (sign out, delete, disconnect). */
export function DangerLink({ label, onPress, disabled, style, textStyle }: ButtonProps) {
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={8} style={[styles.dangerRow, style]}>
      <Text style={[styles.dangerText, textStyle]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  primary: {
    backgroundColor: Palette.greenDeep,
    borderRadius: BUTTON_RADIUS,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryDisabled: { opacity: 0.6, backgroundColor: Palette.surface3 },
  primaryText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
  ghost: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: Palette.ink35,
    borderRadius: BUTTON_RADIUS,
    paddingVertical: 14,
    alignItems: 'center',
  },
  ghostDisabled: { opacity: 0.5 },
  ghostText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  dangerRow: { paddingVertical: 4, alignItems: 'center' },
  dangerText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body },
});
