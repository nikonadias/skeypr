import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { Screen, ScreenTitle } from '@/components/Screen';
import { selectionFeedback } from '@/services/haptics';
import { AgentMessagesView } from '@/screens/AgentMessagesView';
import { CalendarFeedsPanel } from '@/screens/CalendarFeedsPanel';
import { ConnectView } from '@/screens/ConnectView';
import { useLanguage } from '@/state/LanguageContext';
import { AI_ALLOWED } from '@/lib/region';
import { featureOn } from '@/lib/releaseChannel';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';
import { useRouter } from 'expo-router';

export type ConnectTab = 'assistants' | 'messages' | 'calendars';

const TAB_LABEL: Record<ConnectTab, 'connect.hub.assistants' | 'connect.hub.messages' | 'connect.hub.calendars'> = {
  assistants: 'connect.hub.assistants',
  messages: 'connect.hub.messages',
  calendars: 'connect.hub.calendars',
};

/**
 * Connect: everything that plugs into Skeypr from outside, in two segments.
 * Assistants is the AI side (Claude, Grok through the connector);
 * Calendars is the feeds side (Canvas, Google, the ready made holiday and
 * faith calendars). Eli, 2026-10-31: "in the connect tab lets combine those
 * two together and lets have the ai and then also calendars."
 */
export function ConnectHub({ initial = 'assistants' }: { initial?: ConnectTab }) {
  const { t } = useLanguage();
  const router = useRouter();
  // The China build (docs/CHINA-VARIANT.md) has no assistants: the hub is the
  // calendars panel alone, and the segment control is not drawn.
  // Messages (Eli, 2026-11-05): the chat with the agents, until it lives in the calendar.
  const tabs: readonly ConnectTab[] = AI_ALLOWED ? (featureOn('messages') ? ['assistants', 'messages', 'calendars'] : ['assistants', 'calendars']) : ['calendars'];
  const [tab, setTab] = useState<ConnectTab>(AI_ALLOWED ? initial : 'calendars');
  // Connect is a card inside Utilities, so its back goes there when there is no history.
  return (
    <Screen onBack={() => (router.canGoBack() ? router.back() : router.navigate('/calendar'))}>
      <ScreenTitle>{t('connect.hubTitle')}</ScreenTitle>
      {tabs.length > 1 && (
      <View style={styles.segment}>
        {tabs.map((k) => {
          const on = tab === k;
          return (
            <Pressable
              key={k}
              onPress={() => {
                selectionFeedback();
                setTab(k);
              }}
              style={[styles.segmentItem, on && styles.segmentItemOn]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              testID={`connect-tab-${k}`}>
              <Text style={[styles.segmentText, on && styles.segmentTextOn]}>{t(TAB_LABEL[k])}</Text>
            </Pressable>
          );
        })}
      </View>
      )}
      {tab === 'assistants' && AI_ALLOWED ? <ConnectView embedded /> : tab === 'messages' && AI_ALLOWED && featureOn('messages') ? <AgentMessagesView /> : <CalendarFeedsPanel embedded />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  segment: {
    flexDirection: 'row',
    gap: 6,
    marginHorizontal: 18,
    marginBottom: 6,
    padding: 3,
    backgroundColor: Palette.surface1,
    borderRadius: Radius.pill,
  },
  segmentItem: { flex: 1, paddingVertical: 7, borderRadius: Radius.pill, alignItems: 'center' },
  segmentItemOn: { backgroundColor: Palette.greenDeep },
  segmentText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  segmentTextOn: { color: Palette.onAccent, fontFamily: Fonts.serifBold },
});
