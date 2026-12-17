import { useEffect, useState } from 'react';
import { StyleSheet, Text, type TextStyle } from 'react-native';

import { dayName, monthShort } from '@/lib/translations';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Type } from '@/theme/skeypr';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The current day, date and time-to-the-second, refreshed every second.
 * Acts as the app's "current time" indicator on the calendar views.
 */
export function LiveClock({ style }: { style?: TextStyle }) {
  const { lang } = useLanguage();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const label =
    `${dayName(lang, now.getDay()).slice(0, 3)} ${monthShort(lang, now.getMonth())} ${now.getDate()}` +
    ` · ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  return <Text style={[styles.clock, style]}>{label}</Text>;
}

const styles = StyleSheet.create({
  clock: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
});
