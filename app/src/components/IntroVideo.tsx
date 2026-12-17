import { useEventListener } from 'expo';
import { StatusBar } from 'expo-status-bar';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { HoldToSkip } from '@/components/HoldToSkip';
import { markIntroPlayedThisLaunch, markIntroSeen } from '@/lib/onboardingFlags';
import { suppressTouchFeedback } from '@/services/haptics';
import { startIntroHaptics, type IntroHapticsHandle } from '@/services/introHaptics';
import { useLanguage } from '@/state/LanguageContext';
import { Palette } from '@/theme/skeypr';

/**
 * The launch film, as an overlay.
 *
 * The clip lives at assets/onboarding/intro.mp4 (see assets/onboarding/README.md
 * to replace it). It runs ~70s, so Skip is always visible from the first frame.
 *
 * It is a full-bleed overlay rather than a screen of its own so that it can
 * DISSOLVE off whatever it was covering instead of being navigated away: the
 * first launch lays it over the signup screen, and when the film ends the
 * picture fades and "choose your username" is simply there underneath. A stack
 * transition would slide the film out of frame, which reads as the app moving
 * on rather than as the film finishing.
 *
 * The film is scored for the Taptic Engine as well as the speakers: a haptic
 * track cut to its own edits and loudness plays alongside it, driven off the
 * video clock. See src/services/introHaptics.ts.
 *
 * Finishing (end, Skip, or an unplayable file) persists 'skeypr_intro_seen' and
 * latches the once-per-cold-launch flag BEFORE the fade starts, so a re-render
 * mid-dissolve can never decide the film still owes a play. `onDone` fires when
 * the last frame has gone, not when the video stopped — callers can unmount on
 * it without cutting the fade short.
 */

// Static require — Metro bundles the asset, so it must exist at build time.
const INTRO_VIDEO = require('../../assets/onboarding/intro.mp4');

/**
 * Long enough to read as the film receding rather than as a cut, short enough
 * that nobody waits on it. The sound rides the same curve — audio that stops
 * dead while the picture is still there sounds like a bug.
 */
const FADE_MS = 700;

export function IntroVideo({ onDone }: { onDone: () => void }) {
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();

  const player = useVideoPlayer(INTRO_VIDEO, (p) => {
    p.loop = false;
    p.play();
  });

  const haptics = useRef<IntroHapticsHandle | null>(null);
  const [fade] = useState(() => new Animated.Value(1));
  const volumeRamp = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearRamp = useCallback(() => {
    if (volumeRamp.current) {
      clearInterval(volumeRamp.current);
      volumeRamp.current = null;
    }
  }, []);

  // End / skip / load-error all funnel here exactly once.
  const finished = useRef(false);
  const done = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    // Silence the score on the same tick as the tap. Unmount would get here
    // too, but a Skip that keeps buzzing for a frame reads as the button not
    // having worked.
    haptics.current?.stop();
    // Both are safe to fire here: markIntroPlayedThisLaunch is module state
    // read synchronously by the router, and markIntroSeen swallows storage
    // errors rather than rejecting.
    markIntroPlayedThisLaunch();
    void markIntroSeen();

    // Take the sound down with the picture. Stepped by hand rather than off the
    // animation's listener: opacity runs on the native driver, where per-frame
    // JS callbacks are exactly what that driver exists to avoid.
    const startedAt = Date.now();
    volumeRamp.current = setInterval(() => {
      const k = Math.min(1, (Date.now() - startedAt) / FADE_MS);
      try {
        player.volume = 1 - k;
      } catch {
        // player already released — this is on its way out anyway
      }
      if (k >= 1) clearRamp();
    }, 40);

    Animated.timing(fade, {
      toValue: 0,
      duration: FADE_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start(({ finished: ran }) => {
      clearRamp();
      // An interrupted animation means something else already tore this down.
      if (ran) onDone();
    });
  }, [clearRamp, fade, onDone, player]);

  useEventListener(player, 'playToEnd', done);
  useEventListener(player, 'statusChange', ({ status }) => {
    // Unplayable asset (e.g. placeholder swapped for a corrupt file) — never
    // strand the user on a black screen.
    if (status === 'error') done();
  });

  // The film owns the whole surface and has its own score; a baseline buzz on
  // every tap of Skip would play against it.
  useEffect(() => suppressTouchFeedback(), []);

  // A dissolve cut short by an unmount leaves the ramp running otherwise.
  useEffect(() => clearRamp, [clearRamp]);

  // Haptic score, synced to the video clock. Reading currentTime off a
  // released player throws, so the getter is guarded and the effect tears the
  // scheduler down before the player goes away.
  useEffect(() => {
    const handle = startIntroHaptics(() => {
      // A launch that already finished should not buzz while the screen
      // tears down.
      if (finished.current) return null;
      try {
        return player.currentTime;
      } catch {
        return null;
      }
    });
    haptics.current = handle;
    return () => {
      handle.stop();
      haptics.current = null;
    };
  }, [player]);

  return (
    <Animated.View
      style={[styles.root, { opacity: fade }]}
      // Whatever is underneath is live — on first launch, a username field.
      // Claiming every touch keeps a stray tap during the film from reaching
      // it; RNGH runs natively, so Hold to skip is unaffected.
      onStartShouldSetResponder={() => true}>
      <StatusBar hidden />
      <VideoView
        player={player}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        nativeControls={false}
      />
      {/* Bottom right, out of the frame's way, and held rather than tapped —
          this sits over a film being shown to someone, where a stray tap would
          dismiss it with no undo. */}
      <HoldToSkip
        label={t('intro.skip')}
        hint={t('intro.skipHold')}
        onSkip={done}
        style={{ right: 22, bottom: Math.max(insets.bottom, 18) + 10 }}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // Absolute, not flex: this lies over the screen it will dissolve off.
  root: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: Palette.bg,
    zIndex: 10,
  },
});
