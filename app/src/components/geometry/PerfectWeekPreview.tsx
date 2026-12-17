import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { HeptagonDays } from '@/components/geometry/HeptagonDays';
import { HeptagonElementBands } from '@/components/geometry/HeptagonElementBands';
import { HeptagonRings } from '@/components/geometry/HeptagonRings';
import { getWeekStart } from '@/lib/calendarUtils';
import { sundialBandsForWeek } from '@/lib/elementBands';
import { dayShort } from '@/lib/translations';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';

/**
 * The colored "perfect week" sundial — the PLANNED element schedules painted on
 * the heptagon. Lives only here, in the Settings/Elements editor, as a live
 * preview while the user shapes their week. The main Week view stays grey and
 * colors itself in from what actually happens (sundialBandsFromEvents).
 */
export function PerfectWeekPreview({ size = 250 }: { size?: number }) {
  const { elements } = useCalendar();
  const { lang } = useLanguage();

  const weekStart = useMemo(() => getWeekStart(new Date()), []);
  const bands = useMemo(() => sundialBandsForWeek(elements, weekStart), [elements, weekStart]);
  const labels = useMemo(
    () => Array.from({ length: 7 }, (_, i) => dayShort(lang, i).toUpperCase()),
    [lang],
  );

  return (
    <View style={[styles.wrap, { width: size, height: size }]} pointerEvents="none">
      <HeptagonRings size={size} rings={8} variant="filled" />
      <HeptagonElementBands size={size} bands={bands} />
      <HeptagonDays size={size} labels={labels} />
    </View>
  );
}

const styles = StyleSheet.create({
  // HeptagonDays draws on a padded canvas (labels sit outside the rings), so the
  // wrapper needs breathing room vertically; the parent handles centering.
  wrap: { alignSelf: 'center', marginVertical: 24 },
});
