import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { GhostButton, PrimaryButton } from '@/components/ui/Buttons';
import { Pressable } from '@/components/ui/Press';
import { SheetHeader } from '@/components/ui/SheetHeader';
import { isPlusFeature } from '@/lib/plusPolicy';
import type { TransKey } from '@/lib/translations';
import {
  APPLE_EULA_URL,
  MANAGE_SUBSCRIPTIONS_URL,
  PLUS_SKUS,
  PRIVACY_URL,
  refusalKey,
  type PlusProduct,
  type PlusSku,
} from '@/services/purchases';
import { useAuth } from '@/state/AuthContext';
import { useEntitlement } from '@/state/EntitlementContext';
import { useLanguage } from '@/state/LanguageContext';
import { usePurchases, type PurchaseErrorCode } from '@/state/PurchasesContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * The Skeypr Plus paywall (modal route `/plus`; `?reason=goal` when the goal
 * agent sent the person here). Prices are the App Store's own, localized;
 * nothing in the app holds a number. The trial line appears only when the
 * store reports an introductory free trial for this Apple ID. The auto renew
 * disclosure, Terms of Use, Privacy Policy and Restore are on the page itself
 * (App Review 3.1.2), and the close is at the top left and again at the bottom.
 * Signed out, the button signs in first: Plus is attached to the account.
 */
export default function PlusScreen() {
  const router = useRouter();
  const { reason } = useLocalSearchParams<{ reason?: string }>();
  const { t } = useLanguage();
  const auth = useAuth();
  const { me } = useEntitlement();
  const purchases = usePurchases();
  const [sku, setSku] = useState<PlusSku>(PLUS_SKUS.yearly);

  useEffect(() => purchases.clearError, [purchases.clearError]);

  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const signedIn = auth.status === 'signedIn';
  const selected = purchases.products.find((p) => p.sku === sku) ?? purchases.products[0] ?? null;
  const hasPlus = me?.tier === 'plus';

  const priceLine = (p: PlusProduct) => t(p.period === 'year' ? 'plus.perYear' : 'plus.perMonth').replace('{price}', p.displayPrice);

  const ctaLabel = !signedIn
    ? t('plus.signInFirst')
    : selected?.trialDays
      ? t('plus.ctaTrial').replace('{days}', String(selected.trialDays))
      : t('plus.cta');

  const onCta = () => {
    if (!signedIn) {
      router.push('/sign-in');
      return;
    }
    if (selected) void purchases.buy(selected.sku);
  };

  const errorText = errorLine(purchases.error, t);
  const outcomeText = purchases.outcome?.kind === 'not_entitled' ? t(refusalKey(purchases.outcome.reason)) : null;
  const benefits: TransKey[] = ['plus.b1', 'plus.b2', ...(isPlusFeature('connectedAssistants') ? (['plus.b3'] as TransKey[]) : [])];

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false, presentation: 'modal' }} />
      <ScrollView contentContainerStyle={styles.body}>
        <SheetHeader title={t('plus.title')} titleStyle={styles.title} onClose={close} />
        {reason === 'goal' ? <Text style={styles.reason}>{t('plus.goalUsed')}</Text> : null}
        <Text style={styles.lead}>{t('plus.lead')}</Text>
        <View style={styles.card}>
          {benefits.map((key) => (
            <View key={key} style={styles.benefitRow}>
              <Text style={styles.tick}>✓</Text>
              <Text style={styles.benefit}>{t(key)}</Text>
            </View>
          ))}
        </View>

        {hasPlus ? (
          <>
            <View style={styles.card}>
              <Text style={styles.cardLabel}>{t('plus.youHaveIt')}</Text>
              {me?.until ? <Text style={styles.cardSub}>{t('plus.activeUntil').replace('{date}', new Date(me.until).toLocaleDateString())}</Text> : null}
            </View>
            {me?.productId ? <GhostButton onPress={() => void Linking.openURL(MANAGE_SUBSCRIPTIONS_URL)} label={t('plus.manage')} /> : null}
            <PrimaryButton onPress={close} label={t('common.done')} style={styles.primary} />
          </>
        ) : (
          <>
            {purchases.loadingProducts ? (
              <ActivityIndicator color={Palette.text} style={styles.spinner} testID="plus-loading" />
            ) : purchases.available ? (
              <View style={styles.plans}>
                {purchases.products.map((p) => {
                  const active = p.sku === (selected?.sku ?? sku);
                  return (
                    <Pressable
                      key={p.sku}
                      onPress={() => setSku(p.sku)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      testID={`plus-plan-${p.period}`}
                      style={[styles.plan, active && styles.planActive]}>
                      <Text style={styles.planName}>{t(p.period === 'year' ? 'plus.yearly' : 'plus.monthly')}</Text>
                      <Text style={styles.planPrice}>{priceLine(p)}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : (
              <View style={styles.card} testID="plus-unavailable">
                <Text style={styles.cardSub}>{t('plus.storeUnavailable')}</Text>
                <Pressable onPress={() => void purchases.reloadProducts()} hitSlop={8}>
                  <Text style={styles.link}>{t('plus.retry')}</Text>
                </Pressable>
              </View>
            )}

            {selected?.trialDays && signedIn ? (
              <Text style={styles.trial}>{t('plus.trial').replace('{days}', String(selected.trialDays)).replace('{price}', priceLine(selected))}</Text>
            ) : null}
            {!signedIn ? <Text style={styles.trial}>{t('plus.signInWhy')}</Text> : null}

            {purchases.busy ? (
              <View style={styles.busyRow}>
                <ActivityIndicator color={Palette.text} />
                <Text style={styles.cardSub}>{t('plus.confirming')}</Text>
              </View>
            ) : null}
            {errorText ? <Text style={styles.error}>{errorText}</Text> : null}
            {outcomeText ? <Text style={styles.error}>{outcomeText}</Text> : null}

            <PrimaryButton onPress={onCta} label={ctaLabel} disabled={purchases.busy || (signedIn && !selected)} style={styles.primary} />
            <Text style={styles.disclosure}>{t('plus.disclosure')}</Text>
            <View style={styles.links}>
              <Pressable onPress={() => void Linking.openURL(APPLE_EULA_URL)} hitSlop={8} accessibilityRole="link">
                <Text style={styles.link}>{t('plus.terms')}</Text>
              </Pressable>
              <Pressable onPress={() => void Linking.openURL(PRIVACY_URL)} hitSlop={8} accessibilityRole="link">
                <Text style={styles.link}>{t('plus.privacy')}</Text>
              </Pressable>
              <Pressable onPress={() => void purchases.restore()} hitSlop={8} disabled={purchases.busy} testID="plus-restore">
                <Text style={styles.link}>{t('plus.restore')}</Text>
              </Pressable>
            </View>
            <Pressable onPress={() => router.push('/own-key')} hitSlop={8} style={styles.notNow} testID="plus-own-keys">
              <Text style={styles.notNowText}>{t('plus.ownKeys')}</Text>
            </Pressable>
            <Pressable onPress={close} hitSlop={8} style={styles.notNow} testID="plus-not-now">
              <Text style={styles.notNowText}>{t('plus.notNow')}</Text>
            </Pressable>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function errorLine(code: PurchaseErrorCode, t: (key: TransKey) => string): string | null {
  switch (code) {
    case 'store_unavailable':
      return t('plus.storeUnavailable');
    case 'purchase_failed':
      return t('plus.err.purchase');
    case 'verify_failed':
      return t('plus.err.verify');
    case 'account_needed':
      return t('plus.err.account');
    case 'restore_none':
      return t('plus.err.restoreNone');
    default:
      return null;
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  body: { padding: 20, gap: 14, paddingBottom: 40 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.screenTitle },
  reason: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body, lineHeight: 21 },
  lead: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 21 },
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 16, gap: 8 },
  cardLabel: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitleSm },
  cardSub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 20 },
  benefitRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  tick: { fontFamily: Fonts.serifBold, color: Palette.green, fontSize: Type.body, lineHeight: 20 },
  benefit: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, lineHeight: 20 },
  plans: { flexDirection: 'row', gap: 10 },
  plan: {
    flex: 1,
    backgroundColor: Palette.card,
    borderRadius: Radius.card,
    padding: 14,
    gap: 6,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  planActive: { borderColor: Palette.text },
  planName: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  planPrice: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  trial: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 20, textAlign: 'center' },
  spinner: { paddingVertical: 12 },
  busyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  error: { fontFamily: Fonts.serif, color: '#FF6B6B', fontSize: Type.body, lineHeight: 19, textAlign: 'center' },
  primary: { paddingVertical: 15 },
  disclosure: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 17 },
  links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', columnGap: 18, rowGap: 8 },
  link: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption },
  notNow: { alignSelf: 'center', paddingVertical: 6 },
  notNowText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
});
