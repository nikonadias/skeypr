import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ImportCsvFlow } from '@/components/outreach/ImportCsvFlow';
import { BackLink } from '@/components/ui/BackLink';
import { Notice } from '@/components/ui/Notice';
import { GhostButton, PrimaryButton } from '@/components/ui/Buttons';
import { ContactDetailView } from '@/screens/ContactDetailView';
import { ListDetailView } from '@/screens/ListDetailView';
import { pickContactsFromDevice } from '@/services/contactImport';
import { formatRelative } from '@/services/outreachHelpers';
import { UserString } from '@/state/UserTextContext';
import { useLanguage } from '@/state/LanguageContext';
import { useOutreach } from '@/state/OutreachContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Lists & Outreach (CRM-lite) — route `skeyprapp://lists` (ARCHITECTURE.md
 * §2.1). Uses the root layout's single OutreachProvider and navigates
 * between the list index, CSV import flow, list detail, and contact detail
 * with internal state (same pattern as SettingsView sections). Data is
 * user-imported only: CSV, hand-entry, or the iOS system contact picker —
 * which hands over just the person the user selects. The address book itself
 * is never enumerated (see services/contactImport.ts).
 */

type Nav =
  | { view: 'index' }
  | { view: 'import'; listId?: string }
  | { view: 'list'; listId: string }
  | { view: 'contact'; contactId: string; listId: string };

function ListsIndex({ onNavigate }: { onNavigate: (nav: Nav) => void }) {
  const { lists, contacts, ready, addList } = useOutreach();
  const { lang, t } = useLanguage();
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');

  const submitNew = () => {
    const name = newName.trim();
    if (!name) return;
    const list = addList(name);
    setNewName('');
    setAdding(false);
    onNavigate({ view: 'list', listId: list.id });
  };

  return (
    <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>{t('lists.title')}</Text>
      <Text style={styles.sub}>{t('lists.sub')}</Text>

      {ready && lists.length === 0 && (
        <Text style={styles.empty}>{t('lists.empty')}</Text>
      )}

      {lists.map((l) => {
        const members = contacts.filter((c) => c.listId === l.id);
        const lastAt = members
          .flatMap((c) => c.touches.map((t) => t.at))
          .sort()
          .pop();
        return (
          <Pressable
            key={l.id}
            style={styles.card}
            onPress={() => onNavigate({ view: 'list', listId: l.id })}>
            <Text style={styles.cardName}><UserString text={l.name} /></Text>
            <Text style={styles.cardMeta}>
              {members.length} {t(members.length === 1 ? 'outreach.contactOne' : 'outreach.contactMany')}
              {lastAt
                ? ` · ${t('outreach.lastTouchLower').replace('{rel}', formatRelative(lastAt, new Date(), lang))}`
                : ''}
            </Text>
          </Pressable>
        );
      })}

      {adding ? (
        <View style={styles.addBox}>
          <TextInput
            style={styles.input}
            placeholder={t('lists.namePlaceholder')}
            placeholderTextColor={Palette.textMuted}
            value={newName}
            onChangeText={setNewName}
            autoFocus
            onSubmitEditing={submitNew}
          />
          <View style={styles.addBtnRow}>
            <PrimaryButton style={styles.addBtn} disabled={!newName.trim()} onPress={submitNew} label={t('common.create')} />
            <GhostButton style={styles.cancelBtn} onPress={() => setAdding(false)} label={t('common.cancel')} />
          </View>
        </View>
      ) : (
        <PrimaryButton style={styles.addRow} onPress={() => setAdding(true)} label={`+ ${t('lists.newList')}`} />
      )}

      <Pressable style={styles.importRow} onPress={() => onNavigate({ view: 'import' })}>
        <Text style={styles.importText}>{t('lists.importContacts')}</Text>
      </Pressable>
      {/* What was typed on calls with these people — every note, across lists. */}
      <Pressable style={styles.importRow} onPress={() => router.push('/call-notes')} testID="lists-call-notes">
        <Text style={styles.importText}>{t('notes.title')}</Text>
      </Pressable>
    </ScrollView>
  );
}

function ListsShell() {
  const { t } = useLanguage();
  const { importContacts, dataFrozen } = useOutreach();
  const [nav, setNav] = useState<Nav>({ view: 'index' });

  /** Shared "n added, m skipped" summary for both import paths. */
  const summarize = (added: number, skipped: number) => {
    const addedPart = t(added === 1 ? 'lists.addedOne' : 'lists.addedMany').replace('{n}', String(added));
    const skippedPart =
      skipped > 0
        ? `, ${t(skipped === 1 ? 'lists.skippedOne' : 'lists.skippedMany').replace('{n}', String(skipped))}`
        : '';
    return `${addedPart}${skippedPart}.`;
  };

  const importFromPhone = async (listId: string) => {
    const picked = await pickContactsFromDevice();
    // Backing out without choosing anyone is a decision, not a failure — say
    // nothing rather than greeting a deliberate cancel with an alert.
    if (picked.length === 0) return;
    const { added, skipped } = importContacts(listId, picked);
    Alert.alert(t('lists.importComplete'), summarize(added, skipped));
  };

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      {/* The store froze to protect unreadable data. Without this the user just
          sees an empty list and concludes their contacts are gone. */}
      {dataFrozen ? (
        <View style={styles.frozen}>
          <Notice tone="warn" title={t('outreach.frozenTitle')} body={t('outreach.frozenBody')} />
        </View>
      ) : null}
      {nav.view === 'index' && <ListsIndex onNavigate={setNav} />}
      {nav.view === 'import' && (
        <ImportCsvFlow
          targetListId={nav.listId}
          onCancel={() =>
            setNav(nav.listId ? { view: 'list', listId: nav.listId } : { view: 'index' })
          }
          onDone={({ listId, added, skipped }) => {
            setNav({ view: 'list', listId });
            Alert.alert(t('lists.importComplete'), summarize(added, skipped));
          }}
        />
      )}
      {nav.view === 'list' && (
        <ListDetailView
          listId={nav.listId}
          onBack={() => setNav({ view: 'index' })}
          onImport={() => setNav({ view: 'import', listId: nav.listId })}
          onImportPhone={() => {
            void importFromPhone(nav.listId);
          }}
          onOpenContact={(contactId) =>
            setNav({ view: 'contact', contactId, listId: nav.listId })
          }
        />
      )}
      {nav.view === 'contact' && (
        <ContactDetailView
          contactId={nav.contactId}
          onBack={() => setNav({ view: 'list', listId: nav.listId })}
          onDeleted={() => setNav({ view: 'list', listId: nav.listId })}
        />
      )}

      <BackLink float onPress={() => router.back()} label={t('common.done')} />
    </SafeAreaView>
  );
}

export default function ListsRoute() {
  // OutreachProvider is mounted ONCE in the root layout — a second per-route
  // instance would mirror a stale copy of the whole contact store back to
  // AsyncStorage and silently erase touches written elsewhere.
  return <ListsShell />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  frozen: { paddingHorizontal: 18, paddingTop: 12 },
  list: { paddingTop: 12, paddingHorizontal: 18, gap: 12, paddingBottom: 120 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22, marginTop: 56 },
  sub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  empty: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.body,
    fontStyle: 'italic',
    textAlign: 'center',
    marginTop: 12,
  },
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 14, gap: 4 },
  cardName: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.cardTitle },
  cardMeta: { fontFamily: Fonts.serif, color: 'rgba(255,255,255,0.75)', fontSize: Type.caption },
  addRow: { marginTop: 4 },
  addBox: { gap: 10 },
  input: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.cardTitle,
  },
  addBtnRow: { flexDirection: 'row', gap: 10 },
  addBtn: { flex: 1, paddingVertical: 12 },
  cancelBtn: { paddingVertical: 12, paddingHorizontal: 18 },
  importRow: { alignItems: 'center', paddingVertical: 6 },
  importText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  close: { position: 'absolute', top: 14, right: 20 },
});
