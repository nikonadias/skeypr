import { StyleSheet, Text, View } from 'react-native';

import { Fonts, Palette, Radius, Signals, Type } from '@/theme/skeypr';

/**
 * An always-visible explanation of a state the user did not choose and cannot
 * otherwise see.
 *
 * Exists because a correct-but-silent fallback reads as a broken app: when the
 * contact store fails to load, the user sees an empty list and concludes their
 * data is gone, when in fact it is being actively protected. A state that only
 * lives in a console.warn does not exist.
 *
 * `tone` maps to how alarmed the user should be, not to how unusual the state is
 * internally: 'info' for "this is handled", 'warn' for "you need to act".
 */
export function Notice({
  title,
  body,
  tone = 'info',
}: {
  title: string;
  body?: string;
  tone?: 'info' | 'warn';
}) {
  return (
    <View style={[styles.root, tone === 'warn' ? styles.warn : styles.info]}>
      <Text style={styles.title}>{title}</Text>
      {body ? <Text style={styles.body}>{body}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    borderRadius: Radius.card,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 4,
    borderLeftWidth: 3,
    backgroundColor: Palette.card,
  },
  info: { borderLeftColor: Palette.ringBright },
  warn: { borderLeftColor: Signals.orangeRed },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  body: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption, lineHeight: 17 },
});
