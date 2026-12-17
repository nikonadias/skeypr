import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { useLanguage } from '@/state/LanguageContext';
import { formatMemoDuration, voiceMemoExists, voiceMemoUri, type VoiceMemo } from '@/services/voiceMemos';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Playback for the recording behind a journal entry.
 *
 * Three things here are deliberate:
 *
 * 1. THE PLAYER IS LAZY. A journal is a long list; instantiating a native
 *    AudioPlayer per row would allocate one for every entry ever recorded. The
 *    player is created on the first press, and `wantsPlay` starts it once the
 *    file has loaded.
 *
 * 2. PLAYBACK RESETS THE AUDIO SESSION. Recording leaves the session in
 *    `allowsRecording: true` (play-and-record). Playing from there on iOS is
 *    quiet and routes away from the speaker, which reads as a broken player
 *    rather than a session-category problem. Every press sets the mode back to
 *    playback first; the recording paths re-arm it themselves before they record.
 *
 * 3. A MISSING FILE SAYS SO. Audio can be gone — an app reinstall, a memo the
 *    prune reclaimed. The row then states that instead of offering a play button
 *    that silently does nothing, which is the exact dead end the click law bans.
 */

/**
 * Only one memo plays at a time; starting one pauses whatever was running.
 * Ownership is compared by identity so an unmounting row only clears the slot
 * when the slot is actually its own — otherwise closing one entry would silently
 * disarm the pause belonging to the entry still playing.
 */
let activePause: (() => void) | null = null;

export function VoiceNotePlayer({ memo, uri: opened }: { memo: VoiceMemo; /** A file opened from the Vault for this visit. */ uri?: string }) {
  const { t } = useLanguage();
  const uri = opened ?? voiceMemoUri(memo);

  // null = still checking. Rendering "missing" during the check would flash a
  // wrong answer on every mount of a perfectly good recording.
  const [exists, setExists] = useState<boolean | null>(null);
  const [armed, setArmed] = useState(false);
  const [barWidth, setBarWidth] = useState(0);
  const wantsPlay = useRef(false);
  const ownPause = useRef<(() => void) | null>(null);

  const player = useAudioPlayer(armed && uri ? uri : null);
  const status = useAudioPlayerStatus(player);

  useEffect(() => {
    let active = true;
    if (opened) {
      setExists(true);
      return;
    }
    void voiceMemoExists(memo).then((ok) => {
      if (active) setExists(ok);
    });
    return () => {
      active = false;
    };
  }, [memo, opened]);

  const takeOver = useCallback(() => {
    activePause?.();
    const pause = () => player.pause();
    ownPause.current = pause;
    activePause = pause;
  }, [player]);

  useEffect(() => {
    if (!wantsPlay.current || !status.isLoaded) return;
    wantsPlay.current = false;
    takeOver();
    player.play();
  }, [status.isLoaded, player, takeOver]);

  useEffect(
    () => () => {
      if (activePause === ownPause.current) activePause = null;
    },
    [],
  );

  // status.duration is 0 until the file loads; the stored length covers the gap
  // so the row shows "0:07" immediately rather than a placeholder that changes.
  const duration = status.duration > 0 ? status.duration : (memo.ms ?? 0) / 1000;
  const elapsed = armed && status.isLoaded ? status.currentTime : 0;
  const fraction = duration > 0 ? Math.min(1, Math.max(0, elapsed / duration)) : 0;
  const loading = armed && !status.isLoaded;

  const toggle = async () => {
    if (!uri || exists === false) return;
    // Put the session back in playback before anything else — see note 2 above.
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);

    if (!armed) {
      wantsPlay.current = true;
      setArmed(true);
      return;
    }
    if (status.playing) {
      player.pause();
      return;
    }
    // Pressing play on a finished memo replays it rather than doing nothing.
    if (duration > 0 && status.currentTime >= duration - 0.15) await player.seekTo(0);
    takeOver();
    player.play();
  };

  const seek = async (e: GestureResponderEvent) => {
    if (!armed || !status.isLoaded || duration <= 0 || barWidth <= 0) return;
    const ratio = Math.min(1, Math.max(0, e.nativeEvent.locationX / barWidth));
    await player.seekTo(ratio * duration);
  };

  /**
   * VoiceOver cannot drag a 4pt bar, so `adjustable` has to come with real
   * increment/decrement actions — a role that announces itself as adjustable and
   * then does nothing is the same dead end as a play button with no audio.
   */
  const nudge = async (seconds: number) => {
    if (!armed || !status.isLoaded || duration <= 0) return;
    await player.seekTo(Math.min(duration, Math.max(0, status.currentTime + seconds)));
  };

  if (exists === false) {
    return (
      <View style={styles.row}>
        <Text style={styles.missing}>{t('journal.audioMissing')}</Text>
      </View>
    );
  }

  const playing = armed && status.playing;

  return (
    <View style={styles.row}>
      <Pressable
        onPress={toggle}
        hitSlop={8}
        disabled={exists === null}
        accessibilityRole="button"
        accessibilityState={{ busy: loading, disabled: exists === null }}
        accessibilityLabel={playing ? t('journal.pause') : t('journal.play')}
        style={[styles.button, playing && styles.buttonActive]}>
        {loading ? (
          <ActivityIndicator color={Palette.text} size="small" />
        ) : (
          <Text style={styles.glyph}>{playing ? '❚❚' : '▶'}</Text>
        )}
      </Pressable>

      <Pressable
        style={styles.track}
        onPress={seek}
        onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}
        accessibilityRole="adjustable"
        accessibilityLabel={t('journal.scrub')}
        accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => {
          void nudge(e.nativeEvent.actionName === 'increment' ? 5 : -5);
        }}>
        <View style={[styles.fill, { width: `${fraction * 100}%` }]} />
      </Pressable>

      <Text style={styles.time}>
        {formatMemoDuration(playing || elapsed > 0 ? elapsed * 1000 : duration * 1000)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 },
  button: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Palette.greenDeep,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonActive: { backgroundColor: Palette.green },
  glyph: { color: Palette.text, fontSize: 12, lineHeight: 16 },
  track: {
    flex: 1,
    height: 4,
    borderRadius: Radius.card,
    backgroundColor: Palette.ink25,
    overflow: 'hidden',
    // The bar is 4pt tall but the touch target must not be; padding would change
    // the visual height, so the tappable area is grown with hitSlop instead.
  },
  fill: { height: '100%', backgroundColor: Palette.green },
  time: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.caption,
    minWidth: 34,
    textAlign: 'right',
  },
  missing: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, fontStyle: 'italic' },
});
