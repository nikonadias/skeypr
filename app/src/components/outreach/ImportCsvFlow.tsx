import * as DocumentPicker from 'expo-document-picker';
import { getInfoAsync, readAsStringAsync } from 'expo-file-system/legacy';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Pressable } from '@/components/ui/Press';

import {
  FIELD_TARGETS,
  planCsvImport,
  type ColumnMapping,
  type CsvImportPlan,
  type FieldTarget,
} from '@/services/csvImport';
import {
  base64ToBytes,
  detectType,
  docxToCsvPlan,
  extractDocx,
} from '@/services/docImport';
import { useLanguage } from '@/state/LanguageContext';
import { useOutreach } from '@/state/OutreachContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';
import { BackLink } from '@/components/ui/BackLink';

/**
 * Contact import flow: paste CSV, or pick a file (CSV / Word / PDF / photo)
 * via expo-document-picker → column mapper (tabular) or cloud-AI structurer
 * (visual/free-form, consent-gated) → preview → import. Only user-provided
 * data enters here; the device address book is never read.
 *
 * On-device vs cloud (ARCHITECTURE.md §2.4): CSV and .docx are parsed fully
 * on-device. PDF and photos — and the free-form-text fallback for a .docx with
 * no table — are analyzed by the user's configured Gemini model through
 * cloudCompleteJSON, which enforces the thirdPartyModels consent + metering
 * (gateCloudCall). The notice step below makes the hand-off explicit.
 */

const TARGET_LABEL: Record<FieldTarget, string> = {
  name: 'Name',
  firstName: 'First name',
  lastName: 'Last name',
  phone: 'Phone',
  email: 'Email',
  company: 'Company',
  tags: 'Tags',
  custom: 'Custom field',
  skip: 'Skip',
};

const PICKER_TYPES = [
  'text/csv',
  'text/comma-separated-values',
  'text/tab-separated-values',
  'text/plain',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/*',
];

/** Import cap. Anything larger is a spreadsheet export gone wrong, not a contact list. */
const MAX_INLINE_FILE_BYTES = 20 * 1024 * 1024;

type Step = 'paste' | 'map' | 'preview';

export function ImportCsvFlow({
  targetListId,
  onDone,
  onCancel,
}: {
  /** Import into this list; when undefined a new list is created. */
  targetListId?: string;
  onDone: (result: { listId: string; added: number; skipped: number }) => void;
  onCancel: () => void;
}) {
  const { t } = useLanguage();
  const { lists, addList, importContacts, existingDedupeKeys } = useOutreach();
  const targetList = lists.find((l) => l.id === targetListId);

  const [step, setStep] = useState<Step>('paste');
  const [raw, setRaw] = useState('');
  const [listName, setListName] = useState('');
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<CsvImportPlan | null>(null);

  const rebuildPlan = (text: string, mapping?: ColumnMapping[]) => {
    const next = planCsvImport(text, mapping, existingDedupeKeys());
    setPlan(next);
    return next;
  };

  const parse = async () => {
    let text = raw.trim();
    if (!text) return;
    setBusy(true);
    try {
      // Paste-a-path support: a lone file:// URI is read from disk.
      if (/^file:\/\/\S+$/.test(text) && text.indexOf('\n') === -1) {
        try {
          text = await readAsStringAsync(text);
        } catch {
          Alert.alert('Could not read file', 'Paste the CSV contents directly instead.');
          return;
        }
      }
      const next = rebuildPlan(text);
      if (!next || next.dataRows.length === 0) {
        Alert.alert('Nothing to import', 'Need a header row plus at least one data row.');
        return;
      }
      setRaw(text);
      setStep('map');
    } finally {
      setBusy(false);
    }
  };


  const pickFile = async () => {
    if (busy) return;
    const res = await DocumentPicker.getDocumentAsync({
      type: PICKER_TYPES,
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (res.canceled || res.assets.length === 0) return;
    const asset = res.assets[0];
    const kind = detectType(asset.uri, asset.mimeType);

    if (kind === 'unknown') {
      Alert.alert('Unsupported file', 'Pick a CSV, Word (.docx), PDF, or an image of a list.');
      return;
    }
    // Some document providers omit `size` — fall back to the filesystem so a
    // huge file is never fully read into a base64 string before the check.
    let size = typeof asset.size === 'number' ? asset.size : undefined;
    if (size === undefined) {
      try {
        const info = await getInfoAsync(asset.uri);
        if (info.exists && typeof info.size === 'number') size = info.size;
      } catch {
        // unknown size — the cap below simply does not fire
      }
    }
    if (typeof size === 'number' && size > MAX_INLINE_FILE_BYTES) {
      Alert.alert(
        'File too large',
        'Files over 20 MB can’t be imported.',
      );
      return;
    }

    setBusy(true);
    try {
      if (kind === 'csv') {
        // Fully on-device: straight into the existing CSV pipeline.
        const text = await readAsStringAsync(asset.uri);
        const next = rebuildPlan(text);
        if (!next || next.dataRows.length === 0) {
          Alert.alert('Nothing to import', 'Need a header row plus at least one data row.');
          return;
        }
        setRaw(text);
        setStep('map');
        return;
      }

      const base64 = await readAsStringAsync(asset.uri, { encoding: 'base64' });

      if (kind === 'docx') {
        // Fully on-device: unzip → document.xml → text/table.
        const extract = extractDocx(base64ToBytes(base64));
        const tabular = docxToCsvPlan(extract, existingDedupeKeys());
        if (tabular) {
          setRaw(tabular.csvText); // the column mapper re-plans from this text
          setPlan(tabular.plan);
          setStep('map');
          return;
        }
        Alert.alert(
          'No table found',
          'This Word document has no contact table. Save it as a CSV and import that instead.',
        );
        return;
      }

      // PDF / photo needed a cloud vision model to read; v1 sends nothing to one.
      Alert.alert(
        'Unsupported file',
        'Import contacts from a CSV, or from a Word document containing a table.',
      );
    } catch (err) {
      Alert.alert('Could not read file', err instanceof Error ? err.message : 'Try a different file.');
    } finally {
      setBusy(false);
    }
  };


  const goBack = () => {
    if (step === 'paste') {
      onCancel();
      return;
    }
    if (step === 'preview') {
      // LLM-extracted plans have no columns to map — skip back past the mapper.
      setStep(plan && plan.mapping.length > 0 ? 'map' : 'paste');
      return;
    }
    setStep('paste');
  };

  const cycleTarget = (index: number) => {
    if (!plan) return;
    const mapping = plan.mapping.map((m, i) => {
      if (i !== index) return m;
      const at = FIELD_TARGETS.indexOf(m.target);
      return { ...m, target: FIELD_TARGETS[(at + 1) % FIELD_TARGETS.length] };
    });
    rebuildPlan(raw, mapping);
  };

  const runImport = () => {
    if (!plan || plan.contacts.length === 0) return;
    const list = targetList ?? addList(listName.trim() || 'Imported contacts');
    const { added, skipped } = importContacts(list.id, plan.contacts);
    onDone({ listId: list.id, added, skipped: skipped + plan.skippedDuplicates });
  };

  return (
    <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
      <BackLink onPress={goBack} label={step === 'paste' ? t('lists.title') : undefined} />
      <Text style={styles.title}>Import contacts</Text>

      {step === 'paste' && (
        <>
          <Text style={styles.sub}>
            Paste CSV text below (first row = column headers), or import a file. Your own exported
            data only — Skeypr never reads the phone&apos;s contacts.
          </Text>
          {!targetList && (
            <TextInput
              style={styles.input}
              placeholder={t('outreach.newListHint')}
              placeholderTextColor={Palette.textMuted}
              value={listName}
              onChangeText={setListName}
            />
          )}
          {targetList && <Text style={styles.sub}>Into list: {targetList.name}</Text>}
          <Pressable style={styles.secondaryBtn} onPress={pickFile} disabled={busy}>
            {busy && !raw.trim() ? (
              <ActivityIndicator color={Palette.text} />
            ) : (
              <>
                <Text style={styles.secondaryText}>Import a file…</Text>
                <Text style={styles.secondaryHint}>CSV · Word · PDF · photo of a list</Text>
              </>
            )}
          </Pressable>
          <TextInput
            style={[styles.input, styles.csvInput]}
            placeholder={'name,phone,email\nAda Lovelace,+1 415 555 0100,ada@example.com'}
            placeholderTextColor={Palette.textMuted}
            value={raw}
            onChangeText={setRaw}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Pressable
            style={[styles.primaryBtn, !raw.trim() && styles.btnOff]}
            onPress={parse}
            disabled={!raw.trim() || busy}>
            {busy && !!raw.trim() ? (
              <ActivityIndicator color={Palette.text} />
            ) : (
              <Text style={styles.primaryText}>Next: map columns</Text>
            )}
          </Pressable>
        </>
      )}

      {step === 'map' && plan && (
        <>
          <Text style={styles.sub}>Tap a column to change where it imports to.</Text>
          {plan.mapping.map((m, i) => (
            <Pressable key={`${m.header}_${i}`} style={styles.mapRow} onPress={() => cycleTarget(i)}>
              <Text style={styles.mapHeader} numberOfLines={1}>
                {m.header || `Column ${i + 1}`}
              </Text>
              <Text style={styles.mapArrow}>·</Text>
              <Text style={[styles.mapTarget, m.target === 'skip' && styles.mapTargetSkip]}>
                {TARGET_LABEL[m.target]}
              </Text>
            </Pressable>
          ))}
          {/* Zero contacts with a correct-looking mapping is the confusing
              case: every row was already in your lists. Say so here — the
              duplicate count used to live only on the preview step, which is
              unreachable at zero because the button below is disabled. */}
          {plan.contacts.length === 0 && (
            <Text style={styles.mapEmptyNote}>
              {plan.skippedDuplicates > 0
                ? `All ${plan.skippedDuplicates} contact${plan.skippedDuplicates === 1 ? '' : 's'} in this file ${plan.skippedDuplicates === 1 ? 'is' : 'are'} already in your lists, matched by phone or email.`
                : plan.mapping.every((m) => m.target !== 'phone' && m.target !== 'email' && m.target !== 'name')
                  ? 'No column is mapped to Name, Phone, or Email yet. Tap a column above to change where it imports to.'
                  : 'No rows had a name, phone, or email to import.'}
            </Text>
          )}
          {plan.contacts.length > 0 && plan.skippedDuplicates > 0 && (
            <Text style={styles.mapEmptyNote}>
              {plan.skippedDuplicates} already in your lists and will be skipped.
            </Text>
          )}
          <Pressable
            style={[styles.primaryBtn, plan.contacts.length === 0 && styles.btnOff]}
            onPress={() => setStep('preview')}
            disabled={plan.contacts.length === 0}>
            <Text style={styles.primaryText}>Preview {plan.contacts.length} contacts</Text>
          </Pressable>
        </>
      )}

      {step === 'preview' && plan && (
        <>
          <Text style={styles.sub}>
            {plan.contacts.length} new contact{plan.contacts.length === 1 ? '' : 's'}
            {plan.skippedDuplicates > 0
              ? ` · ${plan.skippedDuplicates} duplicate${plan.skippedDuplicates === 1 ? '' : 's'} skipped`
              : ''}
          </Text>
          {plan.contacts.slice(0, 8).map((c, i) => (
            <View key={i} style={styles.previewRow}>
              <Text style={styles.previewName}>{c.name}</Text>
              <Text style={styles.previewMeta} numberOfLines={1}>
                {[c.company, c.phones[0], c.emails[0]].filter(Boolean).join(', ')}
              </Text>
            </View>
          ))}
          {plan.contacts.length > 8 && (
            <Text style={styles.moreNote}>…and {plan.contacts.length - 8} more</Text>
          )}
          <Pressable style={styles.primaryBtn} onPress={runImport}>
            <Text style={styles.primaryText}>
              Import into {targetList ? targetList.name : listName.trim() || 'new list'}
            </Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  list: { paddingTop: 12, paddingHorizontal: 18, gap: 12, paddingBottom: 120 },
  back: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 20 },
  sub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  input: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
  },
  csvInput: { minHeight: 160, textAlignVertical: 'top' },
  primaryBtn: {
    backgroundColor: Palette.greenDeep,
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 4,
  },
  btnOff: { backgroundColor: Palette.surface3, opacity: 0.7 },
  primaryText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
  secondaryBtn: {
    backgroundColor: Palette.card,
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: 'center',
    gap: 2,
  },
  secondaryText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  secondaryHint: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  noticeCard: {
    backgroundColor: Palette.card,
    borderRadius: Radius.card,
    padding: 14,
    gap: 8,
    borderWidth: 1,
    borderColor: 'rgba(0,128,0,0.5)',
  },
  noticeTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  noticeBody: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  noticeError: { fontFamily: Fonts.serif, color: '#d9822b', fontSize: Type.body },
  mapRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: Palette.card,
    borderRadius: Radius.card,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  mapHeader: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  mapArrow: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body },
  mapTarget: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  mapTargetSkip: { color: Palette.textMuted },
  previewRow: {
    backgroundColor: Palette.ink05,
    borderRadius: Radius.card,
    padding: 12,
    gap: 2,
  },
  previewName: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  previewMeta: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  moreNote: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.caption,
    fontStyle: 'italic',
    textAlign: 'center',
  },
  mapEmptyNote: {
    fontFamily: Fonts.serif,
    color: Palette.textDim,
    fontSize: Type.caption,
    textAlign: 'center',
    lineHeight: 17,
    marginTop: 4,
    marginBottom: 8,
  },
});
