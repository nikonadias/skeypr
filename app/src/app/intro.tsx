import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';

import { IntroVideo } from '@/components/IntroVideo';
import { getOnboardingFlags } from '@/lib/onboardingFlags';
import { Palette } from '@/theme/skeypr';

/**
 * The launch film as a screen of its own — the REPLAY path.
 *
 * A first launch never comes here: index.tsx lays the same film straight over
 * the signup screen so it can dissolve off it (see IntroVideo). This route is
 * for the launches after that, where there is nothing underneath yet and the
 * film has to bring the next screen on itself:
 *
 *  - tour still pending (app killed between signup and the tour) → /tour-start;
 *  - otherwise → '/', which routes on normally (AI-privacy onboarding if it is
 *    pending, otherwise the calendar). The tour never replays.
 *
 * IntroVideo has already faded to nothing by the time onDone fires, so the
 * navigation underneath it is invisible; index carries `animation: 'fade'` so
 * that what it routes to arrives the same way.
 *
 * index.tsx decides whether to send a launch here; see getOnboardingFlags().
 */
export default function IntroScreen() {
  const router = useRouter();

  // IntroVideo persists 'skeypr_intro_seen' and latches the per-launch flag
  // itself, so '/' below cannot bounce straight back here.
  const done = useCallback(() => {
    // getOnboardingFlags never rejects — it reports "done" when it cannot read,
    // which lands us on '/' either way.
    void getOnboardingFlags().then((f) => router.replace(f.tourDone ? '/' : '/tour-start'));
  }, [router]);

  return (
    <View style={styles.root}>
      <IntroVideo onDone={done} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
});
