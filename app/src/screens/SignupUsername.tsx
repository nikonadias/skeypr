import { useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, View } from 'react-native';

import { HeptagonRings } from '@/components/geometry/HeptagonRings';
import { Screen } from '@/components/Screen';
import { useLanguage } from '@/state/LanguageContext';
import { useProfile } from '@/state/ProfileContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

export function SignupUsername() {
  const { setUsername: persistUsername } = useProfile();
  const { t } = useLanguage();
  const [username, setUsername] = useState('');

  const submit = () => {
    if (!username.trim()) return;
    // First-launch flow: the film has already played and dissolved off this
    // screen (index.tsx), so all that is left is the tour. No navigation here:
    // persisting the name flips `onboarded` in index, which sends this launch
    // on to /tour-start. One owner for the routing, no double push.
    persistUsername(username);
  };

  return (
    <Screen>
      {/* The field sits at the foot of the screen, where the iOS keyboard
          lands; without this the keyboard covers it and the name being typed
          cannot be seen. */}
      <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Text style={styles.wordmark}>SKEYPR</Text>
      <Text style={styles.tagline}>{t('brand.tagline')}</Text>

      <View style={styles.hept}>
        <HeptagonRings size={330} rings={4} variant="outline" activeRing={2} innerFraction={0.42} />
      </View>

      <View style={styles.inputWrap}>
        <TextInput
          value={username}
          onChangeText={setUsername}
          placeholder={t('signup.usernameHint')}
          placeholderTextColor={Palette.text}
          style={styles.input}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="go"
          onSubmitEditing={submit}
        />
      </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center' },
  wordmark: {
    fontFamily: Fonts.display,
    color: Palette.text,
    fontSize: Type.wordmark,
    letterSpacing: 6,
    marginTop: 40,
  },
  tagline: {
    fontFamily: Fonts.serif,
    color: Palette.textDim,
    fontSize: Type.body,
    marginTop: 10,
    textAlign: 'center',
  },
  hept: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  inputWrap: { width: '100%', alignItems: 'center', marginBottom: 64 },
  input: {
    width: 300,
    height: 40,
    backgroundColor: Palette.cardButton,
    borderRadius: Radius.card,
    borderWidth: 1,
    borderColor: '#000',
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.cardTitle,
    textAlign: 'center',
  },
});
