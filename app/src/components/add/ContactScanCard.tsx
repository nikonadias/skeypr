import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import type { ExtractedContact } from '@/ai/extractContacts';
import type { TransKey } from '@/lib/translations';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * What the agent read out of the person's attachments, shown for a yes/no.
 * It is not editable and nothing is saved until Save: an assistant reading a
 * business card is a suggestion, not permission to file people away. Each card
 * shows exactly what would be saved, so the person can see a bad read before it
 * lands in their contacts.
 */

export interface ContactScanCardProps {
  contacts: ExtractedContact[];
  t: (key: TransKey) => string;
  onSave: () => void;
  onDismiss: () => void;
  busy?: boolean;
  /** Set once answered, which freezes the row. */
  resolved?: boolean;
}

function subtitle(c: ExtractedContact): string {
  return [c.title, c.company].filter(Boolean).join(' · ');
}

export function ContactScanCard({ contacts, t, onSave, onDismiss, busy, resolved }: ContactScanCardProps) {
  if (contacts.length === 0) return null;
  const heading = (contacts.length === 1 ? t('scan.foundOne') : t('scan.foundMany')).replace('{n}', String(contacts.length));

  return (
    <View style={styles.wrap}>
      <View style={[styles.bubble, styles.skeyprBubble]}>
        <Text style={styles.heading}>{heading}</Text>
      </View>
      {contacts.map((c, i) => {
        const sub = subtitle(c);
        const lines = [...c.phones, ...c.emails];
        return (
          <View key={`${c.name}-${i}`} style={styles.card} testID={`scan-contact-${i}`}>
            <Text style={styles.cardTitle}>{c.name}</Text>
            {sub ? <Text style={styles.cardDetail}>{sub}</Text> : null}
            {lines.map((line, j) => (
              <Text key={j} style={styles.cardLine}>
                {line}
              </Text>
            ))}
          </View>
        );
      })}
      {!resolved && (
        <View style={styles.actions}>
          <Pressable style={styles.dismissBtn} onPress={onDismiss} disabled={busy} testID="scan-dismiss">
            <Text style={styles.dismissText}>{t('common.dismiss')}</Text>
          </Pressable>
          <Pressable style={[styles.saveBtn, busy && styles.disabled]} onPress={onSave} disabled={busy} testID="scan-save">
            <Text style={styles.saveText}>{contacts.length === 1 ? t('scan.saveOne') : t('scan.saveMany')}</Text>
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
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12, marginLeft: 6, gap: 3 },
  cardTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body, lineHeight: 20 },
  cardDetail: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 17 },
  cardLine: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption, lineHeight: 17 },
  actions: { flexDirection: 'row', gap: 8, marginLeft: 6 },
  dismissBtn: { flex: 1, backgroundColor: Palette.surface2, borderRadius: 14, paddingVertical: 12, alignItems: 'center' },
  dismissText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  saveBtn: { flex: 2, backgroundColor: Palette.greenDeep, borderRadius: 14, paddingVertical: 12, alignItems: 'center' },
  saveText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
  disabled: { opacity: 0.5 },
});
