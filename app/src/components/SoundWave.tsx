import type { AudioRecorder } from 'expo-audio';
import { useEffect } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import {
  barHeight,
  barOpacity,
  barPhase,
  normalizeMetering,
  WAVE_BAR_COUNT,
  WAVE_MAX_HEIGHT,
} from '@/lib/soundWaveMath';
import { Palette } from '@/theme/skeypr';

/** How often we sample the recorder's metering (JS-side; writes a shared value only). */
const METER_POLL_MS = 100;
/** The looping UI-thread clock covers this many seconds before wrapping. */
const CLOCK_LOOP_S = 2;

type Props = {
  /**
   * Recorder to meter. Create it with `isMeteringEnabled: true` in its options
   * or the bars fall back to the idle ripple.
   */
  recorder: AudioRecorder;
  /** Animate + poll only while true (i.e. while actually recording). */
  active: boolean;
  style?: ViewStyle;
};

function Bar({ clock, level, index }: { clock: SharedValue<number>; level: SharedValue<number>; index: number }) {
  const animated = useAnimatedStyle(() => {
    const phase = barPhase(clock.value, index);
    return {
      height: barHeight(phase, level.value),
      opacity: barOpacity(phase),
    };
  });
  return <Animated.View style={[styles.bar, animated]} />;
}

/**
 * The TestFlight "Speak to Skeypr" waveform: 8 thin neon-green bars rippling in a
 * staggered wave (see skeypr-main `animate-wave`), here additionally driven by the
 * live microphone level. Fully worklet-driven — the only JS work is a 10 Hz poll of
 * `recorder.getStatus().metering` written into a shared value; no per-frame setState.
 */
export function SoundWave({ recorder, active, style }: Props) {
  const clock = useSharedValue(0); // seconds, loops 0→CLOCK_LOOP_S on the UI thread
  const level = useSharedValue(0); // normalised mic level 0…1

  useEffect(() => {
    if (!active) {
      cancelAnimation(clock);
      clock.value = 0;
      level.value = withTiming(0, { duration: 200 });
      return;
    }

    clock.value = 0;
    clock.value = withRepeat(
      withTiming(CLOCK_LOOP_S, { duration: CLOCK_LOOP_S * 1000, easing: Easing.linear }),
      -1,
      false,
    );

    const timer = setInterval(() => {
      try {
        const metering = recorder.getStatus().metering;
        const norm =
          metering == null || !isFinite(metering)
            ? 0.6 // metering unavailable → steady mid-level wave (pure TestFlight look)
            : normalizeMetering(metering);
        level.value = withTiming(norm, { duration: METER_POLL_MS + 30 });
      } catch {
        // Recorder mid-teardown — skip this tick rather than crash the UI.
      }
    }, METER_POLL_MS);

    return () => {
      clearInterval(timer);
      cancelAnimation(clock);
    };
  }, [active, recorder, clock, level]);

  return (
    <View style={[styles.row, style]} pointerEvents="none">
      {Array.from({ length: WAVE_BAR_COUNT }, (_, i) => (
        <Bar key={i} clock={clock} level={level} index={i} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    height: WAVE_MAX_HEIGHT + 8,
  },
  bar: {
    width: 4,
    borderRadius: 2,
    backgroundColor: Palette.green,
  },
});
