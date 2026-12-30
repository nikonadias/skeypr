import { LexendZetta_400Regular, useFonts } from '@expo-google-fonts/lexend-zetta';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, type ReactNode } from 'react';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { AppLockGate, LockScreenLayout } from '@/components/AppLockGate';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ConsentRecheck } from '@/components/ConsentRecheck';
import { TourOverlay } from '@/components/tour/TourOverlay';
import { loadHapticsEnabled, loadHapticWaves, touchFeedback } from '@/services/haptics';
import { clearSavedIntroTrack } from '@/services/introHaptics';
import { applyAppearance, loadAppearance } from '@/lib/appearance';
import { UserTextProvider } from '@/state/UserTextContext';
import { AuthProvider } from '@/state/AuthContext';
import { CalendarProvider } from '@/state/CalendarContext';
import { CallNotesProvider } from '@/state/CallNotesContext';
import { ConnectProvider } from '@/state/ConnectContext';
import { CalendarFeedsProvider } from '@/state/CalendarFeedsContext';
import { DeviceCalendarsProvider } from '@/state/DeviceCalendarsContext';
import { LinkedCalendarsProvider } from '@/state/LinkedCalendarsContext';
import { AppleHealthProvider } from '@/state/AppleHealthContext';
import { GoogleCalendarProvider } from '@/state/GoogleCalendarContext';
import { EntitlementProvider } from '@/state/EntitlementContext';
import { HabitsProvider } from '@/state/HabitsContext';
import { HourNotesProvider } from '@/state/HourNotesContext';
import { LanguageProvider } from '@/state/LanguageContext';
import { LockProvider } from '@/state/LockContext';
import { ContactsShareBridge } from '@/state/ContactsShareBridge';
import { NotesShareBridge } from '@/state/NotesShareBridge';
import { PushRouter } from '@/state/PushRouter';
import { OutreachProvider } from '@/state/OutreachContext';
import { ProfileProvider } from '@/state/ProfileContext';
import { PurchasesProvider } from '@/state/PurchasesContext';
import { RambleProvider } from '@/state/RambleContext';
import { RemindersProvider } from '@/state/RemindersContext';
import { SessionsProvider } from '@/state/SessionsContext';
import { SyncProvider } from '@/state/SyncContext';
import { TextTemplatesProvider } from '@/state/TextTemplatesContext';
import { TourProvider } from '@/state/TourContext';
import { Palette } from '@/theme/skeypr';

SplashScreen.preventAutoHideAsync();

/** Every route carries the lock cover, so a sheet presented while locked arrives covered. */
const lockedScreen = ({ children }: { children: ReactNode }) => <LockScreenLayout>{children}</LockScreenLayout>;

export default function RootLayout() {
  const [loaded] = useFonts({
    LexendZetta_400Regular,
    // Nanum Myeongjo plus the accented Latin letters it never had (docs/fonts.md).
    SkeyprSerif_400Regular: require('../../assets/fonts/SkeyprSerif-400Regular.ttf'),
    SkeyprSerif_700Bold: require('../../assets/fonts/SkeyprSerif-700Bold.ttf'),
  });

  useEffect(() => {
    if (loaded) SplashScreen.hideAsync();
  }, [loaded]);

  // Prime the haptics preference and any saved custom waves once. Gesture
  // handlers read both synchronously, so they have to be in memory before the
  // first swipe rather than awaited there. The third call is a cleanup: it
  // drops a film score left in storage by the on-device editor, which would
  // otherwise keep overriding the one the build ships.
  useEffect(() => {
    void loadHapticsEnabled();
    void loadHapticWaves();
    void clearSavedIntroTrack();
    // The remembered appearance (system, dark, light); the palette is dynamic.
    void loadAppearance().then(applyAppearance);
  }, []);

  if (!loaded) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
    {/* Universal touch feedback. `onStartShouldSetResponderCapture` fires on
        the way DOWN the tree for every touch that begins anywhere inside, and
        returning false declines to become the responder — so this sees every
        press without stealing a single one. It is the only way to guarantee
        coverage: 241 onPress props across 32 files cannot be kept wired by
        hand, and the ones that were missed are what prompted this.

        RNGH gestures (the calendar and week-wheel swipes) run on the native
        side and bypass the JS responder system, so they do not double up —
        they already carry their own, more meaningful feel. */}
    <View
      style={{ flex: 1 }}
      onStartShouldSetResponderCapture={() => {
        touchFeedback();
        return false;
      }}>
    <LanguageProvider>
    {/* Inside the language, so its words can be translated; above everything else. */}
    <ErrorBoundary>
    <LockProvider>
    {/* The account sits beside the local profile, above every store, so sync
        (Stage 8) and the AI policy can read who is signed in. */}
    <AuthProvider>
    <EntitlementProvider>
    {/* StoreKit for the app's lifetime: a purchase from anywhere (the paywall,
        a renewal, Ask to Buy approved later) reaches the relay and the
        entitlement above is re-read. While the relay's EVERYONE_PLUS is on,
        every account is Plus and nothing is gated. */}
    <PurchasesProvider>
    {/* Binds the sync engine to the signed-in account. The stores below
        attach themselves to the engine once hydrated. */}
    <SyncProvider>
    <ProfileProvider>
      <CalendarProvider>
        {/* Feed subscriptions sync into the calendar, so they mount INSIDE
            CalendarProvider — and exactly once, for the same reason Outreach
            does: a second instance would double-import every feed. */}
        <CalendarFeedsProvider>
        {/* The phone's own calendars (EventKit), mirrored for the ones switched on. Once, like the feeds. */}
        <DeviceCalendarsProvider>
        <GoogleCalendarProvider>
        <LinkedCalendarsProvider>
        {/* Apple Health: read live, held in memory, written nowhere. */}
        <AppleHealthProvider>
        <HourNotesProvider>
        {/* Call notes: one document per note, mounted once like every mirrored store. */}
        <CallNotesProvider>
        <HabitsProvider>
        <UserTextProvider>
        <RemindersProvider>
        {/* Connected assistants: shares the next two weeks with the relay and
            carries their suggestions back. Inside Reminders because it reads
            both stores. */}
        <ConnectProvider>
        {/* Outreach + Scripts mirror their WHOLE store to AsyncStorage on every
            write, so they must be mounted exactly ONCE (here) — a second live
            instance's stale mirror would silently erase the other's writes. */}
        <OutreachProvider>
        <ContactsShareBridge />
        <NotesShareBridge />
        <PushRouter />
        <TextTemplatesProvider>
        <SessionsProvider>
        <RambleProvider>
        <TourProvider>
        <StatusBar style="auto" />
        <AppLockGate>
        <ConsentRecheck />
        <Stack
          screenLayout={lockedScreen}
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: Palette.bg },
          }}>
          {/* index is the router hub, and the launch film hands back to it.
              Sliding it in would put a swipe where the film's own dissolve
              just finished, so it fades like the screens either side of it. */}
          <Stack.Screen name="index" options={{ animation: 'fade' }} />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="intro" options={{ animation: 'fade', gestureEnabled: false }} />
          <Stack.Screen name="tour-start" options={{ animation: 'fade' }} />
          <Stack.Screen name="assistant" options={{ presentation: 'modal' }} />
          <Stack.Screen name="vault" options={{ presentation: 'modal' }} />
          <Stack.Screen name="habits" options={{ presentation: 'modal' }} />
          <Stack.Screen name="pro" options={{ presentation: 'modal' }} />
          <Stack.Screen name="quick-record" options={{ presentation: 'modal' }} />
          <Stack.Screen name="lists" options={{ presentation: 'modal' }} />
          <Stack.Screen name="call-notes" options={{ presentation: 'modal' }} />
          <Stack.Screen name="sessions" options={{ presentation: 'modal' }} />
          <Stack.Screen name="onboarding" options={{ presentation: 'modal' }} />
          <Stack.Screen name="import-calendar" options={{ presentation: 'modal' }} />
          <Stack.Screen name="sign-in" options={{ presentation: 'modal' }} />
          {/* Add is a sheet, opened from the bar at the bottom. */}
          <Stack.Screen name="add" options={{ presentation: 'modal' }} />
          <Stack.Screen name="voice" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
          <Stack.Screen name="account" options={{ presentation: 'modal' }} />
          <Stack.Screen name="plus" options={{ presentation: 'modal' }} />
          <Stack.Screen name="approve/[id]" options={{ presentation: 'modal' }} />
          {/* Utilities, each level of Settings under it, and Connect open as sheets
              like everything else, one on top of the other. They were tabs,
              which swap in place with no motion and lose where you came from. */}
          <Stack.Screen name="settings" options={{ presentation: 'modal' }} />
          <Stack.Screen name="connect" options={{ presentation: 'modal' }} />
          <Stack.Screen name="you" options={{ presentation: 'modal' }} />
          <Stack.Screen name="questionnaire" options={{ presentation: 'modal' }} />
          <Stack.Screen name="goals" options={{ presentation: 'modal' }} />
          <Stack.Screen name="time-profile" options={{ presentation: 'modal' }} />
          <Stack.Screen name="type-profile" options={{ presentation: 'modal' }} />
        </Stack>
        {/* Guided-tour NPC dialog — floats above every screen incl. the tab bar. */}
        <TourOverlay />
        </AppLockGate>
        </TourProvider>
        </RambleProvider>
        </SessionsProvider>
        </TextTemplatesProvider>
        </OutreachProvider>
        </ConnectProvider>
        </RemindersProvider>
        </UserTextProvider>
        </HabitsProvider>
        </CallNotesProvider>
        </HourNotesProvider>
        </AppleHealthProvider>
        </LinkedCalendarsProvider>
        </GoogleCalendarProvider>
        </DeviceCalendarsProvider>
        </CalendarFeedsProvider>
      </CalendarProvider>
    </ProfileProvider>
    </SyncProvider>
    </PurchasesProvider>
    </EntitlementProvider>
    </AuthProvider>
    </LockProvider>
    </ErrorBoundary>
    </LanguageProvider>
    </View>
    </GestureHandlerRootView>
  );
}
