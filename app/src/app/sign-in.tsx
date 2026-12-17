import * as AppleAuthentication from 'expo-apple-authentication';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getConsent, setConsent } from '@/ai/privacy';
import { PrimaryButton } from '@/components/ui/Buttons';
import { SheetHeader } from '@/components/ui/SheetHeader';
import { googleAvailable } from '@/services/googleSignIn';
import { authErrorKey } from '@/lib/authErrors';
import { AuthError, useAuth } from '@/state/AuthContext';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Sign in — Sign in with Apple, or email and password (create / sign in /
 * reset). Optional: the app is a complete calendar without it, so this is a
 * modal with a visible ✕ and a "Not now", never a wall.
 *
 * Signing in never turns Skeypr AI on. After a sign in, a person who has not
 * said yes gets one plain question naming who the words go to (App Store
 * 5.1.2(i)). It starts off, leaving the sheet any other way changes nothing,
 * and the switch stays in Settings › Privacy & AI.
 */
type Mode = 'signIn' | 'create';

export default function SignInScreen() {
  const router = useRouter();
  const { t } = useLanguage();
  const auth = useAuth();

  const [mode, setMode] = useState<Mode>('signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [askConsent, setAskConsent] = useState(false);
  // A ref as well: the auth listener can land after `busy` clears.
  const stayForConsent = useRef(false);

  useEffect(() => {
    let active = true;
    AppleAuthentication.isAvailableAsync()
      .then((ok) => {
        if (active) setAppleAvailable(ok);
      })
      .catch(() => {
        if (active) setAppleAvailable(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Already signed in (or signed in mid-flow): there is nothing to do here.
  useEffect(() => {
    if (auth.status === 'signedIn' && !busy && !stayForConsent.current) router.back();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.status]);

  const finish = async () => {
    const consent = await getConsent();
    if (consent.skeyprCloud && consent.thirdPartyModels) {
      router.back();
      return;
    }
    stayForConsent.current = true;
    setAskConsent(true);
  };

  const answerConsent = async (yes: boolean) => {
    await setConsent({ skeyprCloud: yes, thirdPartyModels: yes });
    router.back();
  };

  const run = async (work: () => Promise<'ok' | 'cancelled' | void>) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const outcome = await work();
      if (outcome !== 'cancelled') await finish();
    } catch (e) {
      setError(t(authErrorKey(e instanceof AuthError ? e.code : undefined)));
    } finally {
      setBusy(false);
    }
  };

  const submitEmail = () =>
    run(() => (mode === 'create' ? auth.createAccount(email, password) : auth.signInWithEmail(email, password)));

  const reset = async () => {
    setError('');
    if (!email.trim()) {
      setError(t('account.err.email'));
      return;
    }
    setBusy(true);
    try {
      await auth.resetPassword(email);
      setNotice(t('account.resetSent').replace('{email}', email.trim()));
    } catch (e) {
      setError(t(authErrorKey(e instanceof AuthError ? e.code : undefined)));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = email.trim().length > 3 && password.length >= 8 && !busy;

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false, presentation: 'modal' }} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <SheetHeader title={t('account.title')} titleStyle={styles.title} onClose={() => router.back()} />

          {askConsent ? (
            <>
              <Text style={styles.headline}>{t('consent.title')}</Text>
              <Text style={styles.intro}>{t('consent.body')}</Text>
              <PrimaryButton onPress={() => void answerConsent(true)} label={t('consent.yes')} style={styles.primary} />
              <Pressable onPress={() => void answerConsent(false)} hitSlop={8} style={styles.notNow} accessibilityRole="button" testID="consent-no">
                <Text style={styles.notNowText}>{t('consent.no')}</Text>
              </Pressable>
              <Text style={styles.consent}>{t('consent.footnote')}</Text>
            </>
          ) : auth.status === 'unavailable' ? (
            <>
              <Text style={styles.intro}>{t('account.unavailable')}</Text>
              <PrimaryButton onPress={() => router.back()} label={t('common.done')} style={styles.primary} />
            </>
          ) : (
            <>
              <Text style={styles.headline}>{t('account.headline')}</Text>
              <Text style={styles.intro}>{t('account.whatItAdds')}</Text>

              {appleAvailable ? (
                <AppleAuthentication.AppleAuthenticationButton
                  buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
                  buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.WHITE}
                  cornerRadius={16}
                  style={styles.apple}
                  onPress={() => void run(() => auth.signInWithApple())}
                />
              ) : null}
              {googleAvailable ? (
                <Pressable onPress={() => void run(() => auth.signInWithGoogle())} disabled={busy} style={styles.google} accessibilityRole="button" testID="sign-in-google">
                  <Text style={styles.googleText}>{t('account.google')}</Text>
                </Pressable>
              ) : null}

              <Text style={styles.or}>{t('account.orEmail')}</Text>

              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder={t('account.email')}
                placeholderTextColor={Palette.textMuted}
                style={styles.input}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                textContentType="emailAddress"
                autoComplete="email"
                editable={!busy}
                accessibilityLabel={t('account.email')}
              />
              <TextInput
                value={password}
                onChangeText={setPassword}
                placeholder={t('account.password')}
                placeholderTextColor={Palette.textMuted}
                style={styles.input}
                secureTextEntry
                textContentType={mode === 'create' ? 'newPassword' : 'password'}
                autoComplete={mode === 'create' ? 'new-password' : 'current-password'}
                editable={!busy}
                onSubmitEditing={() => canSubmit && void submitEmail()}
                accessibilityLabel={t('account.password')}
              />

              {error ? <Text style={styles.error}>{error}</Text> : null}
              {notice ? <Text style={styles.notice}>{notice}</Text> : null}

              <PrimaryButton
                onPress={() => void submitEmail()}
                disabled={!canSubmit}
                label={busy ? t('account.working') : mode === 'create' ? t('account.create') : t('account.signIn')}
                style={styles.primary}
              />
              {busy ? <ActivityIndicator color={Palette.text} /> : null}

              <View style={styles.links}>
                <Pressable onPress={() => setMode(mode === 'create' ? 'signIn' : 'create')} hitSlop={8} disabled={busy}>
                  <Text style={styles.link}>{mode === 'create' ? t('account.switchToSignIn') : t('account.switchToCreate')}</Text>
                </Pressable>
                {mode === 'signIn' ? (
                  <Pressable onPress={() => void reset()} hitSlop={8} disabled={busy}>
                    <Text style={styles.link}>{t('account.forgot')}</Text>
                  </Pressable>
                ) : null}
              </View>

              <Pressable onPress={() => router.back()} hitSlop={8} style={styles.notNow} disabled={busy}>
                <Text style={styles.notNowText}>{t('account.notNow')}</Text>
              </Pressable>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  flex: { flex: 1 },
  body: { padding: 20, gap: 12, paddingBottom: 40 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.screenTitle },
  headline: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  intro: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 21 },
  apple: { width: '100%', height: 48, marginTop: 6 },
  google: { width: '100%', height: 48, marginTop: 6, borderRadius: 16, backgroundColor: Palette.text, alignItems: 'center', justifyContent: 'center' },
  googleText: { fontFamily: Fonts.serifBold, color: '#111111', fontSize: Type.body },
  or: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, textAlign: 'center', marginTop: 4 },
  input: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
  },
  error: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body, lineHeight: 19 },
  notice: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 19 },
  primary: { paddingVertical: 15 },
  links: { gap: 10, alignItems: 'center', marginTop: 2 },
  link: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, textDecorationLine: 'underline' },
  consent: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 16, textAlign: 'center', marginTop: 8 },
  notNow: { alignSelf: 'center', paddingVertical: 12, paddingHorizontal: 16 },
  notNowText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
});
