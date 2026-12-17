import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { Screen, ScreenTitle } from '@/components/Screen';
import { BackLink } from '@/components/ui/BackLink';
import { GhostButton, PrimaryButton } from '@/components/ui/Buttons';
import { selectionFeedback } from '@/services/haptics';
import {
  AXES,
  POLE_DESC_KEY,
  POLE_NAME_KEY,
  STATEMENTS,
  isComplete,
  scoreAnswers,
  useSaveTimeProfile,
  useTimeProfile,
  type Answer,
  type Answers,
  type TimeProfile,
  type TimeType,
} from '@/lib/timeProfile';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * The time type questionnaire (modal route `/time-profile`): one statement
 * at a time, five answers, sixteen statements, then the result. Answers
 * persist when the last one is given; backing out before that keeps the
 * previous profile. See src/lib/timeProfile.ts for the axes and the scoring.
 */

const SCALE: Answer[] = [1, 2, 3, 4, 5];
const SCALE_KEY = {
  1: 'tp.scale1',
  2: 'tp.scale2',
  3: 'tp.scale3',
  4: 'tp.scale4',
  5: 'tp.scale5',
} as const;

function ResultView({ type, onRetake }: { type: TimeType; onRetake: () => void }) {
  const { t } = useLanguage();
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Text style={styles.code}>{type.code}</Text>
      <Text style={styles.typeName}>{type.axes.map((a) => t(POLE_NAME_KEY[a.pole])).join(', ')}</Text>
      <Text style={styles.sub}>{t('tp.resultSub')}</Text>

      {type.axes.map((a) => {
        const axis = AXES.find((x) => x.id === a.axis)!;
        const [first, second] = axis.poles;
        const towardFirst = a.pole === first;
        return (
          <View key={a.axis} style={styles.axisCard}>
            <View style={styles.axisRow}>
              <Text style={[styles.axisPole, towardFirst && styles.axisPoleOn]}>{t(POLE_NAME_KEY[first])}</Text>
              <Text style={[styles.axisPole, styles.axisPoleRight, !towardFirst && styles.axisPoleOn]}>{t(POLE_NAME_KEY[second])}</Text>
            </View>
            <View style={styles.track}>
              <View
                style={[
                  styles.fill,
                  towardFirst
                    ? { right: '50%', width: `${Math.max(4, a.strength * 50)}%` }
                    : { left: '50%', width: `${Math.max(4, a.strength * 50)}%` },
                ]}
              />
              <View style={styles.centreTick} />
            </View>
            <Text style={styles.axisDesc}>{t(POLE_DESC_KEY[a.pole])}</Text>
          </View>
        );
      })}

      <PrimaryButton style={styles.doneBtn} onPress={() => router.back()} label={t('tp.done')} />
      <GhostButton style={styles.retakeBtn} onPress={onRetake} label={t('tp.retake')} />
    </ScrollView>
  );
}

/** The flow proper. Mounted once the stored profile is known, so state starts from it. */
function Quiz({ initial }: { initial: TimeProfile | null }) {
  const { t } = useLanguage();
  const save = useSaveTimeProfile();
  const [answers, setAnswers] = useState<Answers>(() => initial?.answers ?? {});
  // A finished profile opens on its result; an unfinished one resumes where it stopped.
  const [showResult, setShowResult] = useState(() => !!initial && isComplete(initial.answers));
  const [index, setIndex] = useState(() => {
    if (!initial || isComplete(initial.answers)) return 0;
    const i = STATEMENTS.findIndex((s) => !initial.answers[s.id]);
    return i < 0 ? 0 : i;
  });

  const statement = STATEMENTS[Math.min(index, STATEMENTS.length - 1)]!;
  const current = answers[statement.id];

  const answer = (value: Answer) => {
    selectionFeedback();
    const next = { ...answers, [statement.id]: value };
    setAnswers(next);
    if (index < STATEMENTS.length - 1) {
      setIndex(index + 1);
      return;
    }
    if (isComplete(next)) {
      void save(next);
      setShowResult(true);
    }
  };

  const retake = () => {
    setAnswers({});
    setIndex(0);
    setShowResult(false);
  };

  if (showResult && isComplete(answers)) {
    return (
      <Screen>
        <ScreenTitle>{t('tp.result')}</ScreenTitle>
        <ResultView type={scoreAnswers(answers)} onRetake={retake} />
        <BackLink float onPress={() => router.back()} label={t('common.close')} />
      </Screen>
    );
  }

  return (
    <Screen>
      <ScreenTitle>{t('tp.title')}</ScreenTitle>
      <Text style={styles.stepLine}>
        {t('tp.progress').replace('{n}', String(index + 1)).replace('{total}', String(STATEMENTS.length))}
      </Text>
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${((index + 1) / STATEMENTS.length) * 100}%` }]} />
      </View>

      <View style={styles.body}>
        {index === 0 && !current ? <Text style={styles.sub}>{t('tp.intro')}</Text> : null}
        <View style={styles.statementCard}>
          <Text style={styles.statement}>{t(statement.key)}</Text>
        </View>
        <View style={styles.scale}>
          {SCALE.map((v) => {
            const on = current === v;
            return (
              <Pressable
                key={v}
                style={[styles.scaleBtn, on && styles.scaleBtnOn]}
                onPress={() => answer(v)}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                testID={`tp-answer-${v}`}>
                <Text style={[styles.scaleNum, on && styles.scaleTextOn]}>{v}</Text>
                <Text style={[styles.scaleLabel, on && styles.scaleTextOn]}>{t(SCALE_KEY[v])}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.navRow}>
        {index > 0 ? <BackLink style={styles.navSecondary} onPress={() => setIndex(index - 1)} /> : <View />}
      </View>
      <BackLink float onPress={() => router.back()} label={t('common.close')} />
    </Screen>
  );
}

export default function TimeProfileScreen() {
  const { profile, loaded } = useTimeProfile();
  if (!loaded)
    return (
      <Screen>
        <View />
      </Screen>
    );
  return <Quiz initial={profile} />;
}

const styles = StyleSheet.create({
  stepLine: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, textAlign: 'center', marginBottom: 6 },
  progressTrack: { height: 3, marginHorizontal: 18, borderRadius: 2, backgroundColor: Palette.ink15, overflow: 'hidden' },
  progressFill: { height: 3, backgroundColor: Palette.green },
  body: { paddingTop: 14, paddingHorizontal: 18, gap: 14, paddingBottom: 40 },
  sub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 20 },

  statementCard: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 20, minHeight: 120, justifyContent: 'center' },
  statement: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle, lineHeight: 28, textAlign: 'center' },

  scale: { gap: 8 },
  scaleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: Radius.card,
    backgroundColor: Palette.surface2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Palette.ink15,
  },
  scaleBtnOn: { backgroundColor: Palette.greenDeep, borderColor: Palette.greenDeep },
  scaleNum: { fontFamily: Fonts.serifBold, color: Palette.textDim, fontSize: Type.cardTitleSm, width: 18, textAlign: 'center' },
  scaleLabel: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  scaleTextOn: { color: Palette.onAccent },

  navRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingVertical: 12 },
  navSecondary: { paddingVertical: 10, paddingHorizontal: 8 },

  code: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 44, textAlign: 'center', letterSpacing: 6, marginTop: 6 },
  typeName: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle, textAlign: 'center' },
  axisCard: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 14, gap: 8 },
  axisRow: { flexDirection: 'row', justifyContent: 'space-between' },
  axisPole: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  axisPoleRight: { textAlign: 'right' },
  axisPoleOn: { fontFamily: Fonts.serifBold, color: Palette.text },
  track: { height: 8, borderRadius: 4, backgroundColor: Palette.ink15, overflow: 'hidden' },
  fill: { position: 'absolute', top: 0, bottom: 0, backgroundColor: Palette.green },
  centreTick: { position: 'absolute', left: '50%', top: 0, bottom: 0, width: 1, backgroundColor: Palette.ink40 },
  axisDesc: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 19 },
  doneBtn: { marginTop: 6 },
  retakeBtn: { marginTop: 2 },
});
