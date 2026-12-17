import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { LogTouchSheet } from '@/components/outreach/LogTouchSheet';
import { BackLink } from '@/components/ui/BackLink';
import { StatusChip } from '@/components/outreach/StatusChip';
import { TextTemplateSheet } from '@/components/outreach/TextTemplateSheet';
import { useOutreachActions } from '@/components/outreach/useOutreachActions';
import {
  deriveStatus,
  FOLLOW_UP_KEY,
  FOLLOW_UP_OPTIONS,
  followUpDate,
  formatRelative,
  STATUS_KEY,
} from '@/services/outreachHelpers';
import { exportContactToPhone } from '@/services/contactExport';
import { noteHeading, notePreview, notesForContact } from '@/services/callNotes';
import { useCallNotes } from '@/state/CallNotesContext';
import { useLanguage } from '@/state/LanguageContext';
import { useOutreach } from '@/state/OutreachContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';
import type { TouchKind } from '@/types/outreach';

/**
 * Single contact: header with one-tap actions, next follow-up (creates a
 * Reminder via RemindersContext), and the timeline of logged touches.
 */

const KIND_GLYPH: Record<TouchKind, string> = {
  call: '✆',
  text: '💬',
  email: '✉',
  meet: '🤝',
};

export function ContactDetailView({
  contactId,
  onBack,
  onDeleted,
}: {
  contactId: string;
  onBack: () => void;
  onDeleted: () => void;
}) {
  const { contacts, logTouch, updateTouch, setFollowUp, clearFollowUp, deleteContact } =
    useOutreach();
  const { lang, t } = useLanguage();
  const router = useRouter();
  const callNotes = useCallNotes();
  const contact = contacts.find((c) => c.id === contactId);
  const notes = notesForContact(callNotes.notes, contactId);

  // touchId set = the call-return flow: the 'attempted' touch is already
  // logged and the sheet upgrades it; unset = the manual "Log touch" button.
  const [logSheet, setLogSheet] = useState<{ kind: TouchKind; touchId?: string } | null>(null);
  const [textOpen, setTextOpen] = useState(false);
  const actions = useOutreachActions((_contactId, touchId) =>
    setLogSheet({ kind: 'call', touchId }),
  );

  const exportToPhone = (c: NonNullable<typeof contact>) =>
    exportContactToPhone(c, {
      granted: t('outreach.exportDone'),
      denied: t('outreach.exportDenied'),
      done: t('outreach.exportDone'),
      failed: t('outreach.exportFailed'),
    });

  if (!contact) {
    return (
      <View style={styles.root}>
        <BackLink onPress={onBack} />
        <Text style={styles.empty}>{t('outreach.notFound')}</Text>
      </View>
    );
  }

  const confirmDelete = () =>
    Alert.alert(t('outreach.deleteContact'), t('common.deleteNameConfirm').replace('{name}', contact.name), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => {
          // The words outlive the person's record: their notes are unfiled, not deleted.
          callNotes.unfileContact(contact.id);
          deleteContact(contact.id);
          onDeleted();
        },
      },
    ]);

  const customEntries = Object.entries(contact.custom).filter(([, v]) => v);

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.list}>
        <BackLink onPress={onBack} />

        <View style={styles.headRow}>
          <Text style={styles.title}>{contact.name}</Text>
          <StatusChip status={deriveStatus(contact)} />
        </View>
        {!!contact.company && <Text style={styles.sub}>{contact.company}</Text>}
        {/* Each saved number dials directly — tap the one you want. */}
        {contact.phones.map((p) => (
          <Pressable key={p} onPress={() => actions.call(contact, p)} hitSlop={4}>
            <Text style={[styles.detailLine, styles.dialLine]}>{p}</Text>
          </Pressable>
        ))}
        {contact.emails.map((e) => (
          <Pressable key={e} onPress={() => actions.email(contact)} hitSlop={4}>
            <Text style={styles.detailLine}>{e}</Text>
          </Pressable>
        ))}
        {contact.tags.length > 0 && <Text style={styles.tags}>#{contact.tags.join('  #')}</Text>}
        {customEntries.length > 0 && (
          <View style={styles.customBox}>
            {customEntries.map(([k, v]) => (
              <Text key={k} style={styles.customLine}>
                <Text style={styles.customKey}>{k}: </Text>
                {v}
              </Text>
            ))}
          </View>
        )}

        <View style={styles.actionRow}>
          {contact.phones.length > 0 && (
            <>
              <Pressable style={styles.actionBtn} onPress={() => actions.call(contact)}>
                <Text style={styles.actionText}>{t('outreach.call')}</Text>
              </Pressable>
              <Pressable style={styles.actionBtn} onPress={() => setTextOpen(true)}>
                <Text style={styles.actionText}>{t('outreach.text')}</Text>
              </Pressable>
            </>
          )}
          {contact.emails.length > 0 && (
            <Pressable style={styles.actionBtn} onPress={() => actions.email(contact)}>
              <Text style={styles.actionText}>{t('outreach.mail')}</Text>
            </Pressable>
          )}
          <Pressable
            style={[styles.actionBtn, styles.logBtn]}
            onPress={() => setLogSheet({ kind: 'call' })}>
            <Text style={styles.actionText}>{t('lists.logTouch')}</Text>
          </Pressable>
          <Pressable style={styles.actionBtn} onPress={() => void exportToPhone(contact)}>
            <Text style={styles.actionText}>{t('outreach.exportPhone')}</Text>
          </Pressable>
        </View>

        <Text style={styles.sectionLabel}>{t('outreach.nextFollowUp')}</Text>
        {contact.nextFollowUpAt ? (
          <View style={styles.followRow}>
            <Text style={styles.followText}>
              {new Date(contact.nextFollowUpAt).toLocaleString()} (
              {formatRelative(contact.nextFollowUpAt, new Date(), lang)})
            </Text>
            <Pressable onPress={() => clearFollowUp(contact.id)} hitSlop={6}>
              <Text style={styles.clearText}>{t('common.clear')}</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.pillRow}>
            {FOLLOW_UP_OPTIONS.map((o) => (
              <Pressable
                key={o.key}
                style={styles.pill}
                onPress={() => setFollowUp(contact.id, followUpDate(o.key))}>
                <Text style={styles.pillText}>{t(FOLLOW_UP_KEY[o.key])}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <Text style={styles.followNote}>{t('outreach.followUpNote')}</Text>

        <View style={styles.notesHead}>
          <Text style={[styles.sectionLabel, styles.notesLabel]}>{t('notes.section')}</Text>
          <Pressable
            style={styles.pill}
            onPress={() => router.push({ pathname: '/call-notes', params: { contact: contact.id } })}
            testID="contact-new-note">
            <Text style={styles.pillText}>{t('notes.newForPerson')}</Text>
          </Pressable>
        </View>
        {notes.length === 0 && <Text style={styles.empty}>{t('notes.noneForPerson')}</Text>}
        {notes.map((n) => {
          const preview = notePreview(n);
          return (
            <Pressable
              key={n.id}
              style={styles.noteRow}
              onPress={() => router.push({ pathname: '/call-notes', params: { note: n.id } })}>
              <Text style={styles.touchHead} numberOfLines={1}>
                {noteHeading(n, t('notes.untitled'))}
                <Text style={styles.touchWhen}> · {formatRelative(n.startedAt, new Date(), lang)}</Text>
              </Text>
              {!!preview && (
                <Text style={styles.touchNote} numberOfLines={2}>
                  {preview}
                </Text>
              )}
            </Pressable>
          );
        })}

        <Text style={styles.sectionLabel}>{t('outreach.timeline')}</Text>
        {contact.touches.length === 0 && (
          <Text style={styles.empty}>{t('outreach.noTouchesLogged')}</Text>
        )}
        {contact.touches.map((touch) => (
          <View key={touch.id} style={styles.touchRow}>
            <Text style={styles.touchGlyph}>{KIND_GLYPH[touch.kind]}</Text>
            <View style={styles.touchBody}>
              <Text style={styles.touchHead}>
                {t(STATUS_KEY[touch.outcome])}
                <Text style={styles.touchWhen}> · {formatRelative(touch.at, new Date(), lang)}</Text>
              </Text>
              {!!touch.note && <Text style={styles.touchNote}>{touch.note}</Text>}
            </View>
          </View>
        ))}

        <Pressable style={styles.deleteRow} onPress={confirmDelete}>
          <Text style={styles.deleteText}>{t('outreach.deleteContact')}</Text>
        </Pressable>
      </ScrollView>

      <LogTouchSheet
        visible={!!logSheet}
        contactName={contact.name}
        initialKind={logSheet?.kind ?? 'call'}
        titleKey={logSheet?.touchId ? 'outreach.howDidItGo' : undefined}
        onSave={(touch) => {
          if (logSheet?.touchId) updateTouch(contact.id, logSheet.touchId, touch);
          else logTouch(contact.id, touch);
        }}
        onClose={() => setLogSheet(null)}
      />

      <TextTemplateSheet
        visible={textOpen}
        contact={contact}
        onSend={(body) => void actions.sendText(contact, { body })}
        onClose={() => setTextOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  list: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 120, gap: 6 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22, flexShrink: 1 },
  sub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  detailLine: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  dialLine: { color: Palette.text, fontFamily: Fonts.serifBold },
  tags: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption, marginTop: 2 },
  customBox: {
    backgroundColor: Palette.ink05,
    borderRadius: Radius.card,
    padding: 10,
    gap: 2,
    marginTop: 6,
  },
  customLine: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  customKey: { color: Palette.textMuted },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  actionBtn: {
    borderWidth: 1,
    borderColor: Palette.ink35,
    borderRadius: Radius.pill,
    paddingHorizontal: 16,
    paddingVertical: 7,
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
  logBtn: { borderColor: Palette.green },
  actionText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  sectionLabel: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: 9,
    letterSpacing: 1.5,
    marginTop: 18,
  },
  notesHead: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: 18 },
  notesLabel: { marginTop: 0 },
  noteRow: { backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: Radius.card, padding: 10, gap: 2 },
  followRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  followText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, flex: 1 },
  clearText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  pill: {
    borderRadius: Radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  pillText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  followNote: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, marginTop: 4 },
  touchRow: { flexDirection: 'row', gap: 10, backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12, marginTop: 6 },
  touchGlyph: { fontSize: 16, color: Palette.text, width: 24, textAlign: 'center' },
  touchBody: { flex: 1, gap: 2 },
  touchHead: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  touchWhen: { color: 'rgba(255,255,255,0.75)', fontSize: Type.caption },
  touchNote: { fontFamily: Fonts.serif, color: 'rgba(255,255,255,0.85)', fontSize: Type.caption },
  deleteRow: { alignItems: 'center', marginTop: 24 },
  deleteText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body },
  empty: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.body,
    fontStyle: 'italic',
    marginTop: 6,
  },
});
