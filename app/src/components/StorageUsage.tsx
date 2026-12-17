import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { formatBytes } from '@/services/hourNotes';
import { measureStorage, type StorageUsage as Usage } from '@/services/storageUsage';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useRamble } from '@/state/RambleContext';
import { useReminders } from '@/state/RemindersContext';
import { useSessions } from '@/state/SessionsContext';
import { Fonts, Palette, Type } from '@/theme/skeypr';

/**
 * What Skeypr is holding on this phone: how much room, split by kind, and
 * how many of each thing. Measured each time the screen opens.
 */
export function StorageUsage() {
  const { t } = useLanguage();
  const { events } = useCalendar();
  const { reminders } = useReminders();
  const { sessions } = useSessions();
  const { journal } = useRamble();
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    let live = true;
    void measureStorage().then((u) => {
      if (live) setUsage(u);
    });
    return () => {
      live = false;
    };
  }, []);

  const size = (n: number) => formatBytes(n) || '0 KB';
  const rows: [string, number][] = usage
    ? [
        [t('settings.storageRecords'), usage.records],
        [t('settings.storageAttachments'), usage.attachments],
        [t('settings.storageVoice'), usage.voice],
        ...(usage.models > 0 ? ([[t('settings.storageModels'), usage.models]] as [string, number][]) : []),
      ]
    : [];

  return (
    <View style={styles.root} testID="storage-usage">
      <View style={styles.row}>
        <Text style={styles.title}>{t('settings.storage')}</Text>
        <Text style={styles.total}>{usage ? size(usage.total) : t('settings.storageMeasuring')}</Text>
      </View>
      {rows.map(([label, bytes]) => (
        <View key={label} style={styles.row}>
          <Text style={styles.label}>{label}</Text>
          <Text style={styles.value}>{size(bytes)}</Text>
        </View>
      ))}
      <Text style={styles.counts}>
        {t('settings.storageCounts')
          .replace('{events}', String(events.length))
          .replace('{reminders}', String(reminders.length))
          .replace('{sessions}', String(sessions.length))
          .replace('{entries}', String(journal.length))}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 6, paddingBottom: 12, marginBottom: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Palette.ink15 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  total: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  label: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  value: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  counts: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 17, marginTop: 2 },
});
