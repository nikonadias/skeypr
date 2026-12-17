import { usePathname } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, Platform, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';

import { HeptagonRings } from '@/components/geometry/HeptagonRings';
import { Pressable } from '@/components/ui/Press';
import { hush, loadTourSound, saveTourSound, say } from '@/services/tourVoice';
import { useLanguage } from '@/state/LanguageContext';
import { TOUR_LEVELS, tourSignal, useTour, useTourTargetRect, type TourRect } from '@/state/TourContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * The guided tour's card, and what it points at.
 *
 * Rendered once from src/app/_layout.tsx. On iOS it is drawn in a window of
 * its own above everything, sheets included: Utilities, Connect and the rest
 * open as sheets, and a sheet covers anything drawn in the app's own window.
 *
 * It is laid out like a game's guide (Eli, 2026-11-18: "built so it feels
 * like a video game walk through"): the level and its name at the top, the
 * line typed out as it is spoken, "Your move" when the step is the person's
 * to make, a "Done" that pops when they make it, and a bar that fills along
 * the whole run. The card keeps one place per kind of step and only its
 * words change, so nothing jumps.
 */

const BOTTOM_CLEARANCE = 40;
const RING_PAD = 8;
/** Characters typed per tick, and the tick: about as fast as the voice reads. */
const TYPE_CHARS = 2;
const TYPE_MS = 34;

/** Above every sheet on iOS; in place elsewhere. */
function Above({ children }: { children: ReactNode }) {
  if (Platform.OS !== 'ios') return <>{children}</>;
  return <FullWindowOverlay>{children}</FullWindowOverlay>;
}

/** One value going 0 to 1 and round again for as long as `on` holds. */
function useLoop(on: boolean, duration: number) {
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!on) {
      v.setValue(0);
      return;
    }
    v.setValue(0);
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [on, duration, v]);
  return v;
}

/** Everything but the control dims a little, and a ring pulses on it. */
function Spotlight({ rect, clearTop }: { rect: TourRect; clearTop: number }) {
  const { width, height } = useWindowDimensions();
  const pulse = useLoop(true, 1300);
  const x = rect.x - RING_PAD;
  const y = rect.y - RING_PAD;
  const w = rect.w + 2 * RING_PAD;
  const h = rect.h + 2 * RING_PAD;
  const round = Math.min(w, h) / 2;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {/* Starts under the card, so the card is never dimmed by it. */}
      <View style={[styles.shade, { left: 0, top: clearTop, width, height: Math.max(0, y - clearTop) }]} />
      <View style={[styles.shade, { left: 0, top: y + h, width, height: Math.max(0, height - y - h) }]} />
      <View style={[styles.shade, { left: 0, top: y, width: Math.max(0, x), height: h }]} />
      <View style={[styles.shade, { left: x + w, top: y, width: Math.max(0, width - x - w), height: h }]} />
      <View style={[styles.ring, { left: x, top: y, width: w, height: h, borderRadius: round }]} />
      <Animated.View
        style={[
          styles.ring,
          { left: x, top: y, width: w, height: h, borderRadius: round },
          { opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.5] }) }] },
        ]}
      />
    </View>
  );
}

/** A fingertip drawn crossing the screen right to left, over and over. */
function SwipeHint() {
  const { width, height } = useWindowDimensions();
  const t = useLoop(true, 1700);
  const from = width * 0.74;
  const to = width * 0.26;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Animated.View
        style={[
          styles.trail,
          { top: height * 0.56 - 2, left: to, width: from - to },
          { opacity: t.interpolate({ inputRange: [0, 0.15, 0.8, 1], outputRange: [0, 0.5, 0.5, 0] }) },
        ]}
      />
      <Animated.View
        style={[
          styles.finger,
          { top: height * 0.56 - 22, left: -22 },
          {
            opacity: t.interpolate({ inputRange: [0, 0.12, 0.8, 1], outputRange: [0, 1, 1, 0] }),
            transform: [{ translateX: t.interpolate({ inputRange: [0, 0.12, 0.8, 1], outputRange: [from, from, to, to] }) }],
          },
        ]}
      />
    </View>
  );
}

export function TourOverlay() {
  const { active, index, steps, cleared, next, skip } = useTour();
  const { t, locale } = useLanguage();
  const insets = useSafeAreaInsets();
  // Arriving on a screen is something a step can wait for.
  const pathname = usePathname();
  useEffect(() => {
    if (active) tourSignal(`route:${pathname}`);
  }, [active, pathname, index]);

  const step = active ? steps[index] : undefined;
  const text = step ? t(step.textKey) : '';

  // The line is typed out. A tap on it shows the rest at once.
  const [typed, setTyped] = useState(0);
  useEffect(() => {
    if (!active) return;
    setTyped(0);
    const id = setInterval(() => {
      setTyped((n) => {
        if (n >= text.length) clearInterval(id);
        return Math.min(text.length, n + TYPE_CHARS);
      });
    }, TYPE_MS);
    return () => clearInterval(id);
  }, [active, index, text]);

  // And it is said aloud, unless the person turned the sound off.
  const [sound, setSound] = useState(true);
  const [talking, setTalking] = useState(false);
  useEffect(() => {
    void loadTourSound().then(setSound);
  }, []);
  useEffect(() => {
    if (!active || !sound || !text || !step) {
      hush();
      setTalking(false);
      return;
    }
    say(step.textKey, text, locale, setTalking);
    return () => hush();
  }, [active, index, step, text, sound, locale]);
  // The move was made: the guide stops mid sentence, like a game's does.
  useEffect(() => {
    if (cleared) hush();
  }, [cleared]);

  // The guide's mark breathes while it talks.
  const breath = useLoop(talking, 900);

  // "Done" pops in when a move is made.
  const [pop] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!cleared) {
      pop.setValue(0);
      return;
    }
    Animated.spring(pop, { toValue: 1, friction: 5, tension: 140, useNativeDriver: true }).start();
  }, [cleared, pop]);

  const [cardBottom, setCardBottom] = useState(0);
  const rect = useTourTargetRect(step?.target);
  if (!active || !step) return null;

  const last = index === steps.length - 1;
  const doing = !!step.waitFor;
  const levels = TOUR_LEVELS.length;
  const levelName = TOUR_LEVELS[step.level - 1];
  // The move that was just made closed out its level.
  const levelDone = cleared && steps[index + 1]?.level !== step.level;

  return (
    <Above>
      <View style={StyleSheet.absoluteFill} pointerEvents={doing ? 'box-none' : 'auto'}>
        {/* A step that is read: the app dims and taps go nowhere. A screen the
            guide is showing dims only a little, so it can be seen. Always
            mounted and only switched, and the hints live in one holder that
            is always there too: a view added later was being drawn over the
            card, which dimmed it and swallowed Next (seen 2026-11-18). */}
        <Pressable style={[styles.dim, step.show && styles.dimShow, doing && styles.dimOff]} pointerEvents={doing ? 'none' : 'auto'} accessible={false} still />
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          {doing && !cleared && rect ? <Spotlight rect={rect} clearTop={step.top ? cardBottom : 0} /> : null}
          {doing && !cleared && step.gesture === 'swipe' ? <SwipeHint /> : null}
        </View>

        <View
          onLayout={(e) => setCardBottom(e.nativeEvent.layout.y + e.nativeEvent.layout.height + 6)}
          style={[styles.card, step.top ? { top: insets.top + 54 } : { bottom: insets.bottom + BOTTOM_CLEARANCE }, doing && styles.cardDoing]}
          testID="tour-card">
          <View style={styles.head}>
            <Animated.View style={[styles.glyph, { transform: [{ scale: breath.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.18, 1] }) }] }]}>
              <HeptagonRings size={30} rings={3} variant="outline" activeRing={0} innerFraction={0.4} />
            </Animated.View>
            <View style={styles.headText}>
              <Text style={styles.level}>{t('tour.level').replace('{n}', String(step.level)).replace('{total}', String(levels))}</Text>
              {levelName ? <Text style={styles.levelName}>{t(levelName)}</Text> : null}
            </View>
            <Pressable
              onPress={() => {
                const on = !sound;
                setSound(on);
                void saveTourSound(on);
              }}
              hitSlop={10}
              style={styles.soundBtn}
              accessibilityRole="switch"
              accessibilityState={{ checked: sound }}
              testID="tour-sound">
              <Text style={styles.soundText}>{t(sound ? 'tour.soundOn' : 'tour.soundOff')}</Text>
            </Pressable>
          </View>

          {doing ? <Text style={styles.move}>{t('tour.yourMove')}</Text> : null}

          {/* The whole line is laid out from the start and only its ink
              arrives, so the card is its full height before the first letter. */}
          <Text style={styles.speech} onPress={() => setTyped(text.length)} suppressHighlighting>
            {text.slice(0, typed)}
            <Text style={styles.unsaid}>{text.slice(typed)}</Text>
          </Text>

          <View style={styles.progress}>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${((index + (cleared ? 1 : 0)) / (steps.length - 1)) * 100}%` }]} />
            </View>
            <Text style={styles.count}>{t('tour.count').replace('{n}', String(index + 1)).replace('{total}', String(steps.length))}</Text>
          </View>

          <View style={styles.actions}>
            {!last && (
              <Pressable onPress={skip} hitSlop={8} style={styles.skipBtn} testID="tour-skip">
                <Text style={styles.skipText}>{t('tour.skip')}</Text>
              </Pressable>
            )}
            {doing ? (
              <Pressable onPress={next} hitSlop={8} style={styles.skipBtn} disabled={cleared} testID="tour-skip-step">
                <Text style={styles.skipText}>{t('tour.skipStep')}</Text>
              </Pressable>
            ) : (
              <Pressable onPress={next} hitSlop={8} style={styles.nextBtn} testID="tour-next">
                <Text style={styles.nextText}>{last ? t('tour.finish') : t('tour.next')}</Text>
              </Pressable>
            )}
          </View>

          {cleared ? (
            <View style={styles.doneWrap} pointerEvents="none">
              <Animated.View style={[styles.done, { opacity: pop, transform: [{ scale: pop.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) }] }]}>
                <Text style={styles.doneText}>{levelDone ? `✓ ${t('tour.levelDone').replace('{n}', String(step.level))}` : `✓ ${t('tour.done')}`}</Text>
              </Animated.View>
            </View>
          ) : null}
        </View>
      </View>
    </Above>
  );
}

const styles = StyleSheet.create({
  dim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)' },
  dimShow: { backgroundColor: 'rgba(0,0,0,0.14)' },
  dimOff: { opacity: 0 },
  shade: { position: 'absolute', backgroundColor: 'rgba(0,0,0,0.42)' },
  ring: { position: 'absolute', borderWidth: 3, borderColor: Palette.green },
  trail: { position: 'absolute', height: 4, borderRadius: 2, backgroundColor: Palette.green },
  finger: { position: 'absolute', width: 44, height: 44, borderRadius: 22, backgroundColor: Palette.green, borderWidth: 3, borderColor: '#FFFFFF' },
  card: {
    position: 'absolute',
    left: 14,
    right: 14,
    backgroundColor: Palette.surface1,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: Palette.hairline,
    padding: 16,
    gap: 10,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  cardDoing: { borderColor: Palette.green, borderWidth: 2 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  glyph: { width: 30, height: 30 },
  headText: { flex: 1 },
  level: { fontFamily: Fonts.serifBold, color: Palette.green, fontSize: Type.caption, letterSpacing: 1.6, lineHeight: 15, textTransform: 'uppercase' },
  levelName: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitleSm, lineHeight: 21, marginTop: 2 },
  soundBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: Radius.pill, backgroundColor: Palette.ink08 },
  soundText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  move: { alignSelf: 'flex-start', fontFamily: Fonts.serifBold, color: Palette.onAccent, backgroundColor: Palette.green, fontSize: Type.caption, letterSpacing: 1.4, textTransform: 'uppercase', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 6, overflow: 'hidden' },
  speech: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.cardTitle, lineHeight: 24, minHeight: 72 },
  unsaid: { color: 'transparent' },
  progress: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  track: { flex: 1, height: 6, borderRadius: 3, backgroundColor: Palette.ink15, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 3, backgroundColor: Palette.green },
  count: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 10 },
  skipBtn: { paddingHorizontal: 14, paddingVertical: 9 },
  skipText: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body },
  nextBtn: { backgroundColor: Palette.greenDeep, borderRadius: Radius.pill, paddingHorizontal: 22, paddingVertical: 9 },
  nextText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
  doneWrap: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  done: { backgroundColor: Palette.green, borderRadius: Radius.pill, paddingHorizontal: 26, paddingVertical: 12 },
  doneText: { fontFamily: Fonts.serifBold, color: '#FFFFFF', fontSize: Type.cardTitle },
});
