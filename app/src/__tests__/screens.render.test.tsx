/**
 * Screen render smoke tests — every screen mounted inside the REAL provider
 * tree from src/app/_layout.tsx.
 *
 * These exist because deleting features breaks screens silently: a stale import,
 * a context field that no longer exists, a route that was removed. `tsc` catches
 * some of it, but not a component that throws on mount from a hook reading a
 * field that is now undefined. This mounts each screen for real and fails if it
 * throws — which is the exact failure a reviewer would see as a blank screen.
 *
 * Native modules are mocked at the boundary only. Everything above them — the
 * contexts, the geometry, the layout — is the real code.
 */
import renderer, { act } from 'react-test-renderer';
import type { ReactNode } from 'react';

// ── Native module boundary ──────────────────────────────────────────────────
jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: jest.fn(async () => ({ granted: false })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ granted: false })),
  getLastKnownPositionAsync: jest.fn(async () => null),
  getCurrentPositionAsync: jest.fn(async () => null),
  Accuracy: { Balanced: 3 },
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => false),
  isEnrolledAsync: jest.fn(async () => false),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  supportedAuthenticationTypesAsync: jest.fn(async () => []),
}));
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(async () => ({ status: 'undetermined' })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'denied' })),
  scheduleNotificationAsync: jest.fn(async () => 'nid'),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  setNotificationHandler: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  AndroidImportance: { MAX: 5 },
  SchedulableTriggerInputTypes: { DATE: 'date', DAILY: 'daily' },
}));
jest.mock('expo-audio', () => ({
  useAudioRecorder: () => ({
    record: jest.fn(),
    stop: jest.fn(),
    prepareToRecordAsync: jest.fn(),
    uri: null,
    // Read before stop() to date a voice memo — 0 here, never undefined.
    currentTime: 0,
  }),
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: false })),
  setAudioModeAsync: jest.fn(async () => undefined),
  // Playback half — VoiceNotePlayer mounts under any journal entry with audio.
  useAudioPlayer: () => ({ play: jest.fn(), pause: jest.fn(), seekTo: jest.fn(async () => undefined) }),
  useAudioPlayerStatus: () => ({ isLoaded: false, playing: false, currentTime: 0, duration: 0 }),
  // src/ai/recording.ts spreads these at import time, so the shapes matter.
  RecordingPresets: { HIGH_QUALITY: { ios: {}, android: {} } },
  IOSOutputFormat: { LINEARPCM: 'lpcm' },
  AudioQuality: { HIGH: 96, MAX: 127 },
}));
// Skeypr Voice's microphone and speaker are native; the screen is what is under test.
jest.mock('@/ai/liveAudio', () => ({
  LiveAudio: class {
    static permitted: () => Promise<boolean> = async () => false;
    start = jest.fn(async () => undefined);
    play = jest.fn(async () => undefined);
    flush = jest.fn();
    stop = jest.fn(async () => undefined);
    speakingLevel = 0;
  },
}));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn(async () => ({ canceled: true })) }));
jest.mock('expo-contacts', () => ({
  requestPermissionsAsync: jest.fn(async () => ({ status: 'denied' })),
  addContactAsync: jest.fn(async () => 'cid'),
}));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(), selectionAsync: jest.fn(), notificationAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success' },
}));
// expo-video reaches for native classes at import time, so the film screens
// need a stand-in exactly like the other native modules above.
jest.mock('expo-video', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    useVideoPlayer: () => ({
      currentTime: 0,
      playing: false,
      loop: false,
      play: jest.fn(),
      pause: jest.fn(),
      addListener: jest.fn(() => ({ remove: jest.fn() })),
      removeListener: jest.fn(),
    }),
    VideoView: View,
  };
});

jest.mock('expo-symbols', () => {
  const { View } = require('react-native'); // eslint-disable-line @typescript-eslint/no-require-imports
  return { SymbolView: View };
});
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///doc/', deleteAsync: jest.fn(async () => undefined),
  getInfoAsync: jest.fn(async () => ({ exists: false })), readAsStringAsync: jest.fn(async () => ''),
  makeDirectoryAsync: jest.fn(async () => undefined),
  // Voice memos: copied on save, listed on prune.
  copyAsync: jest.fn(async () => undefined),
  readDirectoryAsync: jest.fn(async () => []),
}));
// Reanimated 4 routes through react-native-worklets, which throws on import
// without its native half — and the shipped mock re-enters the same path. A
// hand-written stub keeps the animation layer inert without touching native.
jest.mock('react-native-reanimated', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  const { View } = require('react-native');
  const passthrough = (v: unknown) => v;
  const entering = { duration: () => entering, delay: () => entering, springify: () => entering };
  return {
    __esModule: true,
    // Some libraries reach for these on the DEFAULT export, others on the module.
    default: {
      View,
      Text: View,
      ScrollView: View,
      createAnimatedComponent: () => View,
      addWhitelistedNativeProps: () => undefined,
      addWhitelistedUIProps: () => undefined,
    },
    useSharedValue: (init: unknown) => ({ value: init }),
    useAnimatedStyle: () => ({}),
    useDerivedValue: (fn: () => unknown) => ({ value: fn() }),
    withTiming: passthrough,
    withSpring: passthrough,
    withDelay: (_d: number, v: unknown) => v,
    interpolate: () => 0,
    runOnJS: (fn: (...a: unknown[]) => unknown) => fn,
    runOnUI: (fn: (...a: unknown[]) => unknown) => fn,
    Easing: { linear: passthrough, inOut: passthrough, ease: passthrough },
    FadeIn: entering,
    FadeOut: entering,
    // reanimated-color-picker calls this at import time.
    addWhitelistedNativeProps: () => undefined,
    addWhitelistedUIProps: () => undefined,
    createAnimatedPropAdapter: () => undefined,
    useAnimatedProps: () => ({}),
    useAnimatedReaction: () => undefined,
    useAnimatedRef: () => ({ current: null }),
    measure: () => null,
  };
});

// Gesture handler ships a jest setup that stubs its native module.
jest.mock('react-native-gesture-handler', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  const { View } = require('react-native');
  const chain: Record<string, unknown> = {};
  const g = () => new Proxy(chain, { get: () => () => g() });
  return {
    GestureHandlerRootView: View,
    GestureDetector: ({ children }: { children: unknown }) => children,
    Gesture: new Proxy({}, { get: () => () => g() }),
    Directions: { LEFT: 1, RIGHT: 2, UP: 4, DOWN: 8 },
    ScrollView: View,
    State: {},
  };
});

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => false) },
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Redirect: () => null,
  Stack: Object.assign(() => null, { Screen: () => null }),
  Link: () => null,
}));
// The add-event sheet's native date/time picker has no jest half; a View keeps
// the sheet mountable so its chrome (the close control) can be asserted.
jest.mock('@react-native-community/datetimepicker', () => {
  const { View } = require('react-native'); // eslint-disable-line @typescript-eslint/no-require-imports
  return { __esModule: true, default: View };
});
// Accounts. No EXPO_PUBLIC_FIREBASE_* config is set under jest, so the auth
// layer reports `unavailable` and never touches these; they still have to
// import cleanly, and the Apple button is native.
jest.mock('firebase/app', () => ({ getApps: () => [], initializeApp: jest.fn(() => ({})) }));
jest.mock('@firebase/auth', () => ({
  getAuth: jest.fn(() => ({ currentUser: null })),
  initializeAuth: jest.fn(() => ({ currentUser: null })),
  getReactNativePersistence: jest.fn(() => ({})),
  onAuthStateChanged: jest.fn(() => () => undefined),
  OAuthProvider: class {
    credential() {
      return {};
    }
  },
  EmailAuthProvider: { credential: jest.fn() },
  signInWithCredential: jest.fn(),
  signInWithEmailAndPassword: jest.fn(),
  createUserWithEmailAndPassword: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
  signOut: jest.fn(),
  deleteUser: jest.fn(),
  reauthenticateWithCredential: jest.fn(),
  revokeAccessToken: jest.fn(),
}));
jest.mock('expo-apple-authentication', () => {
  const { View } = require('react-native'); // eslint-disable-line @typescript-eslint/no-require-imports
  return {
    isAvailableAsync: jest.fn(async () => true),
    signInAsync: jest.fn(),
    AppleAuthenticationButton: View,
    AppleAuthenticationButtonType: { SIGN_IN: 0 },
    AppleAuthenticationButtonStyle: { WHITE: 0 },
    AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
  };
});
jest.mock('expo-crypto', () => ({
  randomUUID: () => '00000000-0000-4000-8000-000000000000',
  digestStringAsync: jest.fn(async () => 'hash'),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
}));
// StoreKit is native; here the store connects, holds no products, and never
// delivers a purchase — the paywall must render its "store unreachable" state.
jest.mock('expo-iap', () => ({
  initConnection: jest.fn(async () => true),
  endConnection: jest.fn(async () => true),
  fetchProducts: jest.fn(async () => []),
  getAvailablePurchases: jest.fn(async () => []),
  requestPurchase: jest.fn(async () => null),
  finishTransaction: jest.fn(async () => undefined),
  restorePurchases: jest.fn(async () => undefined),
  purchaseUpdatedListener: jest.fn(() => ({ remove: jest.fn() })),
  purchaseErrorListener: jest.fn(() => ({ remove: jest.fn() })),
  isUserCancelledError: jest.fn(() => false),
}));
// Firestore is only reached with a signed-in account and a Firebase config;
// neither exists here, but the module must import cleanly.
jest.mock('@firebase/firestore', () => ({
  initializeFirestore: jest.fn(() => ({})),
  collection: jest.fn(),
  doc: jest.fn(),
  onSnapshot: jest.fn(() => () => undefined),
  writeBatch: jest.fn(),
  getDocs: jest.fn(),
  deleteDoc: jest.fn(),
  setDoc: jest.fn(),
  serverTimestamp: jest.fn(),
}));

/* eslint-disable import/first -- the mocks above read as the setup they are;
   babel-plugin-jest-hoist lifts jest.mock() above these imports at runtime. */

// ── The real provider tree, in the order _layout.tsx nests them ─────────────
import { AuthProvider } from '@/state/AuthContext';
import { CalendarProvider } from '@/state/CalendarContext';
import { CalendarFeedsProvider } from '@/state/CalendarFeedsContext';
import { DeviceCalendarsProvider } from '@/state/DeviceCalendarsContext';
import { LinkedCalendarsProvider } from '@/state/LinkedCalendarsContext';
import { GoogleCalendarProvider } from '@/state/GoogleCalendarContext';
import { ConnectProvider } from '@/state/ConnectContext';
import { EntitlementProvider } from '@/state/EntitlementContext';
import { HabitsProvider } from '@/state/HabitsContext';
import { HourNotesProvider } from '@/state/HourNotesContext';
import { LanguageProvider } from '@/state/LanguageContext';
import { LockProvider } from '@/state/LockContext';
import { OutreachProvider } from '@/state/OutreachContext';
import { ProfileProvider } from '@/state/ProfileContext';
import { PurchasesProvider } from '@/state/PurchasesContext';
import { CallNotesProvider } from '@/state/CallNotesContext';
import { RambleProvider } from '@/state/RambleContext';
import { RemindersProvider } from '@/state/RemindersContext';
import { SessionsProvider } from '@/state/SessionsContext';
import { SyncProvider } from '@/state/SyncContext';
import { TextTemplatesProvider } from '@/state/TextTemplatesContext';
import { TourProvider } from '@/state/TourContext';
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context';

function Providers({ children }: { children: ReactNode }) {
  return (
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width: 402, height: 874 }}>
    <SafeAreaInsetsContext.Provider value={{ top: 62, left: 0, right: 0, bottom: 34 }}>
    <LanguageProvider>
      <LockProvider>
        <AuthProvider>
        <EntitlementProvider>
        <PurchasesProvider>
        <SyncProvider>
        <ProfileProvider>
          <CalendarProvider>
            <CalendarFeedsProvider>
<DeviceCalendarsProvider>
<GoogleCalendarProvider>
<LinkedCalendarsProvider>
            <HourNotesProvider>
            <CallNotesProvider>
              <HabitsProvider>
                <RemindersProvider>
                  <ConnectProvider>
                  <OutreachProvider>
                    <TextTemplatesProvider>
                      <SessionsProvider>
                        <RambleProvider>
                          <TourProvider>{children}</TourProvider>
                        </RambleProvider>
                      </SessionsProvider>
                    </TextTemplatesProvider>
                  </OutreachProvider>
                  </ConnectProvider>
                </RemindersProvider>
              </HabitsProvider>
            </CallNotesProvider>
            </HourNotesProvider>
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
    </LanguageProvider>
    </SafeAreaInsetsContext.Provider>
    </SafeAreaFrameContext.Provider>
  );
}

async function mount(Screen: React.ComponentType) {
  let tree: renderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = renderer.create(
      <Providers>
        <Screen />
      </Providers>,
    );
  });
  // Let context hydration effects settle; a screen that throws during them is
  // just as broken as one that throws on first render.
  await act(async () => {
    await Promise.resolve();
  });
  return tree!;
}

// ── The screens ─────────────────────────────────────────────────────────────
import AsyncStorage from '@react-native-async-storage/async-storage';

import { envelope } from '@/services/persistentStore';
import { HabitsView } from '@/screens/HabitsView';
import CalendarRoute from '@/app/(tabs)/calendar';
import { DayView } from '@/screens/DayView';
import { AddEventSheet } from '@/components/AddEventSheet';
import { HourNoteSheet } from '@/components/day/HourNoteSheet';
import { PyramidTimeline } from '@/components/geometry/PyramidTimeline';
import SettingsRoute from '@/app/settings';
import ConnectRoute from '@/app/connect';
import AddRoute from '@/app/add';
import EventsRoute from '@/app/(tabs)/events';
import AssistantRoute from '@/app/assistant';
import HabitsRoute from '@/app/habits';
import ListsRoute from '@/app/lists';
import SessionsRoute, { SessionsPanel } from '@/app/sessions';
import YouRoute from '@/app/you';
import OnboardingRoute from '@/app/onboarding';
import ProRoute from '@/app/pro';
import QuestionnaireRoute from '@/app/questionnaire';
import GoalsRoute from '@/app/goals';
import ImportCalendarRoute from '@/app/import-calendar';
import SignInRoute from '@/app/sign-in';
import AccountRoute from '@/app/account';
import ApproveRoute from '@/app/approve/[id]';
import CallNotesRoute from '@/app/call-notes';
import VoiceRoute from '@/app/voice';
import NotesTabRoute from '@/app/(tabs)/notes';

/** Screens that draw something. A null render here means a blank screen. */
const SCREENS: [string, React.ComponentType][] = [
  ['calendar', CalendarRoute],
  ['settings', SettingsRoute],
  ['connect', ConnectRoute],
  ['add', AddRoute],
  ['assistant (Ramble)', AssistantRoute],
  ['lists (contacts)', ListsRoute],
  ['you', YouRoute],
  ['onboarding', OnboardingRoute],
  ['pro (about)', ProRoute],
  ['questionnaire', QuestionnaireRoute],
  ['goals', GoalsRoute],
  ['import-calendar', ImportCalendarRoute],
  ['sign-in', SignInRoute],
  ['account', AccountRoute],
  ['approve (deep link)', ApproveRoute],
  ['call-notes (modal)', CallNotesRoute],
  ['voice (Skeypr Voice)', VoiceRoute],
  ['notes (tab)', NotesTabRoute],
  // The panels behind the redirect routes below — this is where their UI lives.
  ['sessions panel', SessionsPanel],
  ['sessions (route)', SessionsRoute],
  ['habits view', HabitsView],
];

/**
 * Routes kept alive only to redirect. They legitimately render nothing, so the
 * assertion is that they mount and resolve — not that they draw.
 */
const REDIRECTS: [string, React.ComponentType][] = [
  ['events → calendar', EventsRoute],
  ['habits → you?tab=habits', HabitsRoute],
];

/**
 * The player only appears under a journal entry that has audio, and the stores
 * start empty — so without seeding one, every case above would pass while
 * VoiceNotePlayer was never mounted at all. That is the exact silent hole this
 * suite exists to close.
 */
describe('the journal with a voice memo in it', () => {
  it('mounts the player for an entry that has audio', async () => {
    await AsyncStorage.setItem(
      'skeypr_journal',
      envelope(2, [
        {
          id: 'j1',
          at: new Date().toISOString(),
          kind: 'voice',
          content: 'the entry that used to have nowhere to play from',
          audio: { file: 'memo.wav', ms: 7000, bytes: 224_044 },
        },
      ]),
    );

    const tree = await mount(AssistantRoute);
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain('the entry that used to have nowhere to play from');
    // The file-system mock reports no file on disk, so the player must render
    // its missing state — which is the assertion worth having: the entry says
    // where the audio went instead of showing a button that cannot work.
    expect(text).toContain('Recording is no longer on this device');

    await act(async () => tree.unmount());
    await AsyncStorage.removeItem('skeypr_journal');
  });
});

/**
 * Every control in the hour-note sheet must be its own accessibility element.
 *
 * Without accessible={false} on the two container Pressables, iOS merges the
 * whole sheet into ONE element spanning the screen: VoiceOver reads it as a
 * single blob with no reachable buttons, and a tap aimed at "Add an event on
 * this hour" lands on the backdrop and silently closes the sheet instead. The
 * button was dead. AddEventSheet was fixed for exactly this; HourNoteSheet was
 * missed, and 693 passing tests said nothing — Maestro found it on 2026-08-31
 * by matching an element with bounds [0,0][440,956].
 *
 * The rule pinned here is the general one, so the next sheet cannot repeat it:
 * a Pressable that CONTAINS other Pressables is a container, and a container
 * must not present itself as one accessibility element.
 */
describe('the hour note sheet is reachable control by control', () => {
  it('never merges its controls into a single accessibility element', async () => {
    const tree = await mount(() => <DayView onAddEvent={jest.fn()} />);
    await act(async () => {
      tree.root.findByType(PyramidTimeline).props.onHourLongPress(21);
    });

    // Matched by name, not by identity: RN's Pressable is a memo/forwardRef pair
    // and the reference this file imports is not the one the tree renders.
    const isPressable = (node: { type: unknown }) => {
      const t = node.type as string | { displayName?: string; name?: string };
      const name = typeof t === 'string' ? t : (t?.displayName ?? t?.name);
      return name === 'Pressable';
    };
    const sheet = tree.root.findByType(HourNoteSheet);
    const pressables = sheet.findAll(isPressable);
    expect(pressables.length).toBeGreaterThan(2);

    const merged = pressables.filter(
      (node) => node.findAll(isPressable).length > 1 && node.props.accessible !== false,
    );
    expect(merged).toHaveLength(0);

    await act(async () => tree.unmount());
  });
});

/**
 * Tapping an hour on the day pyramid opens the add-event sheet. It shipped with
 * no close control: an 88%-tall panel, the keyboard up, and a sliver of backdrop
 * as the only way out. Every sheet must carry a labelled Close that dismisses
 * it, and this pins the one the bug report was about.
 */
describe('the add-event sheet can always be left', () => {
  it('renders a Close control that dismisses the sheet', async () => {
    const onClose = jest.fn();
    const tree = await mount(() => (
      <AddEventSheet visible onClose={onClose} initialDate={new Date(2026, 8, 21)} initialHour={21} />
    ));
    // Composite nodes only: the host View underneath repeats the same props.
    const closes = tree.root.findAll(
      (node) => typeof node.type !== 'string' && node.props.accessibilityLabel === 'Close' && !!node.props.onPress,
    );
    expect(closes.length).toBeGreaterThan(0);
    await act(async () => {
      closes[0].props.onPress();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });
});

describe('every screen mounts inside the real provider tree', () => {
  it.each(SCREENS)('%s renders content without throwing', async (_name, Screen) => {
    const tree = await mount(Screen);
    expect(tree.toJSON()).toBeTruthy();
    await act(async () => tree.unmount());
  });

  it.each(REDIRECTS)('%s mounts', async (_name, Screen) => {
    const tree = await mount(Screen);
    expect(tree.toJSON()).toBeNull();
    await act(async () => tree.unmount());
  });
});
