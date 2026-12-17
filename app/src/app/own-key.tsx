import { Stack, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { clearProviderKey, getProviderKey, isProviderKeyShape, setProviderKey, type ByoProvider } from '@/ai/byoKey';
import { DangerLink, PrimaryButton } from '@/components/ui/Buttons';
import { SheetHeader } from '@/components/ui/SheetHeader';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Your own AI keys. Optional: Skeypr AI works without them. Each one turns
 * on the features it covers; a saved key is never shown again, only its last
 * four characters.
 */
export default function OwnKeyScreen() {
  const router = useRouter();
  const { t } = useLanguage();
  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false, presentation: 'modal' }} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <SheetHeader title={t('ownKey.title')} titleStyle={styles.title} onClose={() => router.back()} />
        <Text style={styles.copy}>{t('ownKey.body')}</Text>
        <KeyField provider="anthropic" label={t('ownKey.anthropic')} sub={t('ownKey.anthropicSub')} placeholder="sk-ant-..." secret />
        <KeyField provider="gemini" label={t('ownKey.gemini')} sub={t('ownKey.geminiSub')} placeholder="AIza..." secret />
        <KeyField provider="elevenlabs" label={t('ownKey.eleven')} sub={t('ownKey.elevenSub')} placeholder="sk_..." secret />
        <KeyField provider="elevenlabsAgent" label={t('ownKey.elevenAgent')} sub={t('ownKey.elevenAgentSub')} placeholder="agent_..." />
      </ScrollView>
    </SafeAreaView>
  );
}

function KeyField({ provider, label, sub, placeholder, secret }: { provider: ByoProvider; label: string; sub: string; placeholder: string; secret?: boolean }) {
  const { t } = useLanguage();
  const [stored, setStored] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void getProviderKey(provider).then(setStored);
  }, [provider]);

  const save = () => {
    if (!isProviderKeyShape(provider, draft)) return setError(t('ownKey.bad'));
    setError('');
    void setProviderKey(provider, draft).then(() => {
      setStored(draft.trim());
      setDraft('');
    });
  };

  return (
    <View style={styles.card} testID={`own-key-${provider}`}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.sub}>{sub}</Text>
      {stored ? (
        <>
          <Text style={styles.status}>{t('ownKey.active').replace('{last4}', stored.slice(-4))}</Text>
          <DangerLink label={t('ownKey.remove')} onPress={() => void clearProviderKey(provider).then(() => setStored(null))} />
        </>
      ) : (
        <>
          <TextInput
            value={draft}
            onChangeText={(v) => {
              setDraft(v);
              setError('');
            }}
            placeholder={placeholder}
            placeholderTextColor={Palette.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry={secret}
            style={styles.input}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <PrimaryButton label={t('ownKey.save')} onPress={save} disabled={!draft.trim()} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Palette.bg },
  body: { padding: 20, gap: 16 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.screenTitle },
  copy: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 21 },
  card: { gap: 10, padding: 16, borderRadius: Radius.card, backgroundColor: Palette.card },
  label: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  sub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption, lineHeight: 18 },
  status: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  input: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: Palette.text,
    fontSize: Type.body,
  },
  error: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body, lineHeight: 19 },
});
