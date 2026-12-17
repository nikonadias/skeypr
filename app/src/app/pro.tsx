import Constants from 'expo-constants';
import { router } from 'expo-router';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { Screen, ScreenTitle } from '@/components/Screen';
import { BackLink } from '@/components/ui/BackLink';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * About Skeypr (route `/pro`, linked from Settings → About): the tagline, the
 * mission, the version. The route name is historical — it was the three-tier
 * plans screen once. Everything is free for now, so there is no Plus screen.
 */
export default function AboutScreen() {
  const { t } = useLanguage();
  const version = Constants.expoConfig?.version ?? '1.1.0';
  return (
    <Screen>
      <ScreenTitle>{t('util.aboutTitle')}</ScreenTitle>
      <ScrollView contentContainerStyle={styles.list}>
        <Text style={styles.tagline}>{t('brand.tagline')}</Text>
        <Text style={styles.missionLead}>{t('pro.mission')}</Text>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('util.aboutBody')}</Text>
          <Text style={styles.body}>
            {t('settings.mission')} {t('settings.missionBody')}
          </Text>
        </View>

        {/* The FleetMind funnel (Eli, 2026-11-04): people who love the app and want custom AI for a business. */}
        <Pressable style={styles.card} onPress={() => void Linking.openURL('https://fleetmind.pro')} accessibilityRole="link" testID="about-fleetmind">
          <Text style={styles.cardTitle}>{t('pro.fleetmind')}</Text>
          <Text style={styles.body}>{t('pro.fleetmindSub')} fleetmind.pro</Text>
        </Pressable>

        <Text style={styles.note}>v{version}, FY Tempo 2026</Text>
      </ScrollView>

      <BackLink float onPress={() => router.back()} label={t('common.done')} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: { paddingTop: 8, paddingHorizontal: 18, gap: 14, paddingBottom: 60 },
  tagline: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle, textAlign: 'center' },
  missionLead: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, textAlign: 'center', marginBottom: 4, lineHeight: 20 },
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 16, gap: 8 },
  cardTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 18 },
  body: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, opacity: 0.92, lineHeight: 20 },
  note: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, textAlign: 'center' },
  close: { position: 'absolute', top: 14, right: 20 },
});
