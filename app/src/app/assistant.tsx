import * as DocumentPicker from 'expo-document-picker';
import { Stack, useRouter, type Href } from 'expo-router';
import { requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
  type ViewInstance,
} from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { vaultFileSupported } from '../../modules/skeypr-vault-file';
import { WHISPER_RECORDING } from '@/ai/recording';
import { useWhisperModel } from '@/ai/useWhisperModel';
import { GoalsIcon } from '@/components/icons/NavIcons';
import { RotatingMotto } from '@/components/RotatingMotto';
import { BackLink } from '@/components/ui/BackLink';
import { DangerLink } from '@/components/ui/Buttons';
import { SheetHeader } from '@/components/ui/SheetHeader';
import { useKeyboardLift } from '@/components/useKeyboardLift';
import { formatBytes } from '@/services/hourNotes';
import { RAMBLE_ATTACHMENT_MAX_BYTES } from '@/state/RambleContext';
import { VoiceNotePlayer } from '@/components/VoiceNotePlayer';
import { transcribeAudio } from '@/ai/whisper';
import { featureOn } from '@/lib/releaseChannel';
import { saveVoiceMemo } from '@/services/voiceMemos';
import { useLanguage } from '@/state/LanguageContext';
import { useRamble, type JournalEntry } from '@/state/RambleContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

type RecState = 'idle' | 'recording' | 'transcribing';

/** The time alone: the day is said once, above the entries it holds. */
function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function dayLabel(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}

/** Local calendar day, so "today" turns over at the person's midnight, not UTC's. */
function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * Ramble (route `/assistant`): the diary.
 *
 * Eli, 2026-10-31: "i dont want yesterdays notes to pop in every time i go
 * into ramble, i want to be able to start fresh, that is the beautiful part of
 * a diary." So the page opens on today: only today's entries of the ramble
 * you are on show; everything earlier is one tap away under "Earlier", never
 * in your face. Main is the running stream every capture lands in; the strip
 * at the top starts a new ramble, a page with nothing on it, and switches
 * between them. Long press a ramble to delete it.
 */
const RAMBLE_QUOTES = ['rambleQuote.1', 'rambleQuote.2', 'rambleQuote.3', 'rambleQuote.4', 'rambleQuote.5', 'rambleQuote.6'] as const;
const RAMBLE_QUOTES_BY = ['rambleQuoteBy.1', 'rambleQuoteBy.2', 'rambleQuoteBy.3', 'rambleQuoteBy.4', 'rambleQuoteBy.5', 'rambleQuoteBy.6'] as const;

export default function JournalScreen() {
  const router = useRouter();
  const { t } = useLanguage();
  const { journal, rambles, addNote, attachFile, addRamble, removeRamble, entriesIn, clearRamble, goals, addGoal, removeGoal } = useRamble();

  // null is Main. Component state on purpose: every visit opens on Main, today.
  const [current, setCurrent] = useState<string | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState('');
  const [input, setInput] = useState('');
  const [recState, setRecState] = useState<RecState>('idle');
  const [goalsOpen, setGoalsOpen] = useState(false);
  const [newGoal, setNewGoal] = useState('');
  const scrollRef = useRef<ScrollViewInstance>(null);
  // KeyboardAvoidingView left the box behind the keyboard here too (TestFlight report, 2026-11-02).
  const inputBarRef = useRef<ViewInstance>(null);
  const insets = useSafeAreaInsets();
  const { lift, onRowLayout: onBarLayout } = useKeyboardLift(inputBarRef, 40, insets.bottom);
  const recorder = useAudioRecorder(WHISPER_RECORDING);
  // First recording on a fresh install pulls ~190 MB; percent drives the label.
  const { ensureModel, percent: modelPercent } = useWhisperModel();

  // A ramble that was deleted under us (another device, the long press) falls back to Main.
  const currentRamble = current ? rambles.find((r) => r.id === current) ?? null : null;
  const rambleId = currentRamble ? currentRamble.id : null;
  const title = currentRamble ? currentRamble.title : t('journal.main');

  const entries = useMemo(() => entriesIn(rambleId), [journal, rambleId]); // eslint-disable-line react-hooks/exhaustive-deps -- entriesIn reads `journal`
  const today = dayKey(new Date().toISOString());
  const { todays, earlier } = useMemo(() => {
    const todays: JournalEntry[] = [];
    const earlier: JournalEntry[] = [];
    for (const e of entries) (dayKey(e.at) === today ? todays : earlier).push(e);
    return { todays, earlier };
  }, [entries, today]);
  const shown = showEarlier ? entries : todays;

  const switchTo = (id: string | null) => {
    setCurrent(id);
    setShowEarlier(false);
    setNaming(false);
  };

  const startRamble = () => {
    const ramble = addRamble(newName);
    setNewName('');
    switchTo(ramble.id);
  };

  const confirmRemove = (id: string, name: string) => {
    const n = journal.filter((e) => e.rambleId === id).length;
    Alert.alert(t('journal.deleteRamble').replace('{name}', name), t('journal.deleteRambleBody').replace('{n}', String(n)), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => {
          removeRamble(id);
          if (current === id) switchTo(null);
        },
      },
    ]);
  };

  // Eli, 2026-11-22: "lets put the vault within the ramble". This button is
  // the Vault's only door: it opens it, and with something written here it
  // also offers to move this ramble in.
  const openVault = () => router.push('/vault' as Href);
  const vaultMenu = () =>
    entries.length === 0
      ? openVault()
      : Alert.alert(t('journal.vault'), undefined, [
          { text: t('journal.vaultOpen'), onPress: openVault },
          { text: t('journal.vaultConfirm'), onPress: confirmVault },
          { text: t('common.cancel'), style: 'cancel' },
        ]);
  const confirmVault = () =>
    Alert.alert(t('journal.vaultTitle').replace('{name}', title), t('journal.vaultBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('journal.vaultConfirm'),
        onPress: () => {
          const move = rambleId ?? 'main';
          switchTo(null);
          router.push({ pathname: '/vault', params: { move } } as unknown as Href);
        },
      },
    ]);

  // A file goes on the ramble as its own entry. Anything over the cap is
  // turned away with its size and the limit, so it is clear why.
  const [attaching, setAttaching] = useState(false);
  const attach = async () => {
    if (attaching) return;
    setAttaching(true);
    try {
      const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
      if (res.canceled || res.assets.length === 0) return;
      const asset = res.assets[0]!;
      const out = await attachFile({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType, size: asset.size }, rambleId);
      if (out.ok) scrollRef.current?.scrollToEnd({ animated: true });
      else if (out.reason === 'too-big')
        Alert.alert(t('journal.attachTooBigTitle'), t('journal.attachTooBig').replace('{size}', formatBytes(out.size)).replace('{max}', formatBytes(RAMBLE_ATTACHMENT_MAX_BYTES)));
      else Alert.alert(t('hour.attachFailed'));
    } catch {
      Alert.alert(t('hour.attachFailed'));
    } finally {
      setAttaching(false);
    }
  };

  const saveNote = () => {
    const text = input.trim();
    if (!text) return;
    addNote('note', text, undefined, rambleId);
    setInput('');
    scrollRef.current?.scrollToEnd({ animated: true });
  };

  const toggleRecord = async () => {
    if (recState === 'transcribing') return;
    if (recState === 'recording') {
      setRecState('transcribing');
      // Read the elapsed time BEFORE stop() — the recorder zeroes currentTime.
      const recordedMs = Math.round((recorder.currentTime || 0) * 1000);
      try {
        await recorder.stop();
        const uri = recorder.uri;
        if (!uri) throw new Error('No recording');
        await ensureModel();
        const transcript = await transcribeAudio(uri);
        if (transcript) {
          // Keep the audio, not only the words. saveVoiceMemo returns null on
          // any failure, so a copy that cannot happen still saves the entry.
          const memo = await saveVoiceMemo(uri, { ms: recordedMs });
          addNote('voice', transcript, memo ?? undefined, rambleId);
          scrollRef.current?.scrollToEnd({ animated: true });
        }
      } catch {
        // swallow; capture should never hard-fail the screen
      } finally {
        setRecState('idle');
      }
      return;
    }
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) return;
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setRecState('recording');
    } catch {
      setRecState('idle');
    }
  };

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <BackLink onPress={() => router.back()} />
        <Text style={styles.title} numberOfLines={1}>
          {t('journal.rambleWord')}
        </Text>
        <View style={styles.headerActions}>
          {featureOn('vault') && vaultFileSupported ? (
            <Pressable onPress={vaultMenu} hitSlop={10} testID="ramble-vault">
              <Text style={styles.goalsBtn}>{t('journal.vault')}</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => setGoalsOpen(true)} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('journal.goals')} testID="ramble-goals">
            <GoalsIcon size={26} color={Palette.text} />
          </Pressable>
        </View>
      </View>

      {/* Eli, 2026-11-03: the top quarter was blank (the chip strip grew to fill it).
          Now: the word for this page in the person's language, and a line about
          letting the mind speak, crossfading like the Utilities motto. */}
      <View style={styles.rambleHead}>
        <RotatingMotto keys={RAMBLE_QUOTES} byKeys={RAMBLE_QUOTES_BY} style={styles.rambleQuote} />
        {/* Eli, 2026-11-04: Ramble is the title; the ramble's own name is a subheading, there once one is open. */}
        {currentRamble ? <Text style={styles.rambleName}>{title}</Text> : null}
      </View>

      {/* The pages: Main, every ramble, and a new one. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.stripScroll} contentContainerStyle={styles.strip} keyboardShouldPersistTaps="handled">
        <Pressable onPress={() => switchTo(null)} style={[styles.chip, rambleId === null && styles.chipOn]} hitSlop={4} testID="ramble-main">
          <Text style={[styles.chipText, rambleId === null && styles.chipTextOn]}>{t('journal.main')}</Text>
        </Pressable>
        {rambles.map((r) => (
          <Pressable
            key={r.id}
            onPress={() => switchTo(r.id)}
            onLongPress={() => confirmRemove(r.id, r.title)}
            style={[styles.chip, rambleId === r.id && styles.chipOn]}
            hitSlop={4}
            testID={`ramble-${r.id}`}>
            <Text style={[styles.chipText, rambleId === r.id && styles.chipTextOn]} numberOfLines={1}>
              {r.title}
            </Text>
          </Pressable>
        ))}
        <Pressable onPress={() => setNaming((v) => !v)} style={[styles.chip, styles.chipNew]} hitSlop={4} testID="ramble-new">
          <Text style={styles.chipText}>{`+ ${t('journal.newRamble')}`}</Text>
        </Pressable>
      </ScrollView>
      {naming ? (
        <View style={styles.nameRow}>
          <TextInput
            style={styles.nameInput}
            value={newName}
            onChangeText={setNewName}
            placeholder={t('journal.rambleName')}
            placeholderTextColor={Palette.textMuted}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={startRamble}
            testID="ramble-name"
          />
          <Pressable onPress={startRamble} style={styles.saveBtn} hitSlop={6} testID="ramble-start">
            <Text style={styles.saveText}>{t('journal.start')}</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.flex}>
        <ScrollView ref={scrollRef} contentContainerStyle={styles.entries}>
          {/* Yesterday stays behind this line until asked for. The opening is blank (Eli, 2026-10-31). */}
          {earlier.length > 0 ? (
            <Pressable onPress={() => setShowEarlier((v) => !v)} hitSlop={6} style={styles.earlierRow} testID="ramble-earlier">
              <Text style={styles.earlierText}>
                {showEarlier ? t('journal.hideEarlier') : t('journal.earlier').replace('{n}', String(earlier.length))}
              </Text>
            </Pressable>
          ) : null}
          {/* An open page, not an empty box: a line to start from. */}
          {shown.length === 0 ? (
            <View style={styles.blank}>
              <Text style={styles.blankTitle}>{t('journal.blankTitle')}</Text>
              <Text style={styles.blankSub}>{t('journal.blankSub')}</Text>
            </View>
          ) : null}
          {shown.map((e, i) => {
            const newDay = i === 0 || dayKey(shown[i - 1]!.at) !== dayKey(e.at);
            return (
              <View key={e.id}>
                {/* The day is said once, then its entries run down a thread. */}
                {newDay ? <Text style={styles.dayHead}>{dayKey(e.at) === today ? t('menu.today') : dayLabel(e.at)}</Text> : null}
                <View style={styles.entry}>
                  <View style={styles.thread}>
                    <View style={[styles.threadDot, e.kind === 'voice' && styles.threadDotVoice]} />
                    <View style={styles.threadLine} />
                  </View>
                  <View style={styles.entryBody}>
                    <Text style={styles.entryMeta}>
                      {timeLabel(e.at)}
                      {e.kind === 'voice' ? `, ${t('journal.voice')}` : ''}
                    </Text>
                    {/* An attachment's entry is its file row; the name is not said twice. */}
                    {e.attachments?.length && e.content === e.attachments[0]!.name ? null : <Text style={styles.entryText}>{e.content}</Text>}
                    {/* Entries recorded before 2026-08-30 have no audio to offer. */}
                    {e.audio ? <VoiceNotePlayer memo={e.audio} /> : null}
                    {/* A tap hands the file to the share sheet: Quick Look, Save to Files, send it on. */}
                    {(e.attachments ?? []).map((a) => (
                      <Pressable key={a.id} onPress={() => void Share.share({ url: a.uri, title: a.name }).catch(() => {})} style={styles.fileRow} hitSlop={4} accessibilityRole="button" testID={`ramble-file-${a.id}`}>
                        <Text style={styles.fileName} numberOfLines={1}>
                          {a.name}
                        </Text>
                        <Text style={styles.fileSize}>{formatBytes(a.size)}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              </View>
            );
          })}
        </ScrollView>

        {/* The 190 MB model arriving, rather than a spinner that says nothing. */}
        {modelPercent !== null && (
          <View style={styles.modelRow}>
            <Text style={styles.modelText}>
              {t('ai.modelDownloading').replace('{pct}', String(modelPercent))}
            </Text>
            <View style={styles.modelTrack}>
              <View style={[styles.modelFill, { width: `${modelPercent}%` }]} />
            </View>
          </View>
        )}

        <View ref={inputBarRef} onLayout={onBarLayout} style={styles.inputBar} collapsable={false}>
          <View style={[styles.composer, recState === 'recording' && styles.composerRec]}>
            <TextInput
              style={styles.input}
              value={input}
              onChangeText={setInput}
              placeholder={recState === 'recording' ? t('journal.listening') : t('journal.writePlaceholder')}
              placeholderTextColor={Palette.textMuted}
              editable={recState === 'idle'}
              multiline
            />
            <View style={styles.tools}>
              <Pressable onPress={toggleRecord} style={[styles.toolBtn, recState === 'recording' && styles.micRec]} hitSlop={6} accessibilityRole="button">
                {recState === 'transcribing' ? (
                  <ActivityIndicator color={Palette.text} size="small" />
                ) : (
                  <Text style={[styles.toolText, recState === 'recording' && styles.toolTextOn]}>{recState === 'recording' ? t('journal.stop') : t('journal.rec')}</Text>
                )}
              </Pressable>
              <Pressable onPress={() => void attach()} disabled={attaching || recState !== 'idle'} style={[styles.toolBtn, styles.toolRound]} hitSlop={6} accessibilityRole="button" accessibilityLabel={t('hour.attach')} testID="ramble-attach">
                {attaching ? <ActivityIndicator color={Palette.text} size="small" /> : <Text style={styles.attachPlus}>+</Text>}
              </Pressable>
              <View style={styles.flex} />
              {/* Save wakes up when there is something to save. */}
              <Pressable onPress={saveNote} disabled={!input.trim()} style={[styles.saveBtn, !input.trim() && styles.saveBtnOff]} hitSlop={6}>
                <Text style={[styles.saveText, !input.trim() && styles.saveTextOff]}>{t('common.save')}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </View>
      {/* The keyboard lift. A spacer beside the column, not inside it: a changed height or padding
          inside the flex container above was committed in JS yet never relaid out on React Native 0.88
          (simulator trace, 2026-11-03); a sibling that changes size relays the whole column. */}
      <View collapsable={false} style={{ height: lift }} />

      {/* Goals editor */}
      <Modal visible={goalsOpen} transparent animationType="slide" onRequestClose={() => setGoalsOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setGoalsOpen(false)}>
          <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
            <SheetHeader title={t('journal.yourGoals')} titleStyle={styles.sheetTitle} onClose={() => setGoalsOpen(false)} />
            <Text style={styles.sheetSub}>{t('journal.goalsSub')}</Text>
            {goals.length === 0 ? (
              <Text style={styles.placeholder}>{t('journal.noGoals')}</Text>
            ) : (
              goals.map((g) => (
                <View key={g.id} style={styles.goalRow}>
                  <Text style={styles.goalText}>{g.text}</Text>
                  <Pressable onPress={() => removeGoal(g.id)} hitSlop={8}>
                    <Text style={styles.goalRemove}>✕</Text>
                  </Pressable>
                </View>
              ))
            )}
            <View style={styles.addRow}>
              <TextInput
                style={styles.goalInput}
                value={newGoal}
                onChangeText={setNewGoal}
                placeholder={t('journal.goalPlaceholder')}
                placeholderTextColor={Palette.textMuted}
                onSubmitEditing={() => {
                  addGoal(newGoal);
                  setNewGoal('');
                }}
              />
              <Pressable
                style={styles.addBtn}
                onPress={() => {
                  addGoal(newGoal);
                  setNewGoal('');
                }}>
                <Text style={styles.addBtnText}>{t('common.add')}</Text>
              </Pressable>
            </View>
            {entries.length > 0 ? (
              <DangerLink
                onPress={() => {
                  clearRamble(rambleId);
                  setShowEarlier(false);
                }}
                style={styles.clearRow}
                label={t('journal.clearHistory').replace('{name}', title)}
              />
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  flex: { flex: 1 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
  },
  title: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.screenTitle, textAlign: 'center' },
  goalsBtn: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, width: 40, textAlign: 'right' },
  // A ScrollView grows by default; this one is a row of chips and must not.
  stripScroll: { flexGrow: 0, flexShrink: 0 },
  strip: { flexGrow: 0, paddingHorizontal: 16, paddingBottom: 8, gap: 8, flexDirection: 'row', alignItems: 'center' },
  rambleHead: { paddingTop: 6, paddingBottom: 10, alignItems: 'center' },
  rambleName: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 22, textAlign: 'center', paddingTop: 12 },
  rambleQuote: { paddingTop: 4, paddingBottom: 0, paddingHorizontal: 32 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: Radius.pill,
    backgroundColor: Palette.surface3,
    maxWidth: 160,
  },
  chipOn: { backgroundColor: Palette.greenDeep },
  chipNew: { backgroundColor: 'transparent', borderWidth: StyleSheet.hairlineWidth, borderColor: Palette.ink35 },
  chipText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  chipTextOn: { color: Palette.onAccent, fontFamily: Fonts.serifBold },
  nameRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  nameInput: {
    flex: 1,
    backgroundColor: Palette.surface3,
    borderRadius: Radius.card,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
  },
  // Eli, 2026-11-18: "in ramble you have to rework the ui so that it is more
  // pleasant". It was grey boxes with a date stamp on each and a toolbar of
  // four unrelated shapes. It reads as a page now: the day said once, the
  // entries down a thread in a larger hand, and one composer card with the
  // words on top and the tools beneath them.
  earlierRow: { alignSelf: 'center', paddingVertical: 6, paddingHorizontal: 14, borderRadius: Radius.pill, backgroundColor: Palette.ink08 },
  earlierText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  entries: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 18, flexGrow: 1 },
  placeholder: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, textAlign: 'center', marginTop: 24, lineHeight: 20 },
  blank: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 30, paddingTop: 16, paddingBottom: 40 },
  blankTitle: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 22, textAlign: 'center' },
  blankSub: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, textAlign: 'center', lineHeight: 21 },
  dayHead: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitleSm, marginTop: 14, marginBottom: 10 },
  entry: { flexDirection: 'row', gap: 12 },
  thread: { width: 12, alignItems: 'center' },
  threadDot: { width: 9, height: 9, borderRadius: 5, marginTop: 5, backgroundColor: Palette.ringDim },
  threadDotVoice: { backgroundColor: Palette.green },
  threadLine: { flex: 1, width: StyleSheet.hairlineWidth * 2, backgroundColor: Palette.ink15, marginTop: 4 },
  entryBody: { flex: 1, gap: 4, paddingBottom: 18 },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, backgroundColor: Palette.card },
  fileName: { flex: 1, fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  fileSize: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  attachPlus: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 22, lineHeight: 24 },
  entryMeta: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  entryText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 17, lineHeight: 26 },
  modelRow: { paddingHorizontal: 16, paddingBottom: 8, gap: 6 },
  modelText: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  modelTrack: { height: 3, borderRadius: Radius.card, backgroundColor: Palette.ink25, overflow: 'hidden' },
  modelFill: { height: '100%', backgroundColor: Palette.green },
  inputBar: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 10 },
  composer: { backgroundColor: Palette.card, borderRadius: 22, borderWidth: 1, borderColor: Palette.ink15, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 10, gap: 8 },
  composerRec: { borderColor: '#B23A3A' },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  toolBtn: { height: 38, minWidth: 58, paddingHorizontal: 14, borderRadius: 19, backgroundColor: Palette.ink08, alignItems: 'center', justifyContent: 'center' },
  toolRound: { minWidth: 38, width: 38, paddingHorizontal: 0 },
  toolText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  toolTextOn: { color: '#FFFFFF' },
  micRec: { backgroundColor: '#B23A3A' },
  input: { minHeight: 44, maxHeight: 140, color: Palette.text, fontFamily: Fonts.serif, fontSize: 17, lineHeight: 24, paddingTop: 4, paddingBottom: 4 },
  saveBtn: { backgroundColor: Palette.greenDeep, borderRadius: 19, height: 38, paddingHorizontal: 20, minWidth: 60, alignItems: 'center', justifyContent: 'center' },
  saveBtnOff: { backgroundColor: Palette.ink08 },
  saveText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
  saveTextOff: { color: Palette.textMuted },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: Palette.surface02, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24, paddingBottom: 36, gap: 10 },
  sheetTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22 },
  sheetSub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, marginBottom: 4 },
  goalRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12 },
  goalText: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  goalRemove: { color: Palette.textMuted, fontSize: Type.cardTitle, paddingLeft: 12 },
  addRow: { flexDirection: 'row', gap: 8, marginTop: 6 },
  goalInput: { flex: 1, backgroundColor: Palette.surface3, borderRadius: Radius.card, paddingHorizontal: 14, paddingVertical: 10, color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.body },
  addBtn: { backgroundColor: Palette.greenDeep, borderRadius: 16, paddingHorizontal: 16, justifyContent: 'center' },
  addBtnText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
  clearRow: { paddingVertical: 12, marginTop: 4 },
});
