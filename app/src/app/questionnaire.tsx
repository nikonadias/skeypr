import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { Screen, ScreenTitle } from '@/components/Screen';
import { BackLink } from '@/components/ui/BackLink';
import { PrimaryButton } from '@/components/ui/Buttons';
import { UserString } from '@/state/UserTextContext';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useRamble, type Goal } from '@/state/RambleContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Goal questionnaire (modal route `/questionnaire`) — a short guided flow that
 * turns free-text goals into structured ones the Your Data dashboard can
 * measure:
 *  1. capture 1–3 goals (prefilled with any existing ones),
 *  2. per goal: link an Element + set a weekly hours target (both skippable),
 *  3. see the targets vs the 168h week and jump to the Elements editor to
 *     shape the "perfect week" schedules.
 * Everything persists immediately through RambleContext (addGoal/updateGoal),
 * so backing out at any step loses nothing.
 */

const MAX_GOALS = 3;
const TARGET_STEP = 0.5;

function GoalShaper({ goal }: { goal: Goal }) {
  const { t } = useLanguage();
  const { elements } = useCalendar();
  const { updateGoal } = useRamble();
  const target = goal.targetHoursPerWeek ?? 0;

  const setTarget = (next: number) => {
    const clamped = Math.max(0, Math.round(next * 2) / 2);
    updateGoal(goal.id, { targetHoursPerWeek: clamped > 0 ? clamped : undefined });
  };

  return (
    <View style={styles.goalCard}>
      <Text style={styles.goalText}>{goal.text}</Text>

      <Text style={styles.fieldLabel}>{t('quiz.linkLabel')}</Text>
      <View style={styles.chipRow}>
        <Pressable
          style={[styles.chip, !goal.elementId && styles.chipOn]}
          onPress={() => updateGoal(goal.id, { elementId: undefined })}>
          <Text style={[styles.chipText, !goal.elementId && styles.chipTextOn]}>{t('quiz.noLink')}</Text>
        </Pressable>
        {elements.map((el) => {
          const on = goal.elementId === el.id;
          return (
            <Pressable
              key={el.id}
              style={[styles.chip, on && styles.chipOn]}
              onPress={() => updateGoal(goal.id, { elementId: on ? undefined : el.id })}>
              <View style={[styles.chipSwatch, { backgroundColor: el.color }]} />
              <Text style={[styles.chipText, on && styles.chipTextOn]}><UserString text={el.name} /></Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={styles.fieldLabel}>{t('quiz.targetLabel')}</Text>
      <View style={styles.stepperRow}>
        <Pressable
          style={[styles.stepBtn, target <= 0 && styles.stepBtnOff]}
          disabled={target <= 0}
          onPress={() => setTarget(target - TARGET_STEP)}
          hitSlop={8}>
          <Text style={styles.stepBtnText}>−</Text>
        </Pressable>
        <Text style={styles.stepValue}>{target > 0 ? `${target}h` : '0h'}</Text>
        <Pressable style={styles.stepBtn} onPress={() => setTarget(target + TARGET_STEP)} hitSlop={8}>
          <Text style={styles.stepBtnText}>+</Text>
        </Pressable>
      </View>

      <TextInput
        style={styles.input}
        placeholder={t('quiz.whyPlaceholder')}
        placeholderTextColor={Palette.textMuted}
        value={goal.why ?? ''}
        onChangeText={(text) => updateGoal(goal.id, { why: text || undefined })}
      />
    </View>
  );
}

export default function QuestionnaireScreen() {
  const { t } = useLanguage();
  const { goals, addGoal, removeGoal } = useRamble();
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState('');

  const totalTarget = useMemo(
    () => goals.reduce((sum, g) => sum + (g.targetHoursPerWeek ?? 0), 0),
    [goals],
  );

  const submitDraft = () => {
    const text = draft.trim();
    if (!text || goals.length >= MAX_GOALS) return;
    addGoal(text);
    setDraft('');
  };

  const next = () => setStep((s) => Math.min(2, s + 1));
  const back = () => setStep((s) => Math.max(0, s - 1));

  return (
    <Screen>
      <ScreenTitle>{t('quiz.title')}</ScreenTitle>
      <Text style={styles.stepLine}>{t('quiz.step').replace('{n}', String(step + 1))}</Text>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        {step === 0 && (
          <>
            <Text style={styles.sectionTitle}>{t('quiz.goalsTitle')}</Text>
            <Text style={styles.sub}>{t('quiz.goalsSub')}</Text>
            {goals.map((g) => (
              <View key={g.id} style={styles.goalRow}>
                <Text style={styles.goalText}>{g.text}</Text>
                <Pressable onPress={() => removeGoal(g.id)} hitSlop={8}>
                  <Text style={styles.removeText}>{t('common.delete')}</Text>
                </Pressable>
              </View>
            ))}
            {goals.length < MAX_GOALS ? (
              <>
                <TextInput
                  style={styles.input}
                  placeholder={t('quiz.goalPlaceholder')}
                  placeholderTextColor={Palette.textMuted}
                  value={draft}
                  onChangeText={setDraft}
                  onSubmitEditing={submitDraft}
                  returnKeyType="done"
                />
                <PrimaryButton
                  style={styles.addBtn}
                  disabled={!draft.trim()}
                  onPress={submitDraft}
                  label={t('quiz.addGoal')}
                />
              </>
            ) : (
              <Text style={styles.hint}>{t('quiz.maxGoals')}</Text>
            )}
          </>
        )}

        {step === 1 && (
          <>
            <Text style={styles.sectionTitle}>{t('quiz.shapeTitle')}</Text>
            <Text style={styles.sub}>{t('quiz.shapeSub')}</Text>
            {goals.map((g) => (
              <GoalShaper key={g.id} goal={g} />
            ))}
          </>
        )}

        {step === 2 && (
          <>
            <Text style={styles.sectionTitle}>{t('quiz.weekTitle')}</Text>
            <Text style={styles.sub}>
              {totalTarget > 0
                ? t('quiz.weekSummary').replace('{h}', String(Math.round(totalTarget * 10) / 10))
                : t('quiz.weekNoTargets')}
            </Text>
            <PrimaryButton style={styles.shapeBtn} onPress={() => router.push('/(tabs)/settings')} label={t('quiz.shapeWeekBtn')} />
            <Text style={styles.hint}>{t('quiz.shapeWeekSub')}</Text>
          </>
        )}
      </ScrollView>

      <View style={styles.navRow}>
        {step > 0 ? (
          <BackLink style={styles.navSecondary} onPress={back} />
        ) : (
          <View />
        )}
        {step < 2 ? (
          <PrimaryButton
            style={styles.navPrimary}
            disabled={step === 0 && goals.length === 0}
            onPress={next}
            label={t('quiz.next')}
          />
        ) : (
          <PrimaryButton style={styles.navPrimary} onPress={() => router.back()} label={t('quiz.finish')} />
        )}
      </View>
      {step === 0 && goals.length === 0 && <Text style={styles.needGoal}>{t('quiz.needGoal')}</Text>}

      <BackLink float onPress={() => router.back()} label={t('common.close')} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  stepLine: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.caption,
    textAlign: 'center',
    marginBottom: 6,
  },
  body: { paddingTop: 8, paddingHorizontal: 18, gap: 12, paddingBottom: 40 },
  sectionTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  sub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 20 },
  hint: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, lineHeight: 17 },

  goalRow: {
    backgroundColor: Palette.card,
    borderRadius: Radius.card,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  goalText: { flex: 1, fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitleSm },
  removeText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.caption },

  input: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
  },
  addBtn: { paddingVertical: 12 },

  goalCard: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 14, gap: 8 },
  fieldLabel: {
    fontFamily: Fonts.serifBold,
    color: Palette.textDim,
    fontSize: Type.caption,
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginTop: 4,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    backgroundColor: Palette.surface3,
  },
  chipOn: { backgroundColor: Palette.greenDeep },
  chipSwatch: { width: 10, height: 10, borderRadius: 3 },
  chipText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  chipTextOn: { color: Palette.onAccent },

  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  stepBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: Palette.surface3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnOff: { opacity: 0.4 },
  stepBtnText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 20, lineHeight: 24 },
  stepValue: {
    minWidth: 64,
    textAlign: 'center',
    fontFamily: Fonts.serifBold,
    color: Palette.text,
    fontSize: Type.cardTitle,
  },

  shapeBtn: { marginTop: 6 },

  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  navSecondary: { paddingVertical: 10, paddingHorizontal: 8 },
  navPrimary: { paddingVertical: 12, paddingHorizontal: 36 },
  needGoal: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.caption,
    textAlign: 'center',
    marginBottom: 10,
  },

  close: { position: 'absolute', top: 14, right: 20 },
});
