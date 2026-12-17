import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { NoteEditor } from '@/components/notes/NoteEditor';
import { BackLink } from '@/components/ui/BackLink';
import { SIDEBAR_WIDTH, useLayout } from '@/components/useLayout';
import { newCallNoteId, noteHeading, notePreview, searchNotes, sortNotes, type CallNote } from '@/services/callNotes';
import { useCallNotes } from '@/state/CallNotesContext';
import { useLanguage } from '@/state/LanguageContext';
import { useOutreach } from '@/state/OutreachContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Call notes: the list, and the note being typed.
 *
 * With room for two panes (an iPad, or a wide enough window) the list sits on
 * the left and the editor on the right, and picking a note never leaves the
 * screen. On a phone — or an iPad window narrowed to one — it is the list OR
 * the editor, and Back returns to the list.
 *
 * `noteId` opens straight into a note; `newFor` starts a new one already filed
 * under that person (the contact page's "New note"); `startNew` starts a blank one.
 */

export interface NotesViewProps {
  noteId?: string;
  newFor?: string;
  startNew?: boolean;
  /** A way out, when this is shown as a modal rather than as a tab. */
  onClose?: () => void;
}

interface Open {
  id: string;
  startedAt: string;
  presetContactId?: string;
}

const fresh = (presetContactId?: string): Open => ({ id: newCallNoteId(), startedAt: new Date().toISOString(), ...(presetContactId ? { presetContactId } : {}) });

export function NotesView({ noteId, newFor, startNew, onClose }: NotesViewProps) {
  const { notes, ready } = useCallNotes();
  const { contacts } = useOutreach();
  const { lang, t } = useLanguage();
  const { regular } = useLayout();

  // Opened for one note in particular: on a phone, Back then leaves the screen
  // (back to the person's page) instead of dropping into a list nobody asked for.
  const direct = !!(noteId || newFor || startNew);
  const [open, setOpen] = useState<Open | null>(() =>
    noteId ? { id: noteId, startedAt: new Date().toISOString() } : newFor || startNew ? fresh(newFor) : null,
  );
  const [query, setQuery] = useState('');

  const nameOf = (id: string) => contacts.find((c) => c.id === id)?.name;
  const shown = useMemo(
    () => sortNotes(searchNotes(notes, query, (id) => contacts.find((c) => c.id === id)?.name)),
    [notes, query, contacts],
  );

  const select = (n: CallNote) => setOpen({ id: n.id, startedAt: n.startedAt });

  const list = (
    <View style={[styles.listPane, regular && styles.listPaneRegular]}>
      <View style={styles.listHead}>
        {onClose && !regular ? <BackLink onPress={onClose} label={t('common.done')} /> : <View />}
        <Pressable style={styles.newBtn} onPress={() => setOpen(fresh())} testID="notes-new">
          <Text style={styles.newText}>{t('notes.new')}</Text>
        </Pressable>
      </View>
      <Text style={styles.title}>{t('notes.title')}</Text>
      <TextInput
        style={styles.search}
        value={query}
        onChangeText={setQuery}
        placeholder={t('notes.search')}
        placeholderTextColor={Palette.textMuted}
        autoCorrect={false}
        clearButtonMode="while-editing"
        testID="notes-search"
      />
      <ScrollView contentContainerStyle={styles.rows} keyboardShouldPersistTaps="handled">
        {ready && notes.length === 0 ? <Text style={styles.empty}>{t('notes.empty')}</Text> : null}
        {ready && notes.length > 0 && shown.length === 0 ? <Text style={styles.empty}>{t('notes.noMatch')}</Text> : null}
        {shown.map((n) => {
          const person = n.contactId ? nameOf(n.contactId) : undefined;
          const when = new Date(n.startedAt).toLocaleString(lang, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
          const preview = notePreview(n);
          return (
            <Pressable
              key={n.id}
              style={[styles.row, open?.id === n.id && regular && styles.rowActive]}
              onPress={() => select(n)}
              testID={`note-row-${n.id}`}>
              <Text style={styles.rowHeading} numberOfLines={1}>
                {noteHeading(n, t('notes.untitled'))}
              </Text>
              <Text style={styles.rowMeta} numberOfLines={1}>
                {person ? `${person} · ${when}` : when}
              </Text>
              {preview ? (
                <Text style={styles.rowPreview} numberOfLines={2}>
                  {preview}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );

  const editor = open ? (
    <NoteEditor
      key={open.id}
      noteId={open.id}
      startedAt={open.startedAt}
      presetContactId={open.presetContactId}
      // Two panes: the list is right there, so no Back — only the modal's way out.
      onBack={regular ? onClose : direct && onClose ? onClose : () => setOpen(null)}
      backLabel={regular ? t('common.done') : direct && onClose ? undefined : t('notes.all')}
      onDeleted={() => (direct && onClose && !regular ? onClose() : setOpen(null))}
    />
  ) : null;

  if (regular) {
    return (
      <View style={styles.split}>
        {list}
        <View style={styles.detail}>
          {editor ?? (
            <View style={styles.placeholder}>
              {onClose ? <BackLink onPress={onClose} label={t('common.done')} style={styles.placeholderClose} /> : null}
              <Text style={styles.empty}>{t('notes.pickOne')}</Text>
            </View>
          )}
        </View>
      </View>
    );
  }

  return <View style={styles.root}>{editor ?? list}</View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  split: { flex: 1, flexDirection: 'row', backgroundColor: Palette.bg },
  listPane: { flex: 1, paddingHorizontal: 18, paddingTop: 8 },
  listPaneRegular: { flex: 0, width: SIDEBAR_WIDTH, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: Palette.hairline },
  detail: { flex: 1 },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 34 },
  newBtn: { backgroundColor: Palette.greenDeep, borderRadius: Radius.pill, paddingHorizontal: 16, paddingVertical: 7 },
  newText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22, marginTop: 8 },
  search: {
    fontFamily: Fonts.serif,
    color: Palette.text,
    fontSize: Type.body,
    backgroundColor: Palette.surface1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 9,
    marginTop: 10,
  },
  rows: { paddingTop: 10, paddingBottom: 120, gap: 8 },
  row: { backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: Radius.card, padding: 12, gap: 3 },
  rowActive: { borderWidth: 1, borderColor: Palette.green },
  rowHeading: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  rowMeta: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  rowPreview: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  empty: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, marginTop: 24, textAlign: 'center' },
  placeholder: { flex: 1, paddingHorizontal: 18, paddingTop: 8 },
  placeholderClose: { alignSelf: 'flex-start' },
});
