import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { BackLink } from '@/components/ui/BackLink';
import { useDraft } from '@/components/useDraft';
import { MAX_NOTE_CHARS, MAX_TITLE_CHARS, type CallNote } from '@/services/callNotes';
import { useCallNotes } from '@/state/CallNotesContext';
import { useLanguage } from '@/state/LanguageContext';
import { useOutreach } from '@/state/OutreachContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * One call note, being typed.
 *
 * The note does not exist in the store until something is typed into it: the
 * id and start time are minted by the caller, and the first commit creates the
 * record. Opening the editor and closing it again leaves nothing behind.
 *
 * The caller renders this with `key={noteId}`, so each note gets its own
 * instance and moving to another note commits the one being left.
 *
 * Both fields type into a draft (useDraft) and commit after a pause, on blur,
 * when the app leaves the foreground, and when the editor moves to another
 * note. The line under the title says which of those states the note is in —
 * a call is the wrong moment to wonder whether the words were kept.
 */

export interface NoteEditorProps {
  noteId: string;
  /** When the note began; used only if this is its first save. */
  startedAt: string;
  /** The person to file a brand-new note under (opened from their page). */
  presetContactId?: string;
  /** Shown top-left on a phone, where the editor replaces the list. */
  onBack?: () => void;
  backLabel?: string;
  /** Called after the note was deleted. */
  onDeleted: () => void;
}

const MAX_MATCHES = 8;

export function NoteEditor({ noteId, startedAt, presetContactId, onBack, backLabel, onDeleted }: NoteEditorProps) {
  const { notes, saveNote, deleteNote, dataFrozen } = useCallNotes();
  const outreach = useOutreach();
  const { lang, t } = useLanguage();

  const note: CallNote | undefined = notes.find((n) => n.id === noteId);

  // The person a not-yet-saved note will be filed under with its first words.
  const [pendingContact, setPendingContact] = useState<string | undefined>(presetContactId);
  const contactId = note ? note.contactId : pendingContact;
  const contact = contactId ? outreach.contacts.find((c) => c.id === contactId) : undefined;

  // Read through refs inside the commits: a commit may fire from a timer or an
  // unmount, long after the render that created it.
  const existsRef = useRef(!!note);
  const pendingRef = useRef(pendingContact);
  useEffect(() => {
    existsRef.current = !!note;
    pendingRef.current = pendingContact;
  });
  const firstSave = () => (!existsRef.current && pendingRef.current ? { contactId: pendingRef.current } : {});

  const title = useDraft(note?.title ?? '', (v) => saveNote(noteId, { title: v, ...firstSave() }, startedAt));
  const body = useDraft(note?.body ?? '', (v) => saveNote(noteId, { body: v, ...firstSave() }, startedAt));

  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = q
      ? outreach.contacts.filter((c) => `${c.name} ${c.company ?? ''}`.toLowerCase().includes(q))
      : [...outreach.contacts].sort((a, b) => (a.touches[0]?.at ?? a.createdAt) < (b.touches[0]?.at ?? b.createdAt) ? 1 : -1);
    return pool.slice(0, MAX_MATCHES);
  }, [outreach.contacts, query]);
  const exact = outreach.contacts.some((c) => c.name.trim().toLowerCase() === query.trim().toLowerCase());

  const file = (id: string | null) => {
    if (note) saveNote(noteId, { contactId: id });
    else setPendingContact(id ?? undefined);
    setPicking(false);
    setQuery('');
  };

  const createPerson = () => {
    const name = query.trim();
    if (!name) return;
    const listName = t('notes.prospectList');
    const list = outreach.lists.find((l) => l.name.trim().toLowerCase() === listName.toLowerCase()) ?? outreach.addList(listName);
    const created = outreach.addContact(list.id, { name, phones: [], emails: [], tags: [], custom: {} });
    file(created.id);
  };

  const confirmDelete = () =>
    Alert.alert(t('notes.delete'), t('notes.deleteConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => {
          deleteNote(noteId);
          onDeleted();
        },
      },
    ]);

  const when = new Date(note?.startedAt ?? startedAt).toLocaleString(lang, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const status = dataFrozen
    ? t('notes.frozen')
    : title.dirty || body.dirty
      ? t('notes.saving')
      : note
        ? t('notes.saved')
        : t('notes.notSavedYet');

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.head}>
        {onBack ? (
          <BackLink
            onPress={() => {
              title.flush();
              body.flush();
              onBack();
            }}
            label={backLabel}
          />
        ) : (
          <View />
        )}
        {note ? (
          <Pressable onPress={confirmDelete} hitSlop={8} accessibilityRole="button" testID="note-delete">
            <Text style={styles.deleteText}>{t('notes.delete')}</Text>
          </Pressable>
        ) : null}
      </View>

      <TextInput
        style={styles.title}
        value={title.value}
        onChangeText={title.setValue}
        onBlur={title.flush}
        placeholder={t('notes.titlePlaceholder')}
        placeholderTextColor={Palette.textMuted}
        maxLength={MAX_TITLE_CHARS}
        returnKeyType="next"
        testID="note-title"
      />

      <View style={styles.metaRow}>
        <Pressable style={[styles.personChip, contact && styles.personChipSet]} onPress={() => setPicking((p) => !p)} testID="note-person">
          <Text style={styles.personText} numberOfLines={1}>
            {contact ? `${contact.name}${contact.company ? ` · ${contact.company}` : ''}` : t('notes.pickPerson')}
          </Text>
        </Pressable>
        <Text style={styles.when}>{when}</Text>
      </View>
      <Text style={[styles.status, dataFrozen && styles.statusBad]} testID="note-status">
        {status}
      </Text>

      {picking ? (
        <View style={styles.picker}>
          <TextInput
            style={styles.pickerInput}
            value={query}
            onChangeText={setQuery}
            placeholder={t('notes.findPerson')}
            placeholderTextColor={Palette.textMuted}
            autoFocus
            autoCorrect={false}
            testID="note-person-search"
          />
          <ScrollView style={styles.pickerList} keyboardShouldPersistTaps="handled">
            {matches.map((c) => (
              <Pressable key={c.id} style={styles.pickerRow} onPress={() => file(c.id)}>
                <Text style={styles.pickerName}>{c.name}</Text>
                {c.company ? <Text style={styles.pickerSub}>{c.company}</Text> : null}
              </Pressable>
            ))}
            {query.trim() && !exact ? (
              <Pressable style={styles.pickerRow} onPress={createPerson} testID="note-person-create">
                <Text style={styles.pickerName}>{t('notes.createPerson').replace('{name}', query.trim())}</Text>
              </Pressable>
            ) : null}
            {contactId ? (
              <Pressable style={styles.pickerRow} onPress={() => file(null)}>
                <Text style={styles.pickerSub}>{t('notes.unfile')}</Text>
              </Pressable>
            ) : null}
          </ScrollView>
        </View>
      ) : null}

      <TextInput
        style={styles.body}
        value={body.value}
        onChangeText={body.setValue}
        onBlur={body.flush}
        placeholder={t('notes.bodyPlaceholder')}
        placeholderTextColor={Palette.textMuted}
        multiline
        textAlignVertical="top"
        maxLength={MAX_NOTE_CHARS}
        scrollEnabled
        testID="note-body"
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 18, paddingTop: 8 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 30 },
  deleteText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22, paddingVertical: 8 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  personChip: {
    flexShrink: 1,
    borderWidth: 1,
    borderColor: Palette.ink35,
    borderRadius: Radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  personChipSet: { borderColor: Palette.green },
  personText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  when: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  status: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, marginTop: 6 },
  statusBad: { color: Palette.danger },
  picker: { marginTop: 8, backgroundColor: Palette.surface1, borderRadius: Radius.card, padding: 10, maxHeight: 280 },
  pickerInput: {
    fontFamily: Fonts.serif,
    color: Palette.text,
    fontSize: Type.body,
    backgroundColor: Palette.surface2,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  pickerList: { marginTop: 6 },
  pickerRow: { paddingVertical: 9, paddingHorizontal: 4 },
  pickerName: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  pickerSub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  body: {
    flex: 1,
    fontFamily: Fonts.serif,
    color: Palette.text,
    fontSize: 17,
    lineHeight: 25,
    marginTop: 10,
    paddingBottom: 24,
  },
});
