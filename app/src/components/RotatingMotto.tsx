import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';

import type { TransKey } from '@/lib/translations';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Type } from '@/theme/skeypr';

/**
 * The line at the foot of the Utilities hub.
 *
 * Skeypr's whole argument is that your hours are yours to aim, so the hub says
 * it out loud instead of leaving dead space under the cards. Ten lines, one at
 * a time, crossfading slowly — slow enough to read twice and ignore once,
 * rather than a ticker that pulls the eye off the cards above it.
 *
 * Starts on a different line each mount so opening Utilities twice in a row
 * does not read as the same static caption.
 */

const MOTTOS: TransKey[] = [
  'motto.1',
  'motto.2',
  'motto.3',
  'motto.4',
  'motto.5',
  'motto.6',
  'motto.7',
  'motto.8',
  'motto.9',
  'motto.10',
];

/** Long enough to read without hurrying, short enough to see it change. */
const HOLD_MS = 9000;
const FADE_MS = 600;

/**
 * `keys` swaps in another set of lines (the Ramble page runs the writing
 * quotes through the same crossfade); `style` sits on the wrap.
 */
export function RotatingMotto({ keys, byKeys, style }: { keys?: readonly TransKey[]; /** Parallel to `keys`: who said each line, drawn on its own line under it. */ byKeys?: readonly TransKey[]; style?: StyleProp<ViewStyle> } = {}) {
  const { t } = useLanguage();
  const lines = keys ?? MOTTOS;
  const [index, setIndex] = useState(() => Math.floor(Math.random() * lines.length));
  // useState, not useRef: reading ref.current during render is a hooks violation.
  const [opacity] = useState(() => new Animated.Value(1));

  useEffect(() => {
    const id = setInterval(() => {
      // Fade out, swap the text while it is invisible, fade back in — so the
      // line never changes mid-word in front of the reader.
      Animated.timing(opacity, { toValue: 0, duration: FADE_MS, useNativeDriver: true }).start(
        ({ finished }) => {
          if (!finished) return;
          setIndex((i) => (i + 1) % lines.length);
          Animated.timing(opacity, {
            toValue: 1,
            duration: FADE_MS,
            useNativeDriver: true,
          }).start();
        },
      );
    }, HOLD_MS);
    return () => clearInterval(id);
  }, [lines.length, opacity]);

  return (
    <Animated.View style={[styles.wrap, style, { opacity }]}>
      <Text style={styles.text}>{t(lines[index % lines.length]!)}</Text>
      {byKeys ? <Text style={styles.by}>{t(byKeys[index % lines.length]!)}</Text> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 24, paddingTop: 28, paddingBottom: 8 },
  text: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.body,
    lineHeight: 21,
    textAlign: 'center',
    fontStyle: 'italic',
  },
  by: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 18, textAlign: 'center', paddingTop: 6 },
});
