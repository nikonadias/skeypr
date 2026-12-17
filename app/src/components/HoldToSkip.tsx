import { useCallback } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedProps,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { heavyFeedback, selectionFeedback } from '@/services/haptics';
import { Fonts, Palette, Type } from '@/theme/skeypr';

/**
 * Hold-to-skip: a ring that fills while you hold, and skips when it closes.
 *
 * A tap is the wrong gesture for this. It sits over a film people are being
 * shown, one stray touch dismisses the thing you were showing them, and there
 * is no undo. A hold cannot be triggered by accident, and the filling ring
 * makes the commitment visible the whole way — let go and it unwinds.
 *
 * The ring is drawn as a stroked circle whose dash offset is animated: at full
 * offset the dash is entirely off-screen (empty), at zero it has travelled the
 * whole circumference (closed). Rotated -90° so it starts at twelve o'clock
 * rather than at three.
 */

const SIZE = 62;
const STROKE = 3;
const R = (SIZE - STROKE) / 2;
const C = 2 * Math.PI * R;

/**
 * How long the hold takes.
 *
 * Long enough that a brush of the screen never skips, short enough that
 * someone who means it does not wonder whether it is working. 900ms sits about
 * where a deliberate press stops feeling instant and starts feeling held.
 */
const HOLD_MS = 900;

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export function HoldToSkip({
  label,
  hint,
  onSkip,
  style,
}: {
  label: string;
  hint: string;
  onSkip: () => void;
  style?: object;
}) {
  const progress = useSharedValue(0);

  // A tick when the hold registers, a strike when it completes. Deliberately
  // just those two: the film is playing its own score underneath, and a
  // crescendo under the finger would compete with it.
  const began = useCallback(() => selectionFeedback(), []);
  const completed = useCallback(() => {
    heavyFeedback();
    onSkip();
  }, [onSkip]);

  const gesture = Gesture.LongPress()
    .minDuration(HOLD_MS)
    // Never cancel from a small finger roll — this is a press, not a drag.
    .maxDistance(60)
    .onBegin(() => {
      progress.value = withTiming(1, { duration: HOLD_MS });
      runOnJS(began)();
    })
    .onStart(() => {
      runOnJS(completed)();
    })
    .onFinalize(() => {
      // Unwinds faster than it filled: letting go should feel like release,
      // not like a second animation you have to wait out.
      progress.value = withTiming(0, { duration: 200 });
    });

  const ring = useAnimatedProps(() => ({
    strokeDashoffset: C * (1 - progress.value),
  }));

  return (
    <GestureDetector gesture={gesture}>
      <View style={[styles.root, style]} collapsable={false}>
        <View style={styles.dial}>
          <Svg width={SIZE} height={SIZE}>
            {/* Track. */}
            <Circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={R}
              stroke={Palette.hairline}
              strokeWidth={STROKE}
              fill="rgba(0,0,0,0.45)"
            />
            {/* Fill. */}
            <AnimatedCircle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={R}
              stroke={Palette.green}
              strokeWidth={STROKE}
              fill="none"
              strokeLinecap="round"
              strokeDasharray={C}
              animatedProps={ring}
              // Start at twelve o'clock instead of three.
              transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
            />
          </Svg>
          <Text style={styles.label}>{label}</Text>
        </View>
        {/* Says what to do — a ring that fills on hold is not discoverable to
            someone being handed the phone for the first time. */}
        <Text style={styles.hint}>{hint}</Text>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: { position: 'absolute', alignItems: 'center' },
  dial: { width: SIZE, height: SIZE, alignItems: 'center', justifyContent: 'center' },
  label: {
    position: 'absolute',
    fontFamily: Fonts.serif,
    color: Palette.text,
    fontSize: Type.caption,
  },
  hint: {
    marginTop: 5,
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.caption,
  },
});
