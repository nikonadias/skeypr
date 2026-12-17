import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Polygon } from 'react-native-svg';

import { polygonPoints } from '@/components/geometry/polygon';
import { heavyFeedback, tapFeedback } from '@/services/haptics';
import { useLanguage } from '@/state/LanguageContext';
import { useTourTarget } from '@/state/TourContext';
import { Fonts, Palette, Type } from '@/theme/skeypr';

/**
 * The one control at the bottom of the calendar (Eli, 2026-11-14): a heptagon
 * that spreads out into up to seven choices, one off each of its corners, the
 * first straight up. Tap opens and closes it, a hold is the shortcut for the
 * first item's hold action (Add by voice). Everything else that used to sit at
 * the bottom (tab bar, clock, M W D L, the events and reminders panel) is gone.
 *
 * With `onTap` the two trade places (Eli, 2026-11-19: "for the main heptagon
 * button on the bottom have it open the skeypr input"): a tap does the one
 * thing, and a hold opens the choices.
 */

export type HeptaMenuItem = {
  key: string;
  label: string;
  icon: ReactNode;
  onPress: () => void;
};

type Props = {
  /** Clockwise from the top corner. Seven at most, one per corner. */
  items: HeptaMenuItem[];
  /** Tap the closed button. When given, a hold is what opens the menu. */
  onTap?: () => void;
  /** Hold the closed button. */
  onHold?: () => void;
  /** Told each time the menu opens or closes. */
  onOpenChange?: (open: boolean) => void;
};

const BUTTON = 60;
/** The closed button's size, for whatever sits on top of it (the calendar's mode selector). */
export const MENU_BUTTON = BUTTON;
const ITEM = 48;
/** Corner to item centre, from the button's centre. The same for all seven. */
const REACH = 96;
/**
 * How far the closed button sits above the screen's bottom edge (Eli,
 * 2026-11-17: "move the bottom heptagon up a bit", it was inset - 18).
 * Whatever sits on top of the button places itself from this too.
 */
export const menuButtonBottom = (insetBottom: number) => Math.max(insetBottom - 4, 12);
/** The button rises this far when it opens, so the lower corners have room. */
const LIFT = 84;
const STEP = 360 / 7;
/** The hub is big enough to hold every corner: a touch outside a view's own bounds never lands on iOS. */
const HUB = 2 * (REACH + 48);
const HEPT = polygonPoints(50, 50, 46, 7, -90);

function MenuItem({ item, index, count, progress, onDone }: { item: HeptaMenuItem; index: number; count: number; progress: SharedValue<number>; onDone: () => void }) {
  // Spread evenly around the button whatever the count: seven sit one per
  // corner, five sit 72 degrees apart.
  const angle = ((-90 + index * (360 / count)) * Math.PI) / 180;
  const dx = Math.cos(angle) * REACH;
  const dy = Math.sin(angle) * REACH;
  // Each corner leaves a beat after the one before it, clockwise from the top.
  const from = index * 0.05;
  const style = useAnimatedStyle(() => {
    const t = interpolate(progress.value, [from, 1], [0, 1], Extrapolation.CLAMP);
    // The spring's overshoot is let through on the way out, so each one lands.
    // Every corner's run ends at progress 1, so open they all stand exactly
    // REACH out (Eli, 2026-11-17: "equal distance apart"). It ended at
    // from + 0.7 and kept extending, which left the first corner 43 percent
    // further out than the last.
    const reach = interpolate(progress.value, [from, 1], [0, 1], Extrapolation.EXTEND);
    return {
      opacity: t,
      transform: [{ translateX: dx * reach }, { translateY: dy * reach }, { scale: 0.4 + 0.6 * t }],
    };
  });
  const ray = useAnimatedStyle(() => {
    const t = interpolate(progress.value, [from, 1], [0, 1], Extrapolation.CLAMP);
    return { opacity: t * 0.7, transform: [{ rotateZ: `${(angle * 180) / Math.PI}deg` }, { translateX: BUTTON / 2 }, { scaleX: t }] };
  });
  return (
    <>
      <Animated.View pointerEvents="none" style={[styles.ray, ray]} />
      <Animated.View style={[styles.item, style]}>
        <Pressable
          onPress={() => {
            tapFeedback();
            onDone();
            item.onPress();
          }}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={item.label}
          testID={`menu-${item.key}`}
          style={styles.itemPress}>
          <View style={styles.itemFace}>
            <Svg width={ITEM} height={ITEM} viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
              <Polygon points={HEPT} fill={Palette.bg} stroke={Palette.ringDim} strokeWidth={3} strokeLinejoin="round" />
            </Svg>
            {item.icon}
          </View>
          <Text style={styles.itemLabel} numberOfLines={1}>
            {item.label}
          </Text>
        </Pressable>
      </Animated.View>
    </>
  );
}

export function HeptaMenu({ items, onTap, onHold, onOpenChange }: Props) {
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const tourTarget = useTourTarget('menu-button');
  const progress = useSharedValue(0);

  // The finger that opened the menu by holding is still down. Lifting it must
  // not count as a tap on anything: on the simulator the menu opened under the
  // hold and shut again the moment the finger came up.
  const holding = useRef(false);

  const show = (next: boolean) => {
    if (!next && holding.current) return;
    setOpen(next);
    onOpenChange?.(next);
    progress.value = next
      ? withSpring(1, { damping: 15, stiffness: 170, mass: 0.9 })
      : withTiming(0, { duration: 190, easing: Easing.in(Easing.quad) });
  };

  const backdrop = useAnimatedStyle(() => ({ opacity: interpolate(progress.value, [0, 1], [0, 1], Extrapolation.CLAMP) }));
  // The hub rises and turns one face as it opens; the corners stay corners.
  const hub = useAnimatedStyle(() => ({
    transform: [{ translateY: -LIFT * progress.value }],
  }));
  const face = useAnimatedStyle(() => ({ transform: [{ rotateZ: `${STEP * progress.value}deg` }] }));

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {/* The dim only exists while open: a closed menu leaves nothing over the
          calendar, not even an invisible layer VoiceOver could land on. */}
      <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, backdrop]} pointerEvents={open ? 'auto' : 'none'} accessibilityElementsHidden={!open} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
        {open ? <Pressable style={StyleSheet.absoluteFill} onPress={() => show(false)} accessibilityLabel={t('menu.close')} /> : null}
      </Animated.View>

      <Animated.View style={[styles.hub, { bottom: menuButtonBottom(insets.bottom) - (HUB - BUTTON) / 2 }, hub]} pointerEvents="box-none">
        {open && items.slice(0, 7).map((item, i) => <MenuItem key={item.key} item={item} index={i} count={Math.min(items.length, 7)} progress={progress} onDone={() => show(false)} />)}
        <Pressable
          onPress={() => {
            heavyFeedback();
            if (onTap && !open) onTap();
            else show(!open);
          }}
          onLongPress={
            (onTap || onHold) && !open
              ? () => {
                  heavyFeedback();
                  if (onTap) {
                    holding.current = true;
                    show(true);
                  } else onHold?.();
                }
              : undefined
          }
          onTouchEnd={() => setTimeout(() => (holding.current = false), 350)}
          onTouchCancel={() => setTimeout(() => (holding.current = false), 350)}
          delayLongPress={380}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={open ? t('menu.close') : t('menu.open')}
          ref={tourTarget.ref}
          onLayout={tourTarget.onLayout}
          testID="menu-button">
          <Animated.View style={[styles.button, face]}>
            <Svg width={BUTTON} height={BUTTON} viewBox="0 0 100 100">
              {/* Green (Eli, 2026-11-17), the accent today and the now line carry. */}
              <Polygon points={HEPT} fill={Palette.green} />
            </Svg>
          </Animated.View>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { backgroundColor: 'rgba(0,0,0,0.6)' },
  hub: {
    position: 'absolute',
    alignSelf: 'center',
    width: HUB,
    height: HUB,
    alignItems: 'center',
    justifyContent: 'center',
  },
  button: { width: BUTTON, height: BUTTON },
  ray: {
    position: 'absolute',
    left: HUB / 2,
    top: HUB / 2 - 0.5,
    width: REACH - BUTTON / 2 - ITEM / 2 + 2,
    height: 1,
    backgroundColor: Palette.textDim,
    transformOrigin: 'left center',
  },
  item: {
    position: 'absolute',
    left: HUB / 2 - 40,
    top: HUB / 2 - ITEM / 2,
    width: 80,
    alignItems: 'center',
  },
  itemPress: { alignItems: 'center', gap: 3 },
  itemFace: { width: ITEM, height: ITEM, alignItems: 'center', justifyContent: 'center' },
  itemLabel: { fontFamily: Fonts.serif, fontSize: Type.caption, color: Palette.text },
});
