import { BackLink } from '@/components/ui/BackLink';
import { Notice } from '@/components/ui/Notice';
import { useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { AddContactSheet } from '@/components/outreach/AddContactSheet';
import { LogTouchSheet } from '@/components/outreach/LogTouchSheet';
import { StatusChip } from '@/components/outreach/StatusChip';
import { TextTemplateSheet } from '@/components/outreach/TextTemplateSheet';
import { useOutreachActions } from '@/components/outreach/useOutreachActions';
import { deriveStatus, formatRelative, lastTouch } from '@/services/outreachHelpers';
import { useUserText } from '@/state/UserTextContext';
import { useLanguage } from '@/state/LanguageContext';
import { useOutreach } from '@/state/OutreachContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';
import type { OutreachContact, TouchKind } from '@/types/outreach';

/**
 * One contact list: rows with status chip, last touch, and one-tap
 * call/text/email (per-contact only — no bulk select, App Store compliance).
 * Returning to the foreground after a `tel:` launch opens the log-outcome
 * sheet for that contact.
 */
export function ListDetailView({
  listId,
  onOpenContact,
  onImport,
  onImportPhone,
  onBack,
}: {
  listId: string;
  onOpenContact: (contactId: string) => void;
  onImport: () => void;
  onImportPhone: () => void;
  onBack: () => void;
}) {
  const { lists, contacts, addContact, updateTouch, deleteList, dataFrozen } = useOutreach();
  const { lang, t } = useLanguage();
  const { tx } = useUserText();
  const list = lists.find((l) => l.id === listId);
  const rows = contacts.filter((c) => c.listId === listId);

  // The tel:-return flow: the 'attempted' touch is already auto-logged; the
  // sheet upgrades that entry (updateTouch) rather than appending a new one.
  const [logFor, setLogFor] = useState<{ contactId: string; touchId: string; kind: TouchKind } | null>(null);
  const [textFor, setTextFor] = useState<OutreachContact | null>(null);
  const [adding, setAdding] = useState(false);
  const actions = useOutreachActions((contactId, touchId) =>
    setLogFor({ contactId, touchId, kind: 'call' }),
  );
  const logContact = logFor ? contacts.find((c) => c.id === logFor.contactId) : undefined;

  const confirmDeleteList = () => {
    if (!list) return;
    Alert.alert(
      t('outreach.deleteList'),
      t('outreach.deleteListBody').replace('{name}', list.name).replace('{n}', String(rows.length)),
      [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => {
          deleteList(list.id);
          onBack();
        },
      },
    ],
    );
  };

  const renderRow = ({ item }: { item: OutreachContact }) => {
    const last = lastTouch(item);
    return (
      <Pressable style={styles.row} onPress={() => onOpenContact(item.id)}>
        <View style={styles.rowMain}>
          <Text style={styles.rowName} numberOfLines={1}>
            {item.name}
          </Text>
          <Text style={styles.rowMeta} numberOfLines={1}>
            {[
              item.company,
              last
                ? t('outreach.lastTouch').replace('{rel}', formatRelative(last.at, new Date(), lang))
                : t('outreach.noTouches'),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          <View style={styles.chipRow}>
            <StatusChip status={deriveStatus(item)} />
            {item.nextFollowUpAt && (
              <Text style={styles.followUp}>
                {t('outreach.followUpRel').replace('{rel}', formatRelative(item.nextFollowUpAt, new Date(), lang))}
              </Text>
            )}
          </View>
        </View>
        <View style={styles.actionCol}>
          {item.phones.length > 0 && (
            <>
              <Pressable style={styles.actionBtn} onPress={() => actions.call(item)} hitSlop={4}>
                <Text style={styles.actionText}>{t('outreach.call')}</Text>
              </Pressable>
              <Pressable style={styles.actionBtn} onPress={() => setTextFor(item)} hitSlop={4}>
                <Text style={styles.actionText}>{t('outreach.text')}</Text>
              </Pressable>
            </>
          )}
          {item.emails.length > 0 && (
            <Pressable style={styles.actionBtn} onPress={() => actions.email(item)} hitSlop={4}>
              <Text style={styles.actionText}>{t('outreach.mail')}</Text>
            </Pressable>
          )}
        </View>
      </Pressable>
    );
  };

  return (
    <View style={styles.root}>
      <FlatList
        data={rows}
        keyExtractor={(c) => c.id}
        renderItem={renderRow}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <View style={styles.header}>
            <BackLink onPress={onBack} />
            {dataFrozen ? (
              <Notice tone="warn" title={t('outreach.frozenTitle')} body={t('outreach.frozenBody')} />
            ) : null}
            <Text style={styles.title}>{list?.name ? tx(list.name) : t('lists.list')}</Text>
            <Text style={styles.sub}>
              {rows.length} {t(rows.length === 1 ? 'outreach.contactOne' : 'outreach.contactMany')}
            </Text>
            {/* Every button here writes, so all three are dead while the store
                is frozen. Before this they still ran their whole flow and the
                result was dropped at the persist step — a silent no-op, which
                is the one thing a button must never be. */}
            <View style={styles.headerActions}>
              <Pressable
                style={[styles.headerBtnCall, dataFrozen && styles.headerBtnOff]}
                onPress={() => setAdding(true)}
                disabled={dataFrozen}
                testID="list-add-contact">
                <Text style={styles.headerBtnText}>{t('outreach.addContact')}</Text>
              </Pressable>
              <Pressable
                style={[styles.headerBtn, dataFrozen && styles.headerBtnOff]}
                onPress={onImport}
                disabled={dataFrozen}>
                <Text style={styles.headerBtnText}>{t('lists.importCsv')}</Text>
              </Pressable>
              <Pressable
                style={[styles.headerBtn, dataFrozen && styles.headerBtnOff]}
                onPress={onImportPhone}
                disabled={dataFrozen}>
                <Text style={styles.headerBtnText}>{t('lists.importPhone')}</Text>
              </Pressable>
              <Pressable style={styles.headerBtnDanger} onPress={confirmDeleteList}>
                <Text style={styles.headerBtnDangerText}>{t('outreach.deleteList')}</Text>
              </Pressable>
            </View>
          </View>
        }
        ListEmptyComponent={
          <Text style={styles.empty}>{t('outreach.emptyList')}</Text>
        }
      />

      <LogTouchSheet
        visible={!!logFor && !!logContact}
        contactName={logContact?.name ?? ''}
        initialKind={logFor?.kind ?? 'call'}
        titleKey="outreach.howDidItGo"
        onSave={(touch) => {
          if (logFor) updateTouch(logFor.contactId, logFor.touchId, touch);
        }}
        onClose={() => setLogFor(null)}
      />

      <AddContactSheet
        visible={adding}
        listName={list?.name ? tx(list.name) : t('lists.list')}
        onSave={(parsed) => addContact(listId, parsed)}
        onClose={() => setAdding(false)}
      />

      {textFor && (
        <TextTemplateSheet
          visible
          contact={textFor}
          onSend={(body) => void actions.sendText(textFor, { body })}
          onClose={() => setTextFor(null)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  list: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 120, gap: 10 },
  header: { gap: 4, marginBottom: 8 },
  back: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 20, marginTop: 4 },
  sub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  // Wraps: four actions do not fit one line on a 6.1" phone at large text.
  headerActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 8 },
  headerBtnOff: { opacity: 0.35 },
  headerBtn: {
    backgroundColor: Palette.greenDeep,
    borderRadius: Radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  headerBtnText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  headerBtnCall: {
    backgroundColor: Palette.greenDeep,
    borderWidth: 1,
    borderColor: Palette.green,
    borderRadius: Radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  headerBtnDanger: {
    backgroundColor: 'rgba(239,68,68,0.1)',
    borderRadius: Radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  headerBtnDangerText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body },
  row: {
    flexDirection: 'row',
    backgroundColor: Palette.card,
    borderRadius: Radius.card,
    padding: 12,
    gap: 10,
  },
  rowMain: { flex: 1, gap: 4 },
  rowName: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.cardTitleSm },
  rowMeta: { fontFamily: Fonts.serif, color: 'rgba(255,255,255,0.75)', fontSize: Type.caption },
  chipRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
  followUp: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 10 },
  actionCol: { justifyContent: 'center', gap: 6 },
  actionBtn: {
    borderWidth: 1,
    borderColor: Palette.ink35,
    borderRadius: Radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 4,
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
  actionText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption },
  empty: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.body,
    fontStyle: 'italic',
    textAlign: 'center',
    marginTop: 24,
  },
});
