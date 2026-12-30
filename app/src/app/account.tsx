import { vaultFileSupported } from '../../modules/skeypr-vault-file';
import { wipeVault } from '@/services/rambleVault';
import { Stack, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { SafeAreaView } from 'react-native-safe-area-context';

import { DangerLink, GhostButton } from '@/components/ui/Buttons';
import { SheetHeader } from '@/components/ui/SheetHeader';
import { authErrorKey } from '@/lib/authErrors';
import { AuthError, useAuth } from '@/state/AuthContext';
import { useEntitlement } from '@/state/EntitlementContext';
import { useLanguage } from '@/state/LanguageContext';
import { formatSyncStatus, useSyncStatus } from '@/state/SyncContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Your account: who you are, what is synced, sign out, delete. Sign out stops
 * syncing on this phone and leaves the local calendar alone; delete removes
 * the account and everything synced to it and says, in words, that the copy
 * on this iPhone stays — the most likely wrong conclusion ("my calendar is
 * gone") is the one the screen has to prevent.
 */
export default function AccountScreen() {
  const router = useRouter();
  const { t } = useLanguage();
  const auth = useAuth();
  const sync = useSyncStatus();
  const { me } = useEntitlement();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const user = auth.user;

  const confirmSignOut = () =>
    Alert.alert(t('account.signOut'), t('account.signOutBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('account.signOut'),
        style: 'destructive',
        onPress: () => {
          void auth.signOut().then(() => router.back());
        },
      },
    ]);

  // Change password: Firebase emails a link to the signed-in address. There is
  // no in-app form on purpose; the link is the proof it is their inbox.
  const confirmChangePassword = () =>
    Alert.alert(t('account.changePassword'), t('account.changePasswordBody').replace('{email}', user?.email ?? ''), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('account.changePasswordSend'),
        onPress: () => {
          if (!user?.email) return;
          setError('');
          setBusy(true);
          auth
            .resetPassword(user.email)
            .then(() => setNotice(t('account.resetSent').replace('{email}', user.email ?? '')))
            .catch((e) => setError(t(authErrorKey(e instanceof AuthError ? e.code : undefined))))
            .finally(() => setBusy(false));
        },
      },
    ]);

  const runDelete = async (password?: string) => {
    setBusy(true);
    setError('');
    try {
      const outcome = await auth.deleteAccount({ password });
      if (outcome === 'ok') {
        if (vaultFileSupported) await wipeVault();
        Alert.alert(t('account.delete'), t('account.deleted'), [{ text: t('common.done'), onPress: () => router.back() }]);
      }
    } catch (e) {
      setError(t(authErrorKey(e instanceof AuthError ? e.code : undefined)));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = () =>
    Alert.alert(t('account.deleteTitle'), t('account.deleteBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('account.deleteConfirm'),
        style: 'destructive',
        onPress: () => {
          if (user?.provider === 'password') {
            // A password account re-authenticates with its password; Apple
            // accounts re-run the Apple sheet inside deleteAccount.
            Alert.prompt(
              t('account.deleteConfirm'),
              t('account.deletePassword'),
              [
                { text: t('common.cancel'), style: 'cancel' },
                {
                  text: t('account.deleteConfirm'),
                  style: 'destructive',
                  onPress: (pw?: string) => void runDelete(pw ?? ''),
                },
              ],
              'secure-text',
            );
          } else {
            void runDelete();
          }
        },
      },
    ]);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false, presentation: 'modal' }} />
      <ScrollView contentContainerStyle={styles.body}>
        <SheetHeader title={t('account.title')} titleStyle={styles.title} onClose={() => router.back()} />

        {!user ? (
          <>
            <Text style={styles.intro}>{t('account.notSignedIn')}</Text>
            <GhostButton onPress={() => router.replace('/sign-in')} label={t('account.signIn')} />
          </>
        ) : (
          <>
            <View style={styles.card}>
              <Text style={styles.cardLabel}>{t('account.signedInAs').replace('{email}', user.email ?? '')}</Text>
              <Text style={styles.cardSub}>
                {user.provider === 'apple' ? t('account.providerApple') : user.provider === 'google' ? t('account.providerGoogle') : t('account.providerPassword')}
              </Text>
            </View>

            <Pressable style={styles.card} onPress={() => router.push('/plus')} accessibilityRole="button" testID="account-plus">
              <Text style={styles.cardLabel}>{me?.tier === 'plus' ? t('account.tierPlus') : t('plus.title')}</Text>
              <Text style={styles.cardSub}>
                {me && me.tier !== 'plus' && me.goals
                  ? t('account.freeGoals').replace('{used}', String(me.goals.used)).replace('{limit}', String(me.goals.limit))
                  : t('account.plusRow')}
              </Text>
            </Pressable>

            <View style={styles.card}>
              <Text style={styles.cardLabel}>{formatSyncStatus(sync, t)}</Text>
              <Text style={styles.cardSub}>
                {sync.pending > 0 ? `${sync.pending} · ` : ''}
                {t('account.whatItAdds')}
              </Text>
            </View>

            {error ? <Text style={styles.error}>{error}</Text> : null}
            {notice ? <Text style={styles.notice}>{notice}</Text> : null}
            {busy ? <ActivityIndicator color={Palette.text} /> : null}

            {user.provider === 'password' ? <GhostButton onPress={confirmChangePassword} label={t('account.changePassword')} disabled={busy} /> : null}
            <GhostButton onPress={confirmSignOut} label={t('account.signOut')} disabled={busy} />
            <Pressable hitSlop={8} disabled={busy} style={styles.deleteRow}>
              <DangerLink onPress={confirmDelete} label={t('account.delete')} disabled={busy} />
            </Pressable>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  body: { padding: 20, gap: 14, paddingBottom: 40 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.screenTitle },
  intro: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 21 },
  card: { backgroundColor: Palette.surface02, borderRadius: Radius.card, padding: 16, gap: 6 },
  cardLabel: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitleSm },
  cardSub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 20 },
  error: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body, lineHeight: 19 },
  notice: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, lineHeight: 19 },
  deleteRow: { alignItems: 'center', marginTop: 8 },
});
