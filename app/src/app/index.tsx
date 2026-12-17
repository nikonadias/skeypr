import { Redirect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { hasCompletedAiOnboarding } from '@/ai/privacy';
import { IntroVideo } from '@/components/IntroVideo';
import { Screen } from '@/components/Screen';
import {
  getOnboardingFlags,
  hasIntroPlayedThisLaunch,
  markIntroSeen,
  markTourDone,
  type OnboardingFlags,
} from '@/lib/onboardingFlags';
import { SignupUsername } from '@/screens/SignupUsername';
import { useProfile } from '@/state/ProfileContext';

export default function Index() {
  const { ready, onboarded } = useProfile();
  // AI privacy onboarding (ARCHITECTURE.md §2.4): shown once, after signup.
  // null = still hydrating from storage.
  const [aiOnboarded, setAiOnboarded] = useState<boolean | null>(null);
  // Intro video + guided tour flags (first-launch flow). null = hydrating.
  const [flags, setFlags] = useState<OnboardingFlags | null>(null);
  // Whether this launch still owes the film. Held as state rather than derived
  // at render: once it is playing, only finishing it may take it down.
  const [playIntro, setPlayIntro] = useState(false);
  // Users who already had a username before the intro/tour feature shipped
  // arrive with BOTH flags absent: grandfather them (set the flags silently,
  // no auto-onboarding). The tour stays reachable via useTour().start().
  const grandfathered = useRef(false);

  useEffect(() => {
    let active = true;
    hasCompletedAiOnboarding().then((done) => {
      if (active) setAiOnboarded(done);
    });
    getOnboardingFlags().then((f) => {
      if (!active) return;
      let effective = f;
      if (onboarded && !f.introSeen && !f.tourDone) {
        grandfathered.current = true;
        // Fire-and-forget: never onboard an existing user again. (The launch
        // video still plays below if replay is on — that is the intro, not
        // onboarding, and it has a Skip.)
        markIntroSeen();
        markTourDone();
        effective = { introSeen: true, tourDone: true, introReplay: f.introReplay };
      }
      setFlags(effective);
      // Leading `!hasIntroPlayedThisLaunch()` rather than a term inside the
      // parentheses: once the film has run this launch it is finished with,
      // even if the 'seen' write has not landed in storage yet. This effect
      // re-runs the moment signup flips `onboarded`, which is exactly when
      // that write is still in flight.
      setPlayIntro(
        !hasIntroPlayedThisLaunch() && (!effective.introSeen || effective.introReplay),
      );
    });
    return () => {
      active = false;
    };
  }, [onboarded]);

  const introFinished = useCallback(() => setPlayIntro(false), []);

  // Wait for storage hydration so we don't flash signup for returning users.
  if (!ready || aiOnboarded === null || flags === null) return <Screen>{null}</Screen>;
  // FIRST LAUNCH: the film plays first, laid over the signup screen, and
  // dissolves off it — so "choose your username" is revealed underneath rather
  // than slid in from the side. Signup is mounted and hydrated the whole time,
  // which also means the fade cannot uncover a half-built screen.
  if (!onboarded) {
    return (
      <>
        <SignupUsername />
        {playIntro ? <IntroVideo onDone={introFinished} /> : null}
      </>
    );
  }
  // Every later cold launch (replay on, nothing to dissolve off yet) gets the
  // film as its own screen. Guarded by the module flag IntroVideo sets before
  // it fades, so /intro → '/' cannot bounce back here.
  if (playIntro) return <Redirect href="/intro" />;
  if (!flags.tourDone) return <Redirect href="/tour-start" />;
  if (!aiOnboarded) return <Redirect href="/onboarding" />;
  return <Redirect href="/calendar" />;
}
