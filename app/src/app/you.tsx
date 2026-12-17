import { LETTER_NAME_KEY, isComplete as typeIsComplete, scoreAnswers as scoreType, useTypeProfile } from '@/lib/typeProfile';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { HeptagonRadar } from '@/components/geometry/HeptagonRadar';
import { selectionFeedback } from '@/services/haptics';
import { Screen, ScreenTitle } from '@/components/Screen';
import { BackLink } from '@/components/ui/BackLink';
import type { Element, ReminderCategory, Signal, SignalNotification } from '@/lib/types';
import { EditableList, ElementsEditor, newId, SignalsEditor } from '@/screens/SettingsView';
import { getWeekEnd, getWeekStart } from '@/lib/calendarUtils';
import { featureOn } from '@/lib/releaseChannel';
import { POLE_NAME_KEY, useTimeProfile } from '@/lib/timeProfile';
import type { TransKey } from '@/lib/translations';
import {
  aggregateWeekHours,
  meetsInWeek,
  plannedWeeklyHours,
  round1,
  sessionKindTotalsInWeek,
} from '@/services/weekHours';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useOutreach } from '@/state/OutreachContext';
import { useRamble } from '@/state/RambleContext';
import { useReminders } from '@/state/RemindersContext';
import { useSessions } from '@/state/SessionsContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';
import type { SessionKind } from '@/types/sessions';

/**
 * "Your Data" (route `/you`) — the show-users-where-their-week-goes hub.
 * Four sections, all fed by real stores:
 *  a) Where your week went — hours per Element THIS WEEK from calendar events
 *     AND tracked sessions (services/weekHours.ts), planned-vs-actual bars,
 *     with planned-vs-actual bars.
 *  b) Goals — structured goals (element + weekly target, via /questionnaire)
 *     get a progress bar against actual hours; free-text goals list plainly.
 *  c) People this week — outreach 'meet' touches + contacts.
 *  d) Activities — this week's sessions grouped by kind.
 */

const KIND_KEYS: Record<SessionKind, TransKey> = {
  assignment: 'sessions.kind.assignment',
  study: 'sessions.kind.study',
  commute: 'sessions.kind.commute',
  workout: 'sessions.kind.workout',
  shift: 'sessions.kind.shift',
  other: 'sessions.kind.other',
};

/**
 * Your Data, Your Week (the categories' planned hours) and Categories (event
 * and reminder buckets) are one screen with three segments. Habits is gone
 * and Sessions has its own card in Utilities (Eli, 2026-10-31).
 */
type YouTab = 'data' | 'week' | 'categories';
const YOU_TABS: { key: YouTab; label: TransKey }[] = [
  { key: 'data', label: 'you.title' },
  { key: 'week', label: 'you.yourWeek' },
  { key: 'categories', label: 'you.categories' },
];

/** The Elements editor, with its CRUD against the calendar store. */
function YourWeekPanel() {
  const { elements, setElements } = useCalendar();
  const addElement = (d: { name: string; color: string }) =>
    setElements((prev) => [
      ...prev,
      {
        id: newId(),
        name: d.name,
        color: d.color,
        desc: '',
        schedules: [{ id: newId(), activeDays: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], timeRanges: [{ startTime: '09:00', endTime: '17:00' }] }],
      } as Element,
    ]);
  const editElement = (eid: string, u: Partial<Element>) => setElements((prev) => prev.map((e) => (e.id === eid ? { ...e, ...u } : e)));
  const deleteElement = (eid: string) => setElements((prev) => prev.filter((e) => e.id !== eid));
  return <ElementsEditor elements={elements} onAdd={addElement} onEdit={editElement} onDelete={deleteElement} />;
}

/** Event categories (signals) and reminder categories, stacked. */
function CategoriesPanel() {
  const { t } = useLanguage();
  const { signals, setSignals } = useCalendar();
  const { categories, addCategory, updateCategory, deleteCategory } = useReminders();
  const addSignal = (d: { name: string; color: string; desc?: string; notifications?: SignalNotification[] }) =>
    setSignals((prev) => [...prev, { id: newId(), name: d.name, color: d.color, desc: d.desc ?? '', notifications: d.notifications ?? [] } as Signal]);
  const editSignal = (sid: string, u: Partial<Signal>) => setSignals((prev) => prev.map((s) => (s.id === sid ? { ...s, ...u } : s)));
  const deleteSignal = (sid: string) => setSignals((prev) => prev.filter((s) => s.id !== sid));
  return (
    <ScrollView contentContainerStyle={styles.editors}>
      <SignalsEditor signals={signals} onAdd={addSignal} onEdit={editSignal} onDelete={deleteSignal} />
      <EditableList
        title={t('settings.reminderCategories')}
        subtitle={t('settings.remindersSub')}
        items={categories}
        shape="circle"
        onAdd={(d) => addCategory({ name: d.name, color: d.color } as Omit<ReminderCategory, 'id'>)}
        onEdit={updateCategory}
        onDelete={deleteCategory}
      />
    </ScrollView>
  );
}

function SegmentBar({
  tab,
  setTab,
  t,
}: {
  tab: YouTab;
  setTab: (next: YouTab) => void;
  t: (key: TransKey) => string;
}) {
  return (
    <View style={styles.segment}>
      {YOU_TABS.map((s) => {
        const active = s.key === tab;
        return (
          <Pressable
            key={s.key}
            onPress={() => {
              selectionFeedback();
              setTab(s.key);
            }}
            style={[styles.segmentItem, active && styles.segmentItemOn]}
            hitSlop={6}>
            <Text style={[styles.segmentText, active && styles.segmentTextOn]} numberOfLines={1}>
              {t(s.label)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function SectionCard({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{title}</Text>
      {sub ? <Text style={styles.cardSub}>{sub}</Text> : null}
      {children}
    </View>
  );
}

function Bar({ pct, color }: { pct: number; color: string }) {
  return (
    <View style={styles.track}>
      <View style={[styles.fill, { width: `${Math.round(Math.min(1, Math.max(0, pct)) * 100)}%`, backgroundColor: color }]} />
    </View>
  );
}

export default function YouScreen() {
  const { t } = useLanguage();
  // ?tab=habits / ?tab=time so the old /habits and /sessions deep links, and
  // anything that linked to them, still land where the user expects.
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<YouTab>(params.tab === 'week' || params.tab === 'categories' ? params.tab : 'data');
  const { events, elements } = useCalendar();
  const { sessions } = useSessions();
  const { contacts } = useOutreach();
  const { goals } = useRamble();
  const { profile: typeProfile } = useTypeProfile();
  const typeStarted = !!typeProfile && Object.keys(typeProfile.answers).length > 0;
  const typeResult = useMemo(() => (typeProfile && typeIsComplete(typeProfile.answers) ? scoreType(typeProfile.answers) : null), [typeProfile]);
  const timeType = useTimeProfile().type;

  const weekStart = useMemo(() => getWeekStart(new Date()), []);
  const weekEnd = useMemo(() => getWeekEnd(new Date()), []);

  // a) events + sessions → actual hours per Element (pure, tested helper).
  const actualByElement = useMemo(
    () => aggregateWeekHours({ events, sessions, weekStart, weekEnd }),
    [events, sessions, weekStart, weekEnd],
  );

  const elementRows = useMemo(
    () =>
      elements
        .map((el) => ({
          id: el.id,
          name: el.name,
          color: el.color,
          planned: round1(plannedWeeklyHours(el)),
          actual: round1(actualByElement[el.id]?.totalHours ?? 0),
        }))
        .filter((r) => r.planned > 0 || r.actual > 0),
    [elements, actualByElement],
  );

  // b) goals vs actuals.
  const hasStructure = goals.some((g) => g.elementId || g.targetHoursPerWeek);
  const elementById = useMemo(() => new Map(elements.map((el) => [el.id, el])), [elements]);

  // c) people.
  const meets = useMemo(() => meetsInWeek(contacts, weekStart, weekEnd), [contacts, weekStart, weekEnd]);

  // d) activities.
  const kindTotals = useMemo(
    () => sessionKindTotalsInWeek(sessions, weekStart, weekEnd),
    [sessions, weekStart, weekEnd],
  );
  const activityHours = round1(kindTotals.reduce((sum, k) => sum + k.hours, 0));
  const activityCount = kindTotals.reduce((sum, k) => sum + k.count, 0);

  if (tab !== 'data') {
    return (
      <Screen>
        <ScreenTitle>{t('you.title')}</ScreenTitle>
        <SegmentBar tab={tab} setTab={setTab} t={t} />
        {tab === 'week' ? <YourWeekPanel /> : <CategoriesPanel />}
        {/* Eli, 2026-11-03: the back button stays up here on every tab; from a tab it returns to Your Data. */}
        <BackLink float onPress={() => setTab('data')} />
      </Screen>
    );
  }

  return (
    <Screen>
      <ScreenTitle>{t('you.title')}</ScreenTitle>
      <SegmentBar tab={tab} setTab={setTab} t={t} />
      <ScrollView contentContainerStyle={styles.list}>
        {!hasStructure && (
          <Pressable style={styles.cta} onPress={() => router.push('/questionnaire')}>
            <Text style={styles.ctaTitle}>{t('you.setupCta')}</Text>
            <Text style={styles.ctaSub}>{t('you.setupCtaSub')}</Text>
          </Pressable>
        )}

        {/* Your type: the four classic pairs, how you tend to learn, how to plan around it (Eli, 2026-11-18). */}
        <SectionCard title={t('you.typeSection')}>
          {typeResult ? (
            <>
              <Text style={styles.typeCode}>{typeResult.code}</Text>
              <Text style={styles.typeName}>{typeResult.pairs.map((a) => t(LETTER_NAME_KEY(a.letter))).join(', ')}</Text>
            </>
          ) : (
            <Text style={styles.empty}>{t('you.typeEmpty')}</Text>
          )}
          <Pressable style={styles.linkBtn} onPress={() => router.push('/type-profile' as Href)} testID="you-type">
            <Text style={styles.linkBtnText}>{t(typeResult ? 'you.typeOpen' : typeStarted ? 'you.typeResume' : 'you.typeTake')}</Text>
          </Pressable>
        </SectionCard>

        {/* Time type: sixteen statements, four letters, feeds what the agent suggests. Early feature. */}
        {featureOn('timeType') && (
        <SectionCard title={t('you.timeTypeSection')}>
          {timeType ? (
            <>
              <Text style={styles.typeCode}>{timeType.code}</Text>
              <Text style={styles.typeName}>{timeType.axes.map((a) => t(POLE_NAME_KEY[a.pole])).join(', ')}</Text>
            </>
          ) : (
            <Text style={styles.empty}>{t('you.timeTypeEmpty')}</Text>
          )}
          <Pressable style={styles.linkBtn} onPress={() => router.push('/time-profile' as Href)} testID="you-time-type">
            <Text style={styles.linkBtnText}>{timeType ? t('you.redoQuiz') : t('you.takeQuiz')}</Text>
          </Pressable>
        </SectionCard>
        )}

        {/* a) Where your week went */}
        <SectionCard title={t('you.weekSection')} sub={t('you.weekSub')}>
          {elementRows.length === 0 ? (
            <Text style={styles.empty}>{t('you.weekEmpty')}</Text>
          ) : (
            <View style={styles.radarWrap}>
              <HeptagonRadar
                axes={elementRows.map((r) => ({
                  id: r.id,
                  color: r.color,
                  actual: r.actual,
                  planned: r.planned,
                }))}
              />
              {/* Categories aside rather than around the chart: at seven
                  spokes there is no room for names inside without collisions,
                  and the numbers tie each row back to its spoke. */}
              <View style={styles.radarLegend}>
                {elementRows.map((r, i) => (
                  <View key={r.id} style={styles.legendRow}>
                    <Text style={styles.legendIndex}>{i + 1}</Text>
                    <View style={[styles.swatch, { backgroundColor: r.color }]} />
                    <Text style={styles.legendName} numberOfLines={1}>
                      {r.name}
                    </Text>
                    <Text style={styles.legendValue}>
                      {r.actual}h
                      <Text style={styles.rowValueDim}>{r.planned > 0 ? ` / ${r.planned}h` : ''}</Text>
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          )}
        </SectionCard>

        {/* b) Goals */}
        <SectionCard title={t('you.goalsSection')}>
          {goals.length === 0 && <Text style={styles.empty}>{t('you.goalsEmpty')}</Text>}
          {goals.map((g) => {
            const el = g.elementId ? elementById.get(g.elementId) : undefined;
            const target = g.targetHoursPerWeek ?? 0;
            const isStructured = !!el && target > 0;
            const actual = el ? round1(actualByElement[el.id]?.totalHours ?? 0) : 0;
            return (
              <Pressable key={g.id} style={styles.row} onPress={() => router.push('/goals' as Href)}>
                <View style={styles.rowTop}>
                  {el && <View style={[styles.swatch, { backgroundColor: el.color }]} />}
                  <Text style={styles.rowName}>{g.text}</Text>
                  {isStructured && (
                    <Text style={styles.rowValue}>
                      {actual}h<Text style={styles.rowValueDim}> / {target}h</Text>
                    </Text>
                  )}
                </View>
                {isStructured && (
                  <>
                    <Bar pct={actual / target} color={el.color} />
                    <Text style={styles.rowMeta}>
                      {t('you.goalProgress')
                        .replace('{a}', String(actual))
                        .replace('{t}', String(target))}
                    </Text>
                  </>
                )}
              </Pressable>
            );
          })}
          <Pressable style={styles.linkBtn} onPress={() => router.push('/goals' as Href)} testID="you-goals">
            <Text style={styles.linkBtnText}>{t('you.openGoals')}</Text>
          </Pressable>
          <Pressable style={styles.linkBtn} onPress={() => router.push('/questionnaire')}>
            <Text style={styles.linkBtnText}>{t('you.setupGoals')}</Text>
          </Pressable>
        </SectionCard>

        {/* c) People this week: gone with contacts and lists (Eli, 2026-11-18). */}

        {/* d) Activities */}
        <SectionCard title={t('you.activitiesSection')} sub={t('you.activitiesSub')}>
          {kindTotals.length === 0 ? (
            <Text style={styles.empty}>{t('you.activitiesEmpty')}</Text>
          ) : (
            <>
              <Text style={styles.statLine}>
                {t('you.totalHours').replace('{h}', String(activityHours))}
                <Text style={styles.rowValueDim}>
                  {'  ·  '}
                  {t(activityCount === 1 ? 'you.sessionsOne' : 'you.sessionsMany').replace(
                    '{n}',
                    String(activityCount),
                  )}
                </Text>
              </Text>
              {kindTotals.map((k) => (
                <View key={k.kind} style={styles.row}>
                  <View style={styles.rowTop}>
                    <Text style={styles.rowName}>{t(KIND_KEYS[k.kind])}</Text>
                    <Text style={styles.rowValue}>
                      {round1(k.hours)}h
                      <Text style={styles.rowValueDim}>
                        {'  '}
                        {t(k.count === 1 ? 'you.sessionsOne' : 'you.sessionsMany').replace(
                          '{n}',
                          String(k.count),
                        )}
                      </Text>
                    </Text>
                  </View>
                  <Bar pct={activityHours > 0 ? k.hours / activityHours : 0} color={Palette.green} />
                </View>
              ))}
            </>
          )}
          <Pressable style={styles.linkBtn} onPress={() => router.push('/sessions')}>
            <Text style={styles.linkBtnText}>{t('you.openSessions')}</Text>
          </Pressable>
        </SectionCard>
      </ScrollView>

      <BackLink float onPress={() => router.back()} label={t('common.done')} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  editors: { paddingBottom: 120, gap: 12 },
  list: { paddingTop: 8, paddingHorizontal: 18, gap: 14, paddingBottom: 60 },

  cta: { backgroundColor: Palette.greenDeep, borderRadius: 16, padding: 16, gap: 6 },
  // On the green card the ink is the accent ink in both appearances (black on green read as a smudge in light).
  ctaTitle: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.cardTitle },
  ctaSub: { fontFamily: Fonts.serif, color: Palette.onAccent, opacity: 0.85, fontSize: Type.body, lineHeight: 19 },

  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 16, gap: 10 },
  cardTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  cardSub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption, marginTop: -6 },

  adherence: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitleSm },
  adherenceSummary: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption, lineHeight: 17 },

  row: { gap: 5 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  swatch: { width: 12, height: 12, borderRadius: 3 },
  radarWrap: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 4 },
  radarLegend: { flex: 1, gap: 7 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  legendIndex: {
    width: 12,
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.caption,
    textAlign: 'right',
  },
  legendName: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption },
  legendValue: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption },
  rowName: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  rowValue: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  rowValueDim: { fontFamily: Fonts.serif, color: Palette.textDim },
  rowMeta: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },

  track: { height: 6, borderRadius: 3, backgroundColor: 'rgba(0,0,0,0.35)', overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3 },

  statLine: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  personRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },

  empty: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, fontStyle: 'italic' },

  typeCode: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 30, letterSpacing: 5 },
  typeName: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  linkBtn: { alignSelf: 'flex-start', marginTop: 2 },
  linkBtnText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },

  close: { position: 'absolute', top: 14, right: 20 },
  segment: {
    flexDirection: 'row',
    gap: 6,
    marginHorizontal: 18,
    marginBottom: 4,
    padding: 3,
    backgroundColor: Palette.surface1,
    borderRadius: Radius.pill,
  },
  segmentItem: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    alignItems: 'center',
  },
  segmentItemOn: { backgroundColor: Palette.greenDeep },
  segmentText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  segmentTextOn: { color: Palette.onAccent, fontFamily: Fonts.serifBold },
});
