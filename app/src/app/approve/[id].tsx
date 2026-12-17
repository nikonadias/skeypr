import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { SafeAreaView } from 'react-native-safe-area-context';

import { SheetHeader } from '@/components/ui/SheetHeader';
import { useAuth } from '@/state/AuthContext';
import { useConnect, type GatedOutcome } from '@/state/ConnectContext';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * skeyprapp://approve/<id> — the consent page's "Open Skeypr" button on the
 * same iPhone. The link carries only the id; everything shown comes from
 * the relay, so a link can never claim to be someone it is not. On this
 * screen the person approves (Face ID) or denies, then goes back to the
 * assistant, whose page has been waiting.
 */
export default function ApproveRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { t, lang } = useLanguage();
  const auth = useAuth();
  const connect = useConnect();
  const [outcome, setOutcome] = useState<GatedOutcome | 'gone' | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (auth.status === 'signedIn') void connect.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, [auth.status]);

  const request = connect.requests.find((r) => r.id === id) ?? null;
  const who = request ? (request.vendor.known ? request.vendor.name : request.vendor.host) : '';

  const decide = async (yes: boolean) => {
    if (!request) return;
    setBusy(true);
    try {
      if (yes) setOutcome(await connect.approveRequest(request.id));
      else {
        await connect.denyRequest(request.id);
        setOutcome('done');
      }
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (auth.status !== 'signedIn') {
    body = <Text style={styles.text}>{t('connect.signInFirst')}</Text>;
  } else if (outcome === 'done') {
    body = <Text style={styles.text}>{t('connect.request.approvedBack')}</Text>;
  } else if (outcome && outcome !== 'cancelled') {
    body = <Text style={styles.text}>{t(outcome === 'gone' ? 'connect.request.gone' : outcome === 'no_device' ? 'connect.approveNoDevice' : outcome === 'unavailable' ? 'connect.approveUnavailable' : 'connect.approveExpired')}</Text>;
  } else if (!request) {
    body = connect.loading ? <ActivityIndicator /> : <Text style={styles.text}>{t('connect.request.unknown')}</Text>;
  } else {
    body = (
      <>
        <Text style={styles.title}>{(request.vendor.known ? t('connect.request.title') : t('connect.request.titleUnverified')).replace('{name}', who)}</Text>
        <Text style={styles.text}>{t(request.scope.includes('calendar:propose') ? 'connect.request.bodySuggest' : 'connect.request.bodyRead')}</Text>
        <View style={styles.row}>
          <Pressable onPress={() => void decide(false)} disabled={busy} style={styles.ghost} hitSlop={6}>
            <Text style={styles.ghostText}>{t('connect.request.deny')}</Text>
          </Pressable>
          <Pressable onPress={() => void decide(true)} disabled={busy} style={styles.primary} hitSlop={6} testID="approve-link-yes">
            <Text style={styles.primaryText}>{busy ? '…' : t('connect.request.approve')}</Text>
          </Pressable>
        </View>
      </>
    );
  }

  void lang;
  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.card}>
        <SheetHeader title="Skeypr" onClose={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/connect'))} />
        {body}
        <Pressable onPress={() => router.replace('/(tabs)/connect')} hitSlop={8} style={styles.link}>
          <Text style={styles.linkText}>{t('connect.title')}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Palette.bg, padding: 18, justifyContent: 'center' },
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 20, gap: 12 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  text: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, lineHeight: 20 },
  row: { flexDirection: 'row', gap: 10, marginTop: 6 },
  primary: { flex: 1, backgroundColor: '#004000', borderRadius: 14, paddingVertical: 12, alignItems: 'center' },
  primaryText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  ghost: { flex: 1, borderRadius: 14, paddingVertical: 12, alignItems: 'center', borderWidth: 1, borderColor: Palette.ink30 },
  ghostText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  link: { alignSelf: 'flex-start', marginTop: 4 },
  linkText: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
});
