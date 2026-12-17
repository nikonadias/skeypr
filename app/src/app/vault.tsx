import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, ScrollView, StyleSheet, Text, TextInput, View, type ViewInstance } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackLink } from '@/components/ui/BackLink';
import { DangerLink } from '@/components/ui/Buttons';
import { useKeyboardLift } from '@/components/useKeyboardLift';
import { VoiceNotePlayer } from '@/components/VoiceNotePlayer';
import { closeOpenedAudio, deleteVaulted, listVaulted, moveIntoVault, moveOutOfVault, openAudio, wipeVault, writeInVault, type VaultedEntry, type VaultedRamble } from '@/services/rambleVault';
import { isUnlocked, isVaultSetup, lock, setupVault, unlock } from '@/services/vault';
import { useLanguage } from '@/state/LanguageContext';
import { defaultRambleTitle, useRamble } from '@/state/RambleContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * The Vault: rambles moved off the account, behind a PIN (Eli, 2026-11-02).
 * Leaving the screen or the app locks it and drops everything read, so nothing
 * here outlives a visit in memory. It opens from Ramble. The health detail it
 * once carried is gone (Eli, 2026-11-22: "remove the whole health detail").
 */
const MIN_PIN = 6;

type Phase = 'loading' | 'setup' | 'locked' | 'open';

function RecordingRow({ memo }: { memo: NonNullable<VaultedEntry['audio']> }) {
  const { t } = useLanguage();
  const [uri, setUri] = useState<string | null>(null);
  if (uri) return <VoiceNotePlayer memo={memo} uri={uri} />;
  return (
    <Pressable onPress={() => void openAudio(memo).then(setUri)} hitSlop={6}>
      <Text style={styles.link}>{t('journal.play')}</Text>
    </Pressable>
  );
}

export default function VaultScreen() {
  const router = useRouter();
  const { t } = useLanguage();
  const { move } = useLocalSearchParams<{ move?: string }>();
  const { rambles, entriesIn, removeRamble, clearRamble, restoreRamble } = useRamble();
  const [phase, setPhase] = useState<Phase>('loading');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<VaultedRamble[]>([]);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const moveDone = useRef(false);
  const inputBarRef = useRef<ViewInstance>(null);
  const insets = useSafeAreaInsets();
  const { lift, onRowLayout } = useKeyboardLift(inputBarRef, 40, insets.bottom);
  const opened = items.find((i) => i.file === openFile) ?? null;

  const refresh = useCallback(async () => setItems(await listVaulted()), []);

  const relock = useCallback(() => {
    lock();
    setItems([]);
    setOpenFile(null);
    setPin('');
    setPhase('locked');
    void closeOpenedAudio();
  }, []);

  useEffect(() => {
    void isVaultSetup().then((on) => setPhase(on ? (isUnlocked() ? 'open' : 'locked') : 'setup'));
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && isUnlocked()) relock();
    });
    return () => {
      sub.remove();
      lock();
      void closeOpenedAudio();
    };
  }, [relock]);

  /** Sent here from a ramble: runs once the Vault is open. */
  const runMove = useCallback(async () => {
    if (moveDone.current || !move) return;
    moveDone.current = true;
    const main = move === 'main';
    const ramble = main ? null : rambles.find((r) => r.id === move);
    if (!main && !ramble) return;
    const id = main ? null : move;
    const ok = await moveIntoVault(ramble?.title ?? null, entriesIn(id));
    if (!ok) return Alert.alert(t('vault.failed'));
    if (main) clearRamble(null);
    else removeRamble(move);
  }, [move, rambles, entriesIn, clearRamble, removeRamble, t]);

  useEffect(() => {
    if (phase !== 'open') return;
    void (async () => {
      setBusy(true);
      await runMove();
      await refresh();
      setBusy(false);
    })();
  }, [phase, runMove, refresh]);

  const submitPin = async () => {
    setProblem('');
    if (pin.length < MIN_PIN) return setProblem(t('vault.pinShort'));
    if (phase === 'setup' && pin !== again) return setProblem(t('vault.pinMismatch'));
    setBusy(true);
    const ok = phase === 'setup' ? await setupVault(pin) : await unlock(pin);
    setBusy(false);
    setPin('');
    setAgain('');
    if (ok) setPhase('open');
    else setProblem(t('vault.wrongPin'));
  };

  const forgot = () =>
    Alert.alert(t('vault.forgot'), t('vault.forgotBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: () => void wipeVault().then(() => setPhase('setup')) },
    ]);

  const moveBack = async (item: VaultedRamble) => {
    setBusy(true);
    const ok = await moveOutOfVault(item, restoreRamble);
    if (!ok) Alert.alert(t('vault.backFailed'));
    setOpenFile(null);
    await refresh();
    setBusy(false);
  };

  const confirmDelete = (item: VaultedRamble) =>
    Alert.alert(t('vault.deleteTitle'), t('vault.deleteBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () =>
          void deleteVaulted(item).then(async () => {
            setOpenFile(null);
            await refresh();
          }),
      },
    ]);

  const saveNote = async () => {
    const text = input.trim();
    if (!text) return;
    const ok = await writeInVault(opened, defaultRambleTitle(), text);
    if (!ok) return Alert.alert(t('vault.saveFailed'));
    setInput('');
    await refresh();
  };

  const nameOf = (i: VaultedRamble) => i.title ?? t('journal.main');

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <BackLink onPress={() => (opened ? setOpenFile(null) : router.back())} />
        <Text style={styles.title}>{opened ? nameOf(opened) : t('vault.title')}</Text>
        {phase === 'open' ? (
          <Pressable onPress={relock} hitSlop={10} testID="vault-lock">
            <Text style={styles.link}>{t('vault.lock')}</Text>
          </Pressable>
        ) : (
          <View />
        )}
      </View>

      <View style={styles.flex}>
        {phase === 'open' ? (
          <ScrollView contentContainerStyle={styles.body}>
            {busy ? <ActivityIndicator color={Palette.text} /> : null}
            {opened ? (
              <>
                {opened.entries.map((e) => (
                  <View key={e.at} style={styles.entry}>
                    <Text style={styles.meta}>{new Date(e.at).toLocaleString()}</Text>
                    <Text style={styles.entryText}>{e.content}</Text>
                    {e.audio ? <RecordingRow memo={e.audio} /> : null}
                  </View>
                ))}
                <Pressable onPress={() => void moveBack(opened)} hitSlop={6} testID="vault-move-back">
                  <Text style={styles.link}>{t('vault.moveBack')}</Text>
                </Pressable>
                <Text style={styles.note}>{t('vault.moveBackBody')}</Text>
                <DangerLink onPress={() => confirmDelete(opened)} label={t('vault.deleteTitle')} />
              </>
            ) : (
              <>
                <View style={styles.section}>
                  <Text style={styles.label}>{t('vault.rambles')}</Text>
                  {items.length === 0 ? <Text style={styles.note}>{t('vault.empty')}</Text> : null}
                  {items.map((i) => (
                    <Pressable key={i.file} onPress={() => setOpenFile(i.file)} style={styles.entry} testID={`vault-item-${i.file}`}>
                      <Text style={styles.entryText}>{nameOf(i)}</Text>
                      <Text style={styles.meta}>{t('vault.entries').replace('{n}', String(i.entries.length))}</Text>
                    </Pressable>
                  ))}
                </View>
              </>
            )}
          </ScrollView>
        ) : phase === 'loading' ? (
          <ActivityIndicator color={Palette.text} style={styles.flex} />
        ) : (
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Text style={styles.entryText}>{phase === 'setup' ? t('vault.setupTitle') : t('vault.lockedTitle')}</Text>
            {phase === 'setup' ? <Text style={styles.note}>{t('vault.setupBody')}</Text> : null}
            {problem ? <Text style={styles.error}>{problem}</Text> : null}
            {phase === 'setup' ? (
              <TextInput style={styles.input} value={again} onChangeText={setAgain} placeholder={t('vault.pinAgain')} placeholderTextColor={Palette.textMuted} secureTextEntry keyboardType="number-pad" testID="vault-pin-again" />
            ) : null}
            {phase === 'locked' ? (
              <Pressable onPress={forgot} hitSlop={6}>
                <Text style={styles.note}>{t('vault.forgot')}</Text>
              </Pressable>
            ) : null}
          </ScrollView>
        )}

        {/* Every screen takes an input: a PIN until it opens, a private note after. */}
        <View ref={inputBarRef} onLayout={onRowLayout} style={styles.inputBar} collapsable={false}>
          {phase === 'open' ? (
            <TextInput style={styles.input} value={input} onChangeText={setInput} placeholder={t('vault.writePlaceholder')} placeholderTextColor={Palette.textMuted} multiline testID="vault-input" />
          ) : (
            <TextInput style={styles.input} value={pin} onChangeText={setPin} placeholder={t('vault.pin')} placeholderTextColor={Palette.textMuted} secureTextEntry keyboardType="number-pad" testID="vault-pin" />
          )}
          <Pressable onPress={() => void (phase === 'open' ? saveNote() : submitPin())} style={styles.saveBtn} hitSlop={6} disabled={busy} testID="vault-go">
            <Text style={styles.saveText}>{phase === 'open' ? t('common.save') : phase === 'setup' ? t('vault.create') : t('vault.unlock')}</Text>
          </Pressable>
        </View>
      </View>
      {/* The keyboard lift. A spacer beside the column, not inside it: a changed height or padding
          inside the flex container above was committed in JS yet never relaid out on React Native 0.88
          (simulator trace, 2026-11-03); a sibling that changes size relays the whole column. */}
      <View collapsable={false} style={{ height: lift }} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  body: { padding: 16, gap: 12 },
  section: { gap: 8 },
  label: { fontFamily: Fonts.serifBold, color: Palette.textDim, fontSize: Type.caption },
  note: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 18 },
  link: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption },
  error: { fontFamily: Fonts.serif, color: '#E06C6C', fontSize: Type.caption },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  rowText: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  entry: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12, gap: 4 },
  meta: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  entryText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, lineHeight: 20 },
  day: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12, gap: 6 },
  columns: { flexDirection: 'row', gap: 12 },
  column: { flex: 1, gap: 2 },
  small: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, lineHeight: 18 },
  inputBar: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Palette.ink10 },
  input: { flex: 1, maxHeight: 120, backgroundColor: Palette.surface3, borderRadius: Radius.card, paddingHorizontal: 14, paddingVertical: 10, color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.body },
  saveBtn: { backgroundColor: Palette.greenDeep, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12, minWidth: 60, alignItems: 'center', justifyContent: 'center' },
  saveText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
});
