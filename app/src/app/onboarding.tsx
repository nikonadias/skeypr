import { Stack, useRouter } from 'expo-router';
import { MoreInfo } from '@/components/ui/MoreInfo';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getConsent, setAiOnboardingComplete, setConsent } from '@/ai/privacy';
import { PrimaryButton } from '@/components/ui/Buttons';
import { SheetHeader } from '@/components/ui/SheetHeader';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Privacy & AI — what stays on the phone, what an account syncs, what Skeypr AI
 * sees, and the one switch that governs the last of those (App Store
 * 5.1.2(i): consent before user content leaves the device).
 *
 * Shown once after the guided tour and re-openable from Settings › Privacy &
 * AI. The switch records consent and nothing more: a phrase leaves the phone
 * only when consent is on AND the user is signed in (there is no token
 * otherwise) AND the capture policy in src/ai decides the cloud is worth
 * asking. Off is always honoured — the check sits at the send.
 *
 * This replaced the "Your data, your call" screen of 1.0, whose whole point
 * was that nothing ever left the phone. That is no longer the product, so
 * the screen says what does leave, when, and how to stop it.
 */
export default function PrivacyScreen() {
  const router = useRouter();
  const { t } = useLanguage();

  const [loaded, setLoaded] = useState(false);
  const [aiOn, setAiOn] = useState(false);

  useEffect(() => {
    let active = true;
    getConsent().then((c) => {
      if (!active) return;
      setAiOn(c.skeyprCloud);
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const toggle = async (value: boolean) => {
    setAiOn(value);
    // One switch, both promises: the same words name the providers.
    await setConsent({ skeyprCloud: value, thirdPartyModels: value });
  };

  const close = async () => {
    await setAiOnboardingComplete();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  if (!loaded) return <View style={styles.root} />;

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView contentContainerStyle={styles.body}>
        <SheetHeader title={t('onboarding.title')} titleStyle={styles.title} onClose={close} />
        <Text style={styles.intro}>{t('privacy.intro')}</Text>

        <View style={styles.card}>
          <Text style={styles.cardHeader}>{t('privacy.onDeviceHeader')}</Text>
          <MoreInfo text={t('privacy.onDeviceBody')} />
        </View>

        <View style={styles.card}>
          <Text style={styles.cardHeader}>{t('privacy.accountHeader')}</Text>
          <MoreInfo text={t('privacy.accountBody')} />
        </View>

        <View style={styles.card}>
          <Text style={styles.cardHeader}>{t('privacy.aiHeader')}</Text>
          <MoreInfo text={t('privacy.aiBody')} />
          <View style={styles.row}>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>{t('privacy.aiToggle')}</Text>
              <Text style={styles.rowDesc}>{aiOn ? t('privacy.aiOn') : t('privacy.aiOff')}</Text>
            </View>
            <Switch
              value={aiOn}
              onValueChange={(v) => void toggle(v)}
              trackColor={{ false: Palette.surface4, true: Palette.green }}
              thumbColor="#ffffff"
              accessibilityLabel={t('privacy.aiToggle')}
            />
          </View>
        </View>

        <Text style={styles.footnote}>{t('privacy.footnote')}</Text>

        <PrimaryButton onPress={() => void close()} style={styles.continueBtn} label={t('common.done')} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  body: { padding: 20, gap: 14, paddingBottom: 40 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.screenTitle },
  intro: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 21 },
  card: {
    backgroundColor: Palette.surface02,
    borderRadius: Radius.card,
    padding: 16,
    gap: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Palette.hairline,
  },
  cardHeader: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  cardBody: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 6 },
  rowText: { flex: 1, gap: 2 },
  rowLabel: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitleSm },
  rowDesc: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 16 },
  footnote: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 17, textAlign: 'center' },
  continueBtn: { paddingVertical: 16, marginTop: 6 },
});
