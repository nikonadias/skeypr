import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';

import { useTour } from '@/state/TourContext';
import { Palette } from '@/theme/skeypr';

/**
 * Hand-off route between the intro video and the guided tour.
 *
 * Exists so /intro (and index.tsx, when a launch was killed mid-onboarding)
 * has a single place to land that (1) replaces itself with the calendar tab
 * and (2) starts the TourContext walkthrough, whose overlay lives above the
 * Stack in _layout.tsx. Renders a plain black frame for the one paint it is
 * on screen.
 */
export default function TourStart() {
  const router = useRouter();
  const { start } = useTour();
  const launched = useRef(false);

  useEffect(() => {
    if (launched.current) return;
    launched.current = true;
    // Replace FIRST so this route never sits under the tabs in history;
    // start() then re-navigates to /calendar, a no-op since we are there.
    router.replace('/calendar');
    start();
  }, [router, start]);

  return <View style={styles.root} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
});
