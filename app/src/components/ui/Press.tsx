import { forwardRef, useCallback, useRef, useState, type ComponentType } from 'react';
import {
  Animated,
  Pressable as NativePressable,
  useWindowDimensions,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PressableProps,
  type StyleProp,
  type View,
  type ViewStyle,
} from 'react-native';

// React Native's own Animated, not Reanimated: this file is imported by nearly
// every screen, and a plain scale on the native driver needs nothing more.
// Typed loosely on purpose: the animated wrapper's own prop types do not take
// a forwarded View ref alongside an animated style. Props are checked on the
// way in, by this file's own Props.
const AnimatedPressable = Animated.createAnimatedComponent(NativePressable) as unknown as ComponentType<Record<string, unknown>>;

type Props = Omit<PressableProps, 'style'> & {
  style?: StyleProp<ViewStyle>;
  /** Never moves under the finger: a backdrop, a sheet, a row that only blocks touches. */
  still?: boolean;
};

/**
 * The app's Pressable (Eli, 2026-11-18: "add animations to all of the buttons
 * so whenever i click a button or a page we can see it grow or shrink"). A
 * drop in for React Native's: every screen imports this one, so every button
 * answers the finger the same way. It shrinks while held and springs back a
 * touch past its size on release.
 *
 * What does not move: anything disabled, anything with nothing to press, and
 * anything taller than half the screen, which is a backdrop or a sheet and
 * would show its edges if it shrank. Wide things (a card, a full width
 * button) shrink less than small ones, so the travel at their edges is about
 * the same.
 */
export const Pressable = forwardRef<View, Props>(function Press(
  { style, onPressIn, onPressOut, onLayout, still, disabled, onPress, onLongPress, ...rest },
  ref,
) {
  const { width: screenW, height: screenH } = useWindowDimensions();
  const scale = useRef(new Animated.Value(1)).current;
  // 'none' until measured, so nothing shrinks before its size is known.
  const [depth, setDepth] = useState(0);

  const measure = useCallback(
    (e: LayoutChangeEvent) => {
      onLayout?.(e);
      const { width, height } = e.nativeEvent.layout;
      const next = height > screenH * 0.5 ? 0 : width > screenW * 0.6 ? 0.975 : 0.93;
      setDepth((was) => (was === next ? was : next));
    },
    [onLayout, screenW, screenH],
  );

  const moves = !still && !disabled && depth > 0 && !!(onPress || onLongPress);

  const pressIn = useCallback(
    (e: GestureResponderEvent) => {
      if (moves) Animated.timing(scale, { toValue: depth, duration: 90, useNativeDriver: true }).start();
      onPressIn?.(e);
    },
    [moves, depth, onPressIn, scale],
  );
  const pressOut = useCallback(
    (e: GestureResponderEvent) => {
      // Always let go, even if it stopped being pressable while held.
      Animated.spring(scale, { toValue: 1, damping: 11, stiffness: 320, mass: 0.6, useNativeDriver: true }).start();
      onPressOut?.(e);
    },
    [onPressOut, scale],
  );


  return (
    <AnimatedPressable
      ref={ref}
      {...rest}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      onLayout={measure}
      onPressIn={pressIn}
      onPressOut={pressOut}
      style={[style, { transform: [{ scale }] }]}
    />
  );
});
