import { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackLink } from '@/components/ui/BackLink';
import { READABLE_WIDTH, useLayout } from '@/components/useLayout';
import { Fonts, Palette, Type } from '@/theme/skeypr';

/**
 * The top-safe-area wrapper every tab screen sits in.
 *
 * Skeypr's screens were drawn for a phone. On a wide window (an iPad) they are
 * held at a readable width and centred rather than stretched edge to edge — a
 * 1,000 pt wide settings tile is not a design. A screen that genuinely lays
 * itself out for the room (two panes) passes `wide` and gets all of it.
 */
/**
 * A page arriving (Eli, 2026-11-18: "whenever i click a button or a page we
 * can see it grow"): from a little small and clear to full size. React
 * Native's own Animated on the native driver, because nearly every screen
 * imports this file.
 */
function usePageIn(still: boolean | undefined) {
  const t = useRef(new Animated.Value(still ? 1 : 0)).current;
  useEffect(() => {
    if (still) return;
    Animated.timing(t, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [still, t]);
  return { opacity: t, transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) }] };
}

export function Screen({
  children,
  style,
  wide,
  onBack,
  clear,
  passTouches,
  still,
}: {
  children: React.ReactNode;
  style?: ViewStyle;
  wide?: boolean;
  /** When given, the one back button sits at the top left (Eli, 2026-11-03: permanent, consistent). */
  onBack?: () => void;
  /** No background of its own, so whatever lies behind shows through (the day fan, Eli 2026-11-14). */
  clear?: boolean;
  /** Only the children take touches; the screen's own area lets them through (the day fan's top sheet). */
  passTouches?: boolean;
  /** Arrives without the grow: the calendar's views, which have their own zoom between modes. */
  still?: boolean;
}) {
  const { regular } = useLayout();
  const pageIn = usePageIn(still);
  return (
    <SafeAreaView style={[styles.root, clear && styles.clear]} edges={['top']} pointerEvents={passTouches ? 'box-none' : 'auto'}>
      {/* Inside the body, not beside it: an absolute child of the SafeAreaView
          ignores its top padding and lands on the status bar (Connect, 2026-11-04). */}
      <Animated.View style={[styles.body, regular && !wide && styles.readable, style, pageIn]} pointerEvents={passTouches ? 'box-none' : 'auto'}>
        {children}
        {onBack ? <BackLink float onPress={onBack} /> : null}
      </Animated.View>
    </SafeAreaView>
  );
}

export function ScreenTitle({ children }: { children: React.ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  body: { flex: 1 },
  clear: { backgroundColor: 'transparent' },
  readable: { width: '100%', maxWidth: READABLE_WIDTH, alignSelf: 'center' },
  title: {
    fontFamily: Fonts.serif,
    color: Palette.text,
    fontSize: Type.screenTitle,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 8,
  },
});
