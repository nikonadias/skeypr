import { useTourTarget } from '@/state/TourContext';
import { Redirect, usePathname, useRouter } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { StyleSheet, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SettingsIcon } from '@/components/icons/NavIcons';
import { tapFeedback } from '@/services/haptics';

import { useLanguage } from '@/state/LanguageContext';
import { useProfile } from '@/state/ProfileContext';
import { Palette } from '@/theme/skeypr';

export default function TabsLayout() {
  const { ready, onboarded } = useProfile();
  const { t } = useLanguage();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // Eli, 2026-11-04: inside Utilities (and Connect, which it opens) the gear has nothing to open; the page's own controls take that corner.
  const pathname = usePathname();
  const tourTarget = useTourTarget('utilities');
  const insideUtilities = pathname.startsWith('/settings') || pathname.startsWith('/connect');

  // NOTE: the model is deliberately NOT prefetched here. A silent ~800 MB
  // background download restarting on every launch is how truncated model
  // files (and native llama.rn crashes) happened; the model now downloads
  // only on demand, with visible progress (debrief / agent-model screens).

  // Bounce back to signup once the local profile is cleared (sign out).
  if (ready && !onboarded) return <Redirect href="/" />;
  return (
    <View style={styles.root}>
      <Tabs
        // Eli, 2026-11-14: no tab bar. The calendar's heptagon menu is the way to
        // every other screen; Utilities stays the button at the top right.
        tabBar={() => null}
        screenOptions={{ headerShown: false }}>
      {/* events stays routable (redirects into the calendar's list mode) but is not in the
          tab bar. Add is not a tab: the week wheel's centre opens it as a sheet (src/app/add.tsx). Habits moved out of
          the tab group to a Settings-launched modal (src/app/habits.tsx). */}
      <Tabs.Screen name="events" options={{ title: t('tab.upcoming') }} />
      <Tabs.Screen name="calendar" options={{ title: t('tab.calendar') }} />
      {/* Call notes: in the bar only when the window has room for two panes (SkeyprTabBar). */}
      <Tabs.Screen name="notes" options={{ title: t('tab.notes') }} />
      {/* Connect and Utilities are not tabs any more: they are sheets on the
          root stack (src/app/connect.tsx, src/app/settings.tsx). */}
      </Tabs>
      {insideUtilities ? null : (
      <Pressable
        onPress={() => {
          tapFeedback();
          router.push('/settings');
        }}
        style={[styles.utilities, { top: insets.top + 6 }]}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={t('util.open')}
        ref={tourTarget.ref}
        onLayout={tourTarget.onLayout}
        testID="utilities-button">
        <SettingsIcon size={26} color={Palette.text} />
      </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  utilities: {
    position: 'absolute',
    right: 14,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Palette.ink08,
  },
});
