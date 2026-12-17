import { useMemo, useState } from 'react';
import { Alert, Modal, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { Screen, ScreenTitle } from '@/components/Screen';
import { computeStreak, dayKey, getWeekEnd, getWeekStart } from '@/lib/calendarUtils';
import type { Element, Habit } from '@/lib/types';
import { UserString } from '@/state/UserTextContext';
import { useCalendar } from '@/state/CalendarContext';
import { useHabits } from '@/state/HabitsContext';
import { useLanguage } from '@/state/LanguageContext';
import { ElementSwatches, Fonts, Palette, Radius, Type } from '@/theme/skeypr';

function HabitCard({
  habit,
  onIncrement,
  onRemove,
}: {
  habit: Habit;
  onIncrement: () => void;
  onRemove: () => void;
}) {
  const today = habit.log[dayKey(new Date())] ?? 0;
  const pct = Math.min(1, habit.target > 0 ? today / habit.target : 0);
  const streak = computeStreak(habit.log, habit.target);
  const met = today >= habit.target;

  return (
    <View style={styles.card}>
      <View style={styles.cardTop}>
        <View style={[styles.dot, { backgroundColor: habit.color }]} />
        <Text style={styles.name}><UserString text={habit.name} /></Text>
        <Text style={styles.streak}>{streak > 0 ? String(streak) : ''}</Text>
        <Pressable onLongPress={onRemove} hitSlop={8}>
          <Text style={styles.value}>
            {today}
            <Text style={styles.target}>
              /{habit.target}
            </Text>
          </Text>
        </Pressable>
        <Pressable onPress={onIncrement} style={[styles.plus, met && styles.plusMet]} hitSlop={6}>
          <Text style={styles.plusText}>{met ? '✓' : '+'}</Text>
        </Pressable>
      </View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${Math.round(pct * 100)}%`, backgroundColor: habit.color }]} />
      </View>
    </View>
  );
}


/** Hours in one HH:mm–HH:mm range (overnight ranges wrap past midnight). */
function rangeHours(startTime: string, endTime: string): number {
  const toH = (t: string) => {
    const [h, m] = (t || '0:00').split(':').map((n) => parseInt(n, 10));
    return (h || 0) + (m || 0) / 60;
  };
  const from = toH(startTime);
  const to = toH(endTime);
  return to > from ? to - from : 24 - from + to;
}

/** Weekly hours this element's layouts schedule (its slice of the perfect week). */
function scheduledWeeklyHours(el: Element): number {
  return (el.schedules ?? []).reduce(
    (sum, s) =>
      sum + s.activeDays.length * s.timeRanges.reduce((h, r) => h + rangeHours(r.startTime, r.endTime), 0),
    0,
  );
}

/** Time tracking — this week's logged event hours per element vs. the plan. */
function TimeThisWeek() {
  const { events, elements } = useCalendar();
  const { t } = useLanguage();

  const rows = useMemo(() => {
    const weekStart = getWeekStart(new Date());
    const weekEnd = getWeekEnd(new Date());
    const inWeek = (iso: string) => {
      const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
      const dt = new Date(y, (m || 1) - 1, d || 1);
      return dt >= weekStart && dt <= weekEnd;
    };
    const logged = new Map<string, number>();
    for (const e of events) {
      if (!e.elementId || !inWeek(e.date)) continue;
      logged.set(e.elementId, (logged.get(e.elementId) ?? 0) + e.duration);
    }
    return elements.map((el) => ({
      id: el.id,
      name: el.name,
      color: el.color,
      logged: Math.round((logged.get(el.id) ?? 0) * 10) / 10,
      planned: Math.round(scheduledWeeklyHours(el) * 10) / 10,
    }));
  }, [events, elements]);

  const totalLogged = Math.round(rows.reduce((s, r) => s + r.logged, 0) * 10) / 10;

  return (
    <View style={styles.timeSection}>
      <Text style={styles.sectionTitle}>{t('habits.timeWeek')}</Text>
      <Text style={styles.sectionSub}>
        {t('habits.timeWeekSub').replace('{h}', String(totalLogged))}
      </Text>
      {rows.map((r) => {
        const pct = r.planned > 0 ? Math.min(1, r.logged / r.planned) : r.logged > 0 ? 1 : 0;
        return (
          <View key={r.id} style={styles.timeRow}>
            <View style={styles.timeRowTop}>
              <View style={[styles.timeSwatch, { backgroundColor: r.color }]} />
              <Text style={styles.timeName}>{r.name}</Text>
              <Text style={styles.timeHours}>
                {r.logged}h<Text style={styles.timePlanned}>{r.planned > 0 ? ` / ${r.planned}h` : ''}</Text>
              </Text>
            </View>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${Math.round(pct * 100)}%`, backgroundColor: r.color }]} />
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function HabitsView({ embedded = false }: { embedded?: boolean } = {}) {
  const { habits, addHabit, removeHabit, incrementToday } = useHabits();
  const { t } = useLanguage();
  const [adding, setAdding] = useState(false);

  // New-habit form state.
  const [name, setName] = useState('');
  const [color, setColor] = useState(ElementSwatches[0]);
  const [target, setTarget] = useState(1);

  const openAdd = () => {
    setName('');
    setColor(ElementSwatches[0]);
    setTarget(1);
    setAdding(true);
  };

  const create = () => {
    if (!name.trim()) return;
    addHabit({ name, color, target: Math.max(1, target) });
    setAdding(false);
  };

  const confirmRemove = (h: Habit) =>
    Alert.alert(t('habits.deleteTitle'), t('common.deleteNameConfirm').replace('{name}', h.name), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: () => removeHabit(h.id) },
    ]);

  // `embedded` drops this view's own screen chrome so it can sit inside the
  // combined Your-data screen's segment, which already owns the title.
  const Frame = embedded ? View : Screen;
  return (
    <Frame style={embedded ? styles.embeddedRoot : undefined}>
      {!embedded && <ScreenTitle>{t('settings.habitsTime')}</ScreenTitle>}
      <ScrollView contentContainerStyle={styles.list}>
        <View style={styles.sectionRow}>
          <Text style={styles.sectionTitle}>{t('tab.habits')}</Text>
          <Pressable onPress={openAdd} hitSlop={8}>
            <Text style={styles.addHabit}>+ {t('common.add')}</Text>
          </Pressable>
        </View>
        {habits.length === 0 ? (
          <Text style={styles.empty}>{t('habits.empty')}</Text>
        ) : (
          habits.map((h) => (
            <HabitCard
              key={h.id}
              habit={h}
              onIncrement={() => incrementToday(h.id)}
              onRemove={() => confirmRemove(h)}
            />
          ))
        )}
        <Text style={styles.hint}>{t('habits.hint')}</Text>

        <TimeThisWeek />
      </ScrollView>

      <Modal visible={adding} transparent animationType="slide" onRequestClose={() => setAdding(false)}>
        <Pressable style={styles.backdrop} onPress={() => setAdding(false)}>
          <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.sheetTitle}>{t('habits.newHabit')}</Text>

            <Text style={styles.label}>{t('editor.name')}</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={setName}
              placeholder={t('habits.namePlaceholder')}
              placeholderTextColor={Palette.textMuted}
              autoFocus
            />

            <Text style={styles.label}>{t('editor.color')}</Text>
            <View style={styles.swatchRow}>
              {ElementSwatches.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => setColor(c)}
                  style={[styles.swatchWrap, color === c && styles.swatchActive]}
                  hitSlop={4}>
                  <View style={[styles.swatch, { backgroundColor: c }]} />
                </Pressable>
              ))}
            </View>

            <Text style={styles.label}>{t('habits.dailyTargetTimes')}</Text>
            <View style={styles.stepper}>
              <Pressable
                onPress={() => setTarget((t) => Math.max(1, t - 1))}
                hitSlop={8}>
                <Text style={styles.stepBtn}>−</Text>
              </Pressable>
              <Text style={styles.stepVal}>{target}</Text>
              <Pressable onPress={() => setTarget((t) => t + 1)} hitSlop={8}>
                <Text style={styles.stepBtn}>+</Text>
              </Pressable>
            </View>

            <Pressable onPress={create} disabled={!name.trim()} style={[styles.create, !name.trim() && styles.createOff]}>
              <Text style={[styles.createText, !name.trim() && styles.createTextOff]}>{t('habits.createHabit')}</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </Frame>
  );
}

const styles = StyleSheet.create({
  // paddingBottom clears the 56px add-FAB (absolute right:22 bottom:28) so the
  // last row is never hidden behind it.
  list: { paddingTop: 12, paddingHorizontal: 20, gap: 12, paddingBottom: 110 },
  embeddedRoot: { flex: 1 },
  // Time-tracking section
  sectionTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 16 },
  sectionSub: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, marginTop: -6 },
  timeSection: { marginTop: 18, gap: 12 },
  timeRow: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12, gap: 8 },
  timeRowTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  timeSwatch: { width: 12, height: 12, borderRadius: 3 },
  timeName: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  timeHours: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  timePlanned: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  empty: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, textAlign: 'center', marginTop: 48 },
  hint: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, textAlign: 'center', marginTop: 8 },
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 14, gap: 10 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  name: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.cardTitle },
  streak: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  value: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  target: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body },
  plus: { width: 34, height: 34, borderRadius: 17, backgroundColor: Palette.greenDeep, alignItems: 'center', justifyContent: 'center' },
  plusMet: { backgroundColor: Palette.greenDeep, opacity: 0.6 },
  plusText: { color: Palette.text, fontSize: 20, fontFamily: Fonts.serif },
  autoTag: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, backgroundColor: Palette.ink10 },
  autoText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  track: { height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.12)', overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3 },
  sectionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  addHabit: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  // Sheet
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: Palette.surface02, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24, paddingBottom: 36, gap: 8 },
  sheetTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22, marginBottom: 4 },
  label: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, marginTop: 8 },
  input: { backgroundColor: Palette.surface3, borderRadius: Radius.card, padding: 14, color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.cardTitle },
  segment: { flexDirection: 'row', gap: 8 },
  segItem: { flex: 1, paddingVertical: 12, borderRadius: Radius.card, backgroundColor: Palette.surface3, alignItems: 'center' },
  segActive: { backgroundColor: Palette.greenDeep },
  segText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  segTextActive: { color: Palette.onAccent, fontFamily: Fonts.serifBold },
  swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  swatchWrap: { padding: 2, borderRadius: 20, borderWidth: 2, borderColor: 'transparent' },
  swatchActive: { borderColor: Palette.text },
  swatch: { width: 28, height: 28, borderRadius: 14 },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: Palette.surface3, borderRadius: Radius.card, paddingHorizontal: 16, paddingVertical: 12 },
  stepBtn: { color: Palette.text, fontSize: 24, fontFamily: Fonts.serifBold, paddingHorizontal: 8 },
  stepVal: { color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.cardTitle },
  create: { backgroundColor: Palette.greenDeep, borderRadius: 18, paddingVertical: 16, alignItems: 'center', marginTop: 14 },
  createOff: { backgroundColor: Palette.surface3 },
  createText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  createTextOff: { color: Palette.textMuted },
});
