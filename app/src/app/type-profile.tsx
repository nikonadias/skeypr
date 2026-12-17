import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Screen, ScreenTitle } from '@/components/Screen';
import { BackLink } from '@/components/ui/BackLink';
import { GhostButton, PrimaryButton } from '@/components/ui/Buttons';
import { Pressable } from '@/components/ui/Press';
import {
  CLARITY_KEY,
  LETTER_DESC_KEY,
  LETTER_LEARN_KEY,
  LETTER_NAME_KEY,
  LETTER_PLAN_KEY,
  PAIRS,
  STATEMENTS,
  isComplete,
  scoreAnswers,
  useSaveTypeProfile,
  useTypeProfile,
  type Answer,
  type Answers,
  type TypeProfile,
  type TypeResult,
} from '@/lib/typeProfile';
import { selectionFeedback } from '@/services/haptics';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * The type questionnaire (modal route `/type-profile`): an intro, thirty two
 * statements one at a time, then the result: four letters, how clear each
 * one is, how the person tends to learn and how to plan their time around
 * it. Every answer is saved as it is given, so it can be left and picked up.
 * See src/lib/typeProfile.ts for the pairs, the scoring and what was looked
 * up before writing it.
 */

const SCALE: Answer[] = [1, 2, 3, 4, 5];
const SCALE_KEY = { 1: 'tp.scale1', 2: 'tp.scale2', 3: 'tp.scale3', 4: 'tp.scale4', 5: 'tp.scale5' } as const;

function Intro({ resume, onStart }: { resume: boolean; onStart: () => void }) {
  const { t } = useLanguage();
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Text style={styles.introTitle}>{t('ty.introTitle')}</Text>
      <Text style={styles.sub}>{t('ty.intro1')}</Text>
      <View style={styles.pairList}>
        {PAIRS.map((p) => (
          <View key={p.id} style={styles.pairRow}>
            <Text style={styles.pairLetters}>
              {p.letters[0]} {p.letters[1]}
            </Text>
            <Text style={styles.pairText}>{t(`ty.pair.${p.id}`)}</Text>
          </View>
        ))}
      </View>
      <Text style={styles.sub}>{t('ty.intro2')}</Text>
      <Text style={styles.sub}>{t('ty.intro3')}</Text>
      <PrimaryButton style={styles.doneBtn} onPress={onStart} label={t(resume ? 'ty.resume' : 'ty.start')} />
    </ScrollView>
  );
}

function ResultView({ type, onRetake }: { type: TypeResult; onRetake: () => void }) {
  const { t } = useLanguage();
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Text style={styles.code}>{type.code}</Text>
      <Text style={styles.typeName}>{type.pairs.map((a) => t(LETTER_NAME_KEY(a.letter))).join(', ')}</Text>
      <Text style={styles.sub}>{t('ty.resultNote')}</Text>

      {type.pairs.map((a) => {
        const [first, second] = PAIRS.find((x) => x.id === a.pair)!.letters;
        const towardFirst = a.letter === first;
        return (
          <View key={a.pair} style={styles.axisCard}>
            <View style={styles.axisRow}>
              <Text style={[styles.axisPole, towardFirst && styles.axisPoleOn]}>{t(LETTER_NAME_KEY(first))}</Text>
              <Text style={styles.clarity}>{t(CLARITY_KEY(a.clarity))}</Text>
              <Text style={[styles.axisPole, styles.axisPoleRight, !towardFirst && styles.axisPoleOn]}>{t(LETTER_NAME_KEY(second))}</Text>
            </View>
            <View style={styles.track}>
              <View style={[styles.fill, towardFirst ? { right: '50%', width: `${Math.max(4, a.strength * 50)}%` } : { left: '50%', width: `${Math.max(4, a.strength * 50)}%` }]} />
              <View style={styles.centreTick} />
            </View>
            <Text style={styles.axisDesc}>{t(LETTER_DESC_KEY(a.letter))}</Text>
          </View>
        );
      })}

      <View style={styles.axisCard}>
        <Text style={styles.sectionTitle}>{t('ty.learnTitle')}</Text>
        {type.pairs.map((a) => (
          <View key={a.pair} style={styles.lineRow}>
            <Text style={styles.lineLetter}>{a.letter}</Text>
            <Text style={styles.lineText}>{t(LETTER_LEARN_KEY(a.letter))}</Text>
          </View>
        ))}
      </View>

      <View style={styles.axisCard}>
        <Text style={styles.sectionTitle}>{t('ty.planTitle')}</Text>
        {type.pairs.map((a) => (
          <View key={a.pair} style={styles.lineRow}>
            <Text style={styles.lineLetter}>{a.letter}</Text>
            <Text style={styles.lineText}>{t(LETTER_PLAN_KEY(a.letter))}</Text>
          </View>
        ))}
      </View>

      <PrimaryButton style={styles.doneBtn} onPress={() => router.back()} label={t('tp.done')} />
      <GhostButton style={styles.retakeBtn} onPress={onRetake} label={t('tp.retake')} />
    </ScrollView>
  );
}

/** The flow proper. Mounted once the stored profile is known, so state starts from it. */
function Quiz({ initial }: { initial: TypeProfile | null }) {
  const { t } = useLanguage();
  const save = useSaveTypeProfile();
  const [answers, setAnswers] = useState<Answers>(() => initial?.answers ?? {});
  const answered = Object.keys(answers).length;
  // A finished profile opens on its result; anything else opens on the intro.
  const [stage, setStage] = useState<'intro' | 'quiz' | 'result'>(() => (initial && isComplete(initial.answers) ? 'result' : 'intro'));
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
    void save(next);
    if (index < STATEMENTS.length - 1) {
      setIndex(index + 1);
      return;
    }
    if (isComplete(next)) setStage('result');
  };

  const retake = () => {
    setAnswers({});
    void save({});
    setIndex(0);
    setStage('intro');
  };

  if (stage === 'result' && isComplete(answers)) {
    return (
      <Screen>
        <ScreenTitle>{t('ty.title')}</ScreenTitle>
        <ResultView type={scoreAnswers(answers)} onRetake={retake} />
        <BackLink float onPress={() => router.back()} label={t('common.close')} />
      </Screen>
    );
  }

  if (stage === 'intro') {
    return (
      <Screen>
        <ScreenTitle>{t('ty.title')}</ScreenTitle>
        <Intro resume={answered > 0} onStart={() => setStage('quiz')} />
        <BackLink float onPress={() => router.back()} label={t('common.close')} />
      </Screen>
    );
  }

  return (
    <Screen>
      <ScreenTitle>{t('ty.title')}</ScreenTitle>
      <Text style={styles.stepLine}>{t('tp.progress').replace('{n}', String(index + 1)).replace('{total}', String(STATEMENTS.length))}</Text>
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${((index + 1) / STATEMENTS.length) * 100}%` }]} />
      </View>

      <View style={styles.body}>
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
                testID={`ty-answer-${v}`}>
                <Text style={[styles.scaleNum, on && styles.scaleTextOn]}>{v}</Text>
                <Text style={[styles.scaleLabel, on && styles.scaleTextOn]}>{t(SCALE_KEY[v])}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.navRow}>{index > 0 ? <BackLink style={styles.navSecondary} onPress={() => setIndex(index - 1)} /> : <View />}</View>
      <BackLink float onPress={() => router.back()} label={t('common.close')} />
    </Screen>
  );
}

export default function TypeProfileScreen() {
  const { profile, loaded } = useTypeProfile();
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
  sub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 21 },

  introTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 26, marginTop: 4 },
  pairList: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 14, gap: 12 },
  pairRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  pairLetters: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle, width: 44, letterSpacing: 2 },
  pairText: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, lineHeight: 20 },

  statementCard: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 20, minHeight: 130, justifyContent: 'center' },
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
  typeName: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitleSm, textAlign: 'center' },
  axisCard: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 14, gap: 8 },
  axisRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  axisPole: { flex: 1, fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  axisPoleRight: { textAlign: 'right' },
  axisPoleOn: { fontFamily: Fonts.serifBold, color: Palette.text },
  clarity: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  track: { height: 8, borderRadius: 4, backgroundColor: Palette.ink15, overflow: 'hidden' },
  fill: { position: 'absolute', top: 0, bottom: 0, backgroundColor: Palette.green },
  centreTick: { position: 'absolute', left: '50%', top: 0, bottom: 0, width: 1, backgroundColor: Palette.ink40 },
  axisDesc: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 19 },
  sectionTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitleSm },
  lineRow: { flexDirection: 'row', gap: 10 },
  lineLetter: { fontFamily: Fonts.serifBold, color: Palette.green, fontSize: Type.body, width: 16 },
  lineText: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, lineHeight: 20 },
  doneBtn: { marginTop: 6 },
  retakeBtn: { marginTop: 2 },
});
