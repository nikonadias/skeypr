import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { useRouter } from 'expo-router';
import { StyleSheet, Text, View, useColorScheme } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import {
  AddIcon,
  CalendarIcon,
  ConnectIcon,
  EventsIcon,
  HabitsIcon,
  NotesIcon,
  SettingsIcon,
} from '@/components/icons/NavIcons';
import type { TransKey } from '@/lib/translations';
import { heavyFeedback, tapFeedback } from '@/services/haptics';
import { useLayout } from '@/components/useLayout';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Type, faces } from '@/theme/skeypr';

const ACTIVE = Palette.green; // #008000
const INACTIVE = '#787676';

const ICONS: Record<string, (active: boolean) => React.ReactNode> = {
  events: (active) => <EventsIcon color={active ? ACTIVE : INACTIVE} />,
  calendar: (active) => <CalendarIcon color={active ? ACTIVE : INACTIVE} fill />,
  habits: (active) => <HabitsIcon color={active ? ACTIVE : INACTIVE} />,
  notes: (active) => <NotesIcon color={active ? ACTIVE : INACTIVE} />,
  connect: (active) => <ConnectIcon color={active ? ACTIVE : INACTIVE} />,
  settings: (active) => <SettingsIcon color={active ? ACTIVE : INACTIVE} />,
};

const LABELS: Record<string, TransKey> = {
  events: 'tab.upcoming',
  calendar: 'tab.calendar',
  habits: 'tab.habits',
  notes: 'tab.notes',
  connect: 'tab.connect',
  settings: 'tab.settings',
};

/**
 * The bar is two things (Eli, 2026-10-31): the calendar and the Add button.
 * Add is not a route; it opens the sheet straight into listening. Utilities
 * (which now holds Connect and Settings) is the button at the top right of
 * the screen, drawn by the tabs layout.
 */
const ORDER = ['calendar'];
/** With room for two panes (an iPad) call notes get a tab of their own. */
const ORDER_REGULAR = ['calendar', 'notes'];
/** The bar's icons stay a thumb's reach apart on a wide window instead of spreading across it. */
const BAR_MAX_WIDTH = 560;

// SDK 58: the tab bar gets an `emitter` and `navigateToTab(routeKey)` instead of
// a `navigation` object.
export function SkeyprTabBar({ state, emitter, navigateToTab }: BottomTabBarProps) {
  // svg stops need a raw string; the dynamic Palette.bg object drops the fade.
  const bgHex = faces.bg[useColorScheme() === 'light' ? 'light' : 'dark'];
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { t } = useLanguage();
  const { regular, width } = useLayout();
  const order = regular ? ORDER_REGULAR : ORDER;
  const sidePad = regular ? Math.max(24, (width - BAR_MAX_WIDTH) / 2) : 24;

  // Render in the canonical Skeypr order regardless of route declaration order.
  const routes = [...state.routes]
    .filter((r) => order.includes(r.name))
    .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 12), paddingHorizontal: sidePad }]} pointerEvents="box-none">
      {/* transparent -> #000 fade to the top (no hairline border) */}
      <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" pointerEvents="none">
        <Defs>
          <LinearGradient id="navFade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={bgHex} stopOpacity={0} />
            <Stop offset="0.22" stopColor={bgHex} stopOpacity={1} />
            <Stop offset="1" stopColor={bgHex} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#navFade)" />
      </Svg>

      {routes.map((route) => {
        const index = state.routes.findIndex((r) => r.key === route.key);
        const isFocused = state.index === index;
        const onPress = () => {
          const event = emitter.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });
          if (!isFocused && !event.defaultPrevented) {
            tapFeedback();
            navigateToTab(route.key);
          }
        };
        const renderIcon = ICONS[route.name];
        if (!renderIcon) return null;
        return (
          <Pressable key={route.key} onPress={onPress} style={styles.item} hitSlop={8}>
            <View style={styles.iconWrap}>{renderIcon(isFocused)}</View>
            <Text style={[styles.label, { color: isFocused ? ACTIVE : Palette.text }]}>
              {t(LABELS[route.name])}
            </Text>
          </Pressable>
        );
      })}
      {/* Add: one tap and the mic is already listening. */}
      <Pressable
        onPress={() => {
          heavyFeedback();
          router.push({ pathname: '/add', params: { voice: '1' } });
        }}
        style={styles.item}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t('tab.add')}
        testID="tab-add">
        <View style={styles.iconWrap}>
          <AddIcon size={40} color={Palette.text} fill />
        </View>
        <Text style={[styles.label, { color: Palette.text }]}>{t('tab.add')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-evenly',
    height: 85,
    paddingHorizontal: 24,
    paddingTop: 10,
    backgroundColor: 'transparent',
  },
  item: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
  iconWrap: { height: 40, alignItems: 'center', justifyContent: 'center' },
  label: { fontFamily: Fonts.serif, fontSize: Type.caption },
});
