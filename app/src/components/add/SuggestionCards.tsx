import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import type { Proposal } from '@/ai/proposalSchema';
import { hourToClock } from '@/ai/snapshot';
import type { TransKey } from '@/lib/translations';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * What a connected assistant suggested, as cards in the Add thread.
 *
 * Deliberately not editable, unlike the capture cards beside them: the person
 * did not type this, so the honest question is "yes or no", not "here, fix
 * it". Each card says exactly what would change, in the same shape the
 * calendar will show afterwards — a suggestion the person cannot picture is a
 * suggestion they cannot answer.
 */

export interface SuggestionGroupProps {
  clientName: string;
  proposals: Proposal[];
  t: (key: TransKey) => string;
  onConfirm: () => void;
  onDismiss: () => void;
  busy?: boolean;
  /** Set once the person has answered, which freezes the row. */
  resolved?: boolean;
}

/** "Wed 25 Sep" — short, and never a bare ISO date in front of a person. */
export function shortDate(iso: string, locale: string = 'en-US'): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });
}

function when(date: string | undefined, time: string | undefined, locale: string): string {
  if (date && time) return `${shortDate(date, locale)} ${time}`;
  if (date) return shortDate(date, locale);
  return time ?? '';
}

/** One line of plain language per suggestion. */
export function describeProposal(p: Proposal, t: (key: TransKey) => string, locale = 'en-US'): { title: string; detail: string } {
  switch (p.kind) {
    case 'create': {
      const item = p.item;
      if (item.type === 'event') {
        return {
          title: t('connect.kind.add').replace('{title}', item.title),
          detail: `${shortDate(item.date, locale)} ${hourToClock(item.startTime)}${item.duration ? ` · ${item.duration}h` : ''}`,
        };
      }
      if (item.type === 'reminder') {
        return {
          title: t('connect.kind.remind').replace('{title}', item.title),
          detail: `${shortDate(item.date, locale)} ${item.time}`,
        };
      }
      // A task: the only other shape the relay can send, and it has no time.
      // (A journal note never becomes a proposal — normalizeProposals drops it.)
      if (item.type === 'task') {
        return { title: t('connect.kind.add').replace('{title}', item.title), detail: item.date ? shortDate(item.date, locale) : '' };
      }
      return { title: t('connect.kind.add').replace('{title}', ''), detail: '' };
    }
    case 'contact.create': {
      const c = p.contact;
      const role = [c.title, c.company].filter(Boolean).join(' · ');
      return {
        title: t('connect.kind.addContact').replace('{title}', c.name),
        detail: [role, ...c.emails, ...c.phones, c.tags.length ? `#${c.tags.join(' #')}` : ''].filter(Boolean).join(' · '),
      };
    }
    case 'contact.update': {
      const ch = p.changes;
      const bits: string[] = [];
      if (ch.name) bits.push(`${t('connect.field.name')} → ${ch.name}`);
      if (ch.company) bits.push(`${t('connect.field.company')} → ${ch.company}`);
      if (ch.title) bits.push(`${t('connect.field.title')} → ${ch.title}`);
      if (ch.emails) bits.push(`${t('connect.field.emails')} → ${ch.emails.join(', ')}`);
      if (ch.phones) bits.push(`${t('connect.field.phones')} → ${ch.phones.join(', ')}`);
      if (ch.addTags?.length) bits.push(`+ #${ch.addTags.join(' #')}`);
      if (ch.removeTags?.length) bits.push(`− #${ch.removeTags.join(' #')}`);
      return { title: t('connect.kind.editContact').replace('{title}', p.target.title), detail: bits.join(' · ') };
    }
    case 'move':
      return {
        title: t('connect.kind.move').replace('{title}', p.target.title),
        detail: when(p.to.date, p.to.time, locale) || t('connect.kind.moveNoWhen'),
      };
    case 'delete':
      return { title: t('connect.kind.remove').replace('{title}', p.target.title), detail: p.reason ?? '' };
    case 'complete':
      return {
        title: (p.done ? t('connect.kind.done') : t('connect.kind.notDone')).replace('{title}', p.target.title),
        detail: '',
      };
  }
}

export function SuggestionGroup({ clientName, proposals, t, onConfirm, onDismiss, busy, resolved }: SuggestionGroupProps) {
  if (proposals.length === 0) return null;
  const heading = (proposals.length === 1 ? t('connect.suggestsOne') : t('connect.suggestsMany'))
    .replace('{name}', clientName)
    .replace('{n}', String(proposals.length));

  return (
    <View style={styles.wrap}>
      <View style={[styles.bubble, styles.skeyprBubble]}>
        <Text style={styles.heading}>{heading}</Text>
      </View>
      {proposals.map((p) => {
        const { title, detail } = describeProposal(p, t);
        return (
          <View key={p.id} style={styles.card} testID={`suggestion-${p.id}`}>
            <Text style={styles.cardTitle}>{title}</Text>
            {detail ? <Text style={styles.cardDetail}>{detail}</Text> : null}
          </View>
        );
      })}
      {!resolved && (
        <View style={styles.actions}>
          <Pressable style={styles.dismissBtn} onPress={onDismiss} disabled={busy} testID="suggestion-dismiss">
            <Text style={styles.dismissText}>{t('common.dismiss')}</Text>
          </Pressable>
          <Pressable style={[styles.saveBtn, busy && styles.disabled]} onPress={onConfirm} disabled={busy} testID="suggestion-confirm">
            <Text style={styles.saveText}>{t('connect.confirm')}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8, alignSelf: 'stretch' },
  bubble: { borderRadius: Radius.card, paddingHorizontal: 14, paddingVertical: 10, maxWidth: '92%' },
  skeyprBubble: { backgroundColor: Palette.card, alignSelf: 'flex-start' },
  heading: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.cardTitle, lineHeight: 20 },
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12, marginLeft: 6, gap: 4 },
  cardTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body, lineHeight: 20 },
  cardDetail: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 17 },
  actions: { flexDirection: 'row', gap: 8, marginLeft: 6 },
  dismissBtn: { flex: 1, backgroundColor: Palette.surface2, borderRadius: 14, paddingVertical: 12, alignItems: 'center' },
  dismissText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  saveBtn: { flex: 2, backgroundColor: Palette.greenDeep, borderRadius: 14, paddingVertical: 12, alignItems: 'center' },
  saveText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
  disabled: { opacity: 0.5 },
});
