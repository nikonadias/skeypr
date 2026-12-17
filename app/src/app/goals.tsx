import { router, type Href } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { queueAgentSend } from '@/ai/agentHandoff';
import { HeptagonProgress } from '@/components/geometry/HeptagonProgress';
import { Screen, ScreenTitle } from '@/components/Screen';
import { BackLink } from '@/components/ui/BackLink';
import { Pressable } from '@/components/ui/Press';
import { getWeekEnd, getWeekStart } from '@/lib/calendarUtils';
import { checkInPrompt, elementHours, lastWeekRange, localDay, parseDay, reviewGoals, stepProgress, stepsOf } from '@/lib/goals';
import { selectionFeedback } from '@/services/haptics';
import { round1 } from '@/services/weekHours';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useRamble, type Goal, type GoalStep } from '@/state/RambleContext';
import { useSessions } from '@/state/SessionsContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Goals (modal route `/goals`), 1.3 (Eli, 2026-12-16: the app gets your goals
 * and breaks them down into actionable steps). Each goal with its steps, the
 * next open step on top, a tick per step and its progress as a heptagon.
 * The line at the top sends to the agent through the Add sheet, and the
 * weekly check in sends last week's numbers with "plan my next week".
 * Reached from Your Data's Goals card.
 */

function StepRow({ step, locale, onToggle }: { step: GoalStep; locale: string; onToggle: () => void }) {
  const { t } = useLanguage();
  const day = step.due ? parseDay(step.due) : null;
  const meta = [
    day ? day.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' }) : null,
    step.sizeMinutes ? `${step.sizeMinutes} min` : null,
    step.eventId ? t('goals.onCalendar') : null,
  ].filter(Boolean);
  return (
    <Pressable
      style={styles.stepRow}
      onPress={onToggle}
      hitSlop={4}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: step.done }}
      accessibilityLabel={step.title}>
      <View style={[styles.box, step.done && styles.boxOn]}>{step.done ? <Text style={styles.tick}>✓</Text> : null}</View>
      <View style={styles.stepText}>
        <Text style={[styles.stepTitle, step.done && styles.stepTitleDone]}>{step.title}</Text>
        {meta.length > 0 && <Text style={styles.stepMeta}>{meta.join(', ')}</Text>}
      </View>
    </Pressable>
  );
}

function GoalCard({
  goal,
  steps,
  hours,
  color,
  onToggle,
  onBreakDown,
}: {
  goal: Goal;
  steps: GoalStep[];
  hours: number | null;
  color: string;
  onToggle: (s: GoalStep) => void;
  onBreakDown: () => void;
}) {
  const { t, locale } = useLanguage();
  const progress = stepProgress(steps, goal.id);
  const ordered = stepsOf(steps, goal.id);
  // The next open step leads, then the rest of the open ones, then what is done.
  const open = ordered.filter((s) => !s.done);
  const done = ordered.filter((s) => s.done);
  const target = goal.targetHoursPerWeek ?? 0;
  return (
    <View style={styles.card}>
      <View style={styles.cardTop}>
        <HeptagonProgress fraction={progress.fraction} label={progress.total ? `${progress.done}/${progress.total}` : undefined} color={color} />
        <View style={styles.cardHead}>
          <Text style={styles.goalText}>{goal.text}</Text>
          {progress.total > 0 && (
            <Text style={styles.cardMeta}>{t('goals.stepsDone').replace('{d}', String(progress.done)).replace('{n}', String(progress.total))}</Text>
          )}
          {hours !== null && target > 0 && (
            <Text style={styles.cardMeta}>{t('you.goalProgress').replace('{a}', String(hours)).replace('{t}', String(target))}</Text>
          )}
        </View>
      </View>

      {open.length > 0 ? (
        <View style={styles.next}>
          <Text style={styles.label}>{t('goals.next')}</Text>
          <StepRow step={open[0]!} locale={locale} onToggle={() => onToggle(open[0]!)} />
        </View>
      ) : progress.total === 0 ? (
        <Text style={styles.empty}>{t('goals.noSteps')}</Text>
      ) : null}
      {[...open.slice(1), ...done].map((s) => (
        <StepRow key={s.id} step={s} locale={locale} onToggle={() => onToggle(s)} />
      ))}

      <Pressable style={styles.linkBtn} onPress={onBreakDown} testID={`goal-break-${goal.id}`}>
        <Text style={styles.linkBtnText}>{t('goals.breakDown')}</Text>
      </Pressable>
    </View>
  );
}

export default function GoalsScreen() {
  const { t } = useLanguage();
  const { goals, goalSteps, updateStep } = useRamble();
  const { events, elements } = useCalendar();
  const { sessions } = useSessions();
  const [draft, setDraft] = useState('');

  const week = useMemo(() => {
    const now = new Date();
    return { from: localDay(getWeekStart(now)), to: localDay(getWeekEnd(now)) };
  }, []);
  const elementById = useMemo(() => new Map(elements.map((el) => [el.id, el])), [elements]);

  /** Hand the words to the agent: the Add sheet opens and sends them. */
  const ask = (text: string) => {
    const words = text.trim();
    if (!words) return;
    queueAgentSend(words);
    setDraft('');
    router.push('/add' as Href);
  };

  const checkIn = () => {
    const { from, to } = lastWeekRange();
    ask(checkInPrompt(reviewGoals({ goals, steps: goalSteps, events, sessions, from, to }), t));
  };

  const toggle = (s: GoalStep) => {
    selectionFeedback();
    updateStep(s.id, s.done ? { done: false, doneAt: undefined } : { done: true, doneAt: new Date().toISOString() });
  };

  return (
    <Screen>
      <ScreenTitle>{t('goals.title')}</ScreenTitle>
      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          placeholder={t('goals.inputPlaceholder')}
          placeholderTextColor={Palette.textMuted}
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={() => ask(draft)}
          returnKeyType="send"
          testID="goals-input"
        />
        <Pressable style={[styles.send, !draft.trim() && styles.sendOff]} disabled={!draft.trim()} onPress={() => ask(draft)} testID="goals-send">
          <Text style={styles.sendText}>{t('goals.send')}</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
        {goals.length > 0 && (
          <Pressable style={styles.cta} onPress={checkIn} testID="goals-check-in">
            <Text style={styles.ctaTitle}>{t('goals.checkIn')}</Text>
            <Text style={styles.ctaSub}>{t('goals.checkInSub')}</Text>
          </Pressable>
        )}
        {goals.length === 0 && <Text style={styles.empty}>{t('goals.empty')}</Text>}
        {goals.map((g) => {
          const el = g.elementId ? elementById.get(g.elementId) : undefined;
          return (
            <GoalCard
              key={g.id}
              goal={g}
              steps={goalSteps}
              hours={el ? round1(elementHours(el.id, week.from, week.to, events, sessions)) : null}
              color={el?.color ?? Palette.green}
              onToggle={toggle}
              onBreakDown={() => ask(t('goals.breakDownAsk').replace('{goal}', () => g.text))}
            />
          );
        })}
        <Pressable style={styles.linkBtn} onPress={() => router.push('/questionnaire')}>
          <Text style={styles.linkBtnText}>{t('you.setupGoals')}</Text>
        </Pressable>
      </ScrollView>

      <BackLink float onPress={() => router.back()} label={t('common.done')} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 18, marginBottom: 8 },
  input: {
    flex: 1,
    backgroundColor: Palette.surface1,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
  },
  send: { backgroundColor: Palette.greenDeep, borderRadius: Radius.pill, paddingHorizontal: 14, paddingVertical: 10 },
  sendOff: { opacity: 0.4 },
  sendText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },

  list: { paddingTop: 4, paddingHorizontal: 18, gap: 14, paddingBottom: 80 },
  cta: { backgroundColor: Palette.greenDeep, borderRadius: 16, padding: 16, gap: 6 },
  ctaTitle: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.cardTitle },
  ctaSub: { fontFamily: Fonts.serif, color: Palette.onAccent, opacity: 0.85, fontSize: Type.body, lineHeight: 19 },

  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 16, gap: 10 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardHead: { flex: 1, gap: 3 },
  goalText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  cardMeta: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  label: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  next: { gap: 6, padding: 10, borderRadius: 12, backgroundColor: Palette.surface1 },

  stepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 2 },
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: Palette.ringDim, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  boxOn: { backgroundColor: Palette.greenDeep, borderColor: Palette.greenDeep },
  tick: { color: Palette.onAccent, fontSize: 13, fontFamily: Fonts.serifBold },
  stepText: { flex: 1, gap: 2 },
  stepTitle: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  stepTitleDone: { color: Palette.textDim, textDecorationLine: 'line-through' },
  stepMeta: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },

  empty: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, fontStyle: 'italic' },
  linkBtn: { alignSelf: 'flex-start', marginTop: 2 },
  linkBtnText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
});
