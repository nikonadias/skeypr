import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, Keyboard, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';

import { HeptagonRings } from '@/components/geometry/HeptagonRings';
import { LINGER_FADE_MS, LINGER_HOLD_MS } from '@/lib/lockLinger';
import * as biometric from '@/services/biometric';
import { useLanguage } from '@/state/LanguageContext';
import { useLock } from '@/state/LockContext';
import { Fonts, Palette, Radius, Spacing, Type } from '@/theme/skeypr';

/**
 * The lock, in two layers, because modal routes are presented by UIKit above
 * the root view and no zIndex there can reach them.
 *
 * AppLockGate puts the cover in a FullWindowOverlay, added to the window last,
 * so it sits over every sheet already open. LockScreenLayout puts the same
 * cover inside each route, so a sheet opened AFTER the lock (a deep link, a
 * tapped push) arrives already covered. The app underneath stays mounted, so
 * unlocking is instant and no state is lost.
 *
 * With `covered` and no lock (hydrating, or the app not active) the layer is
 * plain and opaque, because saying "locked" there would be untrue.
 */
/**
 * One panel for every phase, so nothing remounts between them (Eli,
 * 2026-11-04: "keep the same lock screen while Face ID runs"): `locked`
 * shows the rings, the line and the one button; `cover` (hydrating, the app
 * inactive, the Face ID sheet up) shows the same rings and line with no
 * button; `linger` is the moment after the unlock, the same view fading out
 * with touches passing through.
 */
function LockPanel({ phase }: { phase: 'locked' | 'cover' | 'linger' }) {
  const { t } = useLanguage();
  const { locked, unlock, unlocking } = useLock();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (phase !== 'linger') {
      opacity.setValue(1);
      return;
    }
    // Stopped on unmount: a delayed animation left running outlives a test file
    // and fires into the next one in the same worker (Easing on a torn down registry).
    const anim = Animated.timing(opacity, { toValue: 0, duration: LINGER_FADE_MS, delay: LINGER_HOLD_MS, useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [opacity, phase]);
  const [label, setLabel] = useState<biometric.BiometryLabel>('Face ID');

  useEffect(() => {
    let active = true;
    biometric
      .getBiometryLabel()
      .then((l) => {
        if (active) setLabel(l);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return (
    <Animated.View style={[styles.overlay, { opacity }]} pointerEvents={phase === 'linger' ? 'none' : 'auto'} testID={phase === 'locked' ? 'lock-panel' : phase === 'linger' ? 'lock-linger' : 'lock-cover'}>
      <View style={styles.heptagon}>
        <HeptagonRings size={180} variant="outline" activeRing={0} />
      </View>
      {/* Eli, 2026-11-03: a line under the rings every time the app opens locked.
          2026-11-04: it fades in and, after the unlock, stays on its own for a
          moment (LingerPanel) so it gets read; and nothing says "locked", the
          button alone says what to do. */}
      <FadeIn>
        <Text style={styles.quote}>{t('lock.quote')}</Text>
        <Text style={styles.quoteBy}>{t('lock.quoteBy')}</Text>
      </FadeIn>

      {/* The button is drawn in every phase but the linger, so the screen at
          launch (hydrating) and the screen under the Face ID sheet are the
          same picture (Eli, 2026-11-04); it only answers a tap when locked. */}
      {phase !== 'linger' ? (
      <Pressable
        onPress={() => { if (locked) void unlock(); }}
        disabled={unlocking || !locked}
        style={({ pressed }) => [
          styles.button,
          pressed && styles.buttonPressed,
          unlocking && styles.buttonDisabled,
        ]}
        accessibilityRole="button"
        accessibilityLabel={t('lock.unlockA11y').replace('{label}', label)}
      >
        {unlocking && locked ? (
          <ActivityIndicator color={Palette.green} />
        ) : (
          <Text style={styles.buttonText}>{label}</Text>
        )}
      </Pressable>
      ) : null}
    </Animated.View>
  );
}

/** Fades its child in over 700 ms after a short beat, so the eye lands on it. */
function FadeIn({ children }: { children: ReactNode }) {
  const [opacity] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const anim = Animated.timing(opacity, { toValue: 1, duration: 700, delay: 150, useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [opacity]);
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}


/**
 * True for a moment after `locked` turns false: the cover stays, showing the
 * rings and the line alone, long enough to read every time (Eli, 2026-11-04:
 * "the quote stays a bit longer so the reader will read it every time they
 * log in"). Never on first mount, only on a real unlock.
 */
export function useLingerAfterUnlock(locked: boolean): boolean {
  const [lingering, setLingering] = useState(false);
  const wasLocked = useRef(locked);
  useEffect(() => {
    const was = wasLocked.current;
    wasLocked.current = locked;
    if (!was || locked) return;
    setLingering(true);
    const id = setTimeout(() => setLingering(false), LINGER_HOLD_MS + LINGER_FADE_MS);
    return () => clearTimeout(id);
  }, [locked]);
  return lingering;
}

/** Wraps one route, through the Stack's screenLayout. */
export function LockScreenLayout({ children }: { children: ReactNode }) {
  const { locked, covered } = useLock();
  const lingering = useLingerAfterUnlock(locked);
  const phase = locked ? 'locked' : lingering ? 'linger' : covered ? 'cover' : null;
  return (
    <View style={styles.root}>
      {children}
      {phase ? <LockPanel phase={phase} /> : null}
    </View>
  );
}

export function AppLockGate({ children }: { children: ReactNode }) {
  const { locked, covered, unlock } = useLock();

  // Auto-prompt once when the lock appears, so the user isn't forced to tap.
  useEffect(() => {
    if (!locked) return;
    Keyboard.dismiss();
    void unlock();
  }, [locked, unlock]);

  const lingering = useLingerAfterUnlock(locked);
  // Locked outranks the linger, the linger outranks the plain cover: the Face ID
  // sheet makes the app inactive mid-unlock, and the panel must not change.
  const phase = locked ? 'locked' : lingering ? 'linger' : covered ? 'cover' : null;
  const layer = phase ? <LockPanel phase={phase} /> : null;
  return (
    <View style={styles.root}>
      {children}
      {layer && Platform.OS === 'ios' ? <FullWindowOverlay>{layer}</FullWindowOverlay> : null}
      {layer && Platform.OS !== 'ios' ? layer : null}
    </View>
  );
}

const styles = StyleSheet.create({
  quote: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, lineHeight: 21, textAlign: 'center', fontStyle: 'italic', paddingHorizontal: 36, marginTop: 6 },
  quoteBy: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 18, textAlign: 'center', paddingTop: 6, marginBottom: 18 },
  root: { flex: 1, backgroundColor: Palette.bg },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: Palette.bg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.xl,
    zIndex: 9999,
    elevation: 9999,
  },
  heptagon: {
    marginBottom: Spacing.xl,
  },
  title: {
    color: Palette.text,
    fontFamily: Fonts.serifBold,
    fontSize: Type.screenTitle,
    textAlign: 'center',
    marginBottom: Spacing.sm,
  },
  subtitle: {
    color: Palette.textMuted,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: Spacing.xl,
  },
  button: {
    borderWidth: 1,
    borderColor: Palette.green,
    borderRadius: Radius.pill,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.xl,
    minWidth: 220,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonPressed: { backgroundColor: 'rgba(0,128,0,0.15)' },
  buttonDisabled: { opacity: 0.6 },
  buttonText: {
    color: Palette.text,
    fontFamily: Fonts.serifBold,
    fontSize: Type.cardTitleSm,
    letterSpacing: 0.5,
  },
});
