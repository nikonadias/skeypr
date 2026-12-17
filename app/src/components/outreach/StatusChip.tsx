import { StyleSheet, Text, View } from 'react-native';

import { STATUS_KEY } from '@/services/outreachHelpers';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Signals } from '@/theme/skeypr';
import type { ContactStatus } from '@/types/outreach';

/** Pipeline-status pill shown on contact rows and the contact header. */

const STATUS_COLOR: Record<ContactStatus, string> = {
  new: Palette.textMuted,
  attempted: Palette.textDim,
  sent: Signals.cyan,
  reached: Palette.green,
  voicemail: Signals.gold,
  'no-answer': Signals.orangeRed,
  replied: Signals.cyan,
  booked: Signals.green,
};

export function StatusChip({ status }: { status: ContactStatus }) {
  const { t } = useLanguage();
  const color = STATUS_COLOR[status];
  return (
    <View style={[styles.chip, { borderColor: color }]}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={[styles.label, { color }]}>{t(STATUS_KEY[status])}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  label: { fontFamily: Fonts.serif, fontSize: 10, letterSpacing: 0.5 },
});
