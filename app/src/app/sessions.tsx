import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackLink } from '@/components/ui/BackLink';
import { PrimaryButton } from '@/components/ui/Buttons';
import {
  applySuggestion,
  suggestAdjustments,
  type TuneSuggestion,
} from '@/services/elementTuner';
import { getAutoTuneElementIds, setAutoTuneElement } from '@/services/elementTunerPrefs';
import {
  estimateFor,
  formatApproxMs,
  formatDurationMs,
  summarizeStats,
  computeStats,
} from '@/services/sessionStats';
import { type TransKey } from '@/lib/translations';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useSessions } from '@/state/SessionsContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';
import { SESSION_KINDS, sessionDurationMs, type Session, type SessionKind } from '@/types/sessions';

/**
 * Sessions — student time tracking (route `skeyprapp://sessions`).
 * Start/stop a big timer for assignments/study/commutes/workouts, see how long
 * each kind of work USUALLY takes ("Psych essays: usually ~2.5h"), and accept
 * the element auto-tuner's schedule suggestions.
 */

const KIND_KEYS: Record<SessionKind, TransKey> = {
  assignment: 'sessions.kind.assignment',
  study: 'sessions.kind.study',
  commute: 'sessions.kind.commute',
  workout: 'sessions.kind.workout',
  shift: 'sessions.kind.shift',
  other: 'sessions.kind.other',
};

function fmtClockDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function fmtWhen(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

// ---------------------------------------------------------------------------
// Activity status line
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Timer (start/stop)
// ---------------------------------------------------------------------------

function TimerCard() {
  const { t } = useLanguage();
  const { sessions, activeSession, startSession, stopSession, updateSession } = useSessions();
  // Eli, 2026-11-18: "the person should be entering their own title for the
  // session and then whatever titles they input we will keep in memory and
  // then they can keep on using it". The six preset kinds and the tag field
  // are gone from the form. A session's title is also its tag, so "usually
  // takes" is worked out per title; every new one is filed as kind 'other'.
  const kind: SessionKind = 'other';
  const [note, setNote] = useState('');
  const [label, setLabel] = useState('');
  // Wall-clock sampled at 1 Hz while a session runs (cheap: one Text updates).
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!activeSession) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [activeSession]);

  /** Titles the person has typed before, most recent first, each once. */
  const pastTitles = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (let i = sessions.length - 1; i >= 0 && out.length < 12; i--) {
      const s = sessions[i]!;
      // Only titles typed on this form: it is the one place title and tag match.
      if (!s.label || s.courseOrTag !== s.label) continue;
      const key = s.label.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(s.label.trim());
    }
    return out;
  }, [sessions]);
  const title = label.trim();
  const estimate = useMemo(
    () => (title ? estimateFor(sessions, { kind, tag: title }) : null),
    [sessions, kind, title],
  );

  if (activeSession) {
    const elapsed = Math.max(0, nowMs - new Date(activeSession.startedAt).getTime());
    return (
      <View style={styles.timerCard}>
        <Text style={styles.timerKind}>
          {t(KIND_KEYS[activeSession.kind])}
          {activeSession.courseOrTag ? ` · ${activeSession.courseOrTag}` : ''}
        </Text>
        <Text style={styles.timerLabel}>{activeSession.label}</Text>
        <Text style={styles.timerBig}>{fmtClockDuration(elapsed)}</Text>
        {/* Notes while it runs: what the call was about, who said what. Filed by the agent afterwards. */}
        {(activeSession.notes ?? []).map((n) => (
          <Text key={n.at} style={styles.noteLine}>
            <Text style={styles.noteAt}>{new Date(n.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} </Text>
            {n.text}
          </Text>
        ))}
        <View style={styles.noteRow}>
          <TextInput
            style={[styles.input, styles.noteInput]}
            placeholder={t('sessions.noteHint')}
            placeholderTextColor={Palette.textMuted}
            value={note}
            onChangeText={setNote}
            multiline
            testID="session-note"
          />
          <Pressable
            onPress={() => {
              const text = note.trim();
              if (!text) return;
              updateSession(activeSession.id, { notes: [...(activeSession.notes ?? []), { at: new Date().toISOString(), text }] });
              setNote('');
            }}
            style={styles.applyBtn}
            hitSlop={6}
            testID="session-note-add">
            <Text style={styles.applyText}>{t('common.add')}</Text>
          </Pressable>
        </View>
        <PrimaryButton style={styles.stopBtn} onPress={() => stopSession(activeSession.id)} label={t('sessions.stop')} />
      </View>
    );
  }

  const start = () => {
    if (!title) return;
    startSession({ kind, label: title, courseOrTag: title });
    setLabel('');
  };

  return (
    <View style={styles.timerCard}>
      <TextInput
        style={styles.input}
        placeholder={t('sessions.labelPlaceholder')}
        placeholderTextColor={Palette.textMuted}
        value={label}
        onChangeText={setLabel}
        returnKeyType="go"
        onSubmitEditing={start}
        testID="session-title"
      />
      {pastTitles.length > 0 ? (
        <View style={styles.chipRow}>
          {pastTitles.map((p) => {
            const on = p.toLowerCase() === title.toLowerCase();
            return (
              <Pressable key={p} style={[styles.chip, on && styles.chipOn]} onPress={() => setLabel(p)} accessibilityRole="button" testID={`session-title-${p}`}>
                <Text style={[styles.chipText, on && styles.chipTextOn]} numberOfLines={1}>
                  {p}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {estimate && (
        <Text style={styles.estimateHint}>
          {title}: {t('sessions.usually')} {formatApproxMs(estimate.ms)} ({estimate.count} {t('sessions.tracked')})
        </Text>
      )}
      <PrimaryButton onPress={start} disabled={!title} label={t('sessions.start')} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Element auto-adjust suggestions
// ---------------------------------------------------------------------------

function TunerSection() {
  const { t } = useLanguage();
  const { elements, setElements } = useCalendar();
  const { sessions } = useSessions();
  const [autoIds, setAutoIds] = useState<Set<string>>(new Set());
  const [autoLoaded, setAutoLoaded] = useState(false);

  useEffect(() => {
    getAutoTuneElementIds().then((ids) => {
      setAutoIds(ids);
      setAutoLoaded(true);
    });
  }, []);

  const suggestions = useMemo(
    () => suggestAdjustments(elements, sessions),
    [elements, sessions],
  );

  const apply = useCallback(
    (s: TuneSuggestion) => {
      setElements((prev) => prev.map((el) => (el.id === s.elementId ? applySuggestion(el, s) : el)));
    },
    [setElements],
  );

  // Full-auto elements: silently apply their suggestions once prefs are known.
  useEffect(() => {
    if (!autoLoaded) return;
    for (const s of suggestions) if (autoIds.has(s.elementId)) apply(s);
  }, [autoLoaded, autoIds, suggestions, apply]);

  const visible = suggestions.filter((s) => !autoIds.has(s.elementId));
  if (visible.length === 0) return null;

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{t('sessions.tuneups.title')}</Text>
      {visible.map((s) => (
        <View key={`${s.elementId}_${s.scheduleId}`} style={styles.card}>
          <Text style={styles.cardName}>{s.elementName}</Text>
          <Text style={styles.cardBody}>{s.message}</Text>
          <View style={styles.rowBetween}>
            <Pressable style={styles.applyBtn} onPress={() => apply(s)}>
              <Text style={styles.applyText}>
                {t('sessions.tuneups.setTo')} {s.trackedMedianMinutes} min
              </Text>
            </Pressable>
            <View style={styles.autoRow}>
              <Text style={styles.autoText}>{t('sessions.tuneups.autoApply')}</Text>
              <Switch
                value={autoIds.has(s.elementId)}
                onValueChange={async (v) => setAutoIds(new Set(await setAutoTuneElement(s.elementId, v)))}
                trackColor={{ true: Palette.green }}
              />
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

// ---------------------------------------------------------------------------
// History grouped by tag
// ---------------------------------------------------------------------------

function HistorySection() {
  const { t } = useLanguage();
  const { sessions, deleteSession, updateSession } = useSessions();
  // The notes go to the Skeypr agent as one text through the Add sheet, which
  // already runs anything shared with it: people become contacts, follow ups
  // become reminders, the rest lands in the journal.
  const fileNotes = (s: Session) => {
    const lines = (s.notes ?? []).map((n) => n.text);
    if (!lines.length) return;
    updateSession(s.id, { notesFiledAt: new Date().toISOString() });
    router.push({ pathname: '/add', params: { text: `Notes from my ${s.label} session on ${fmtWhen(s.startedAt)}. File each item where it belongs: ${lines.join(' | ')}` } });
  };

  const groups = useMemo(() => {
    const closed = sessions.filter((s) => s.endedAt);
    const map = new Map<string, Session[]>();
    for (const s of closed) {
      const key = (s.courseOrTag ?? '').trim().toLowerCase() || t(KIND_KEYS[s.kind]);
      map.set(key, [...(map.get(key) ?? []), s]);
    }
    return [...map.entries()]
      .map(([name, list]) => ({
        name,
        list: list.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)),
        stats: computeStats(list),
      }))
      .sort((a, b) => (a.list[0].startedAt < b.list[0].startedAt ? 1 : -1));
  }, [sessions, t]);

  if (groups.length === 0) {
    return (
      <Text style={styles.empty}>{t('sessions.empty')}</Text>
    );
  }

  const confirmDelete = (s: Session) =>
    Alert.alert(t('sessions.deleteSession'), `${s.label} · ${fmtWhen(s.startedAt)}`, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: () => deleteSession(s.id) },
    ]);

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{t('sessions.history')}</Text>
      {groups.map((g) => (
        <View key={g.name} style={styles.card}>
          <Text style={styles.cardName}>{g.name}</Text>
          {g.stats && <Text style={styles.groupStats}>{summarizeStats(g.stats)}</Text>}
          {g.list.slice(0, 8).map((s) => {
            const d = sessionDurationMs(s);
            return (
              <View key={s.id}>
                <Pressable style={styles.rowBetween} onLongPress={() => confirmDelete(s)}>
                  <Text style={styles.rowLabel} numberOfLines={1}>
                    {s.label}
                    {s.source !== 'manual' ? ` · ${s.source}` : ''}
                  </Text>
                  <Text style={styles.rowMeta}>
                    {fmtWhen(s.startedAt)} · {d !== null ? formatDurationMs(d) : ''}
                  </Text>
                </Pressable>
                {s.notes?.length ? (
                  <View style={styles.rowBetween}>
                    <Text style={styles.rowMeta}>{t('sessions.notesN').replace('{n}', String(s.notes.length))}</Text>
                    <Pressable onPress={() => fileNotes(s)} hitSlop={6} testID={`file-notes-${s.id}`}>
                      <Text style={[styles.rowMeta, s.notesFiledAt ? null : styles.fileLink]}>{t(s.notesFiledAt ? 'sessions.notesFiled' : 'sessions.fileNotes')}</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          })}
          {g.list.length > 8 && (
            <Text style={styles.rowMeta}>
              {t('sessions.olderN').replace('{n}', String(g.list.length - 8))}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

/**
 * `embedded` drops the standalone chrome — safe area, screen title and the
 * Done link — so this can sit inside the combined Your-data screen's segment,
 * which owns the title and the way back. Exported for that screen; the route
 * below still renders the full-chrome version.
 */
export function SessionsPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useLanguage();
  const Frame = embedded ? View : SafeAreaView;
  return (
    <Frame style={styles.root} edges={embedded ? undefined : ['top']}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {!embedded && <Text style={styles.title}>{t('sessions.title')}</Text>}
        <Text style={styles.sub}>{t('sessions.subtitle')}</Text>
        <TimerCard />
        <TunerSection />
        <HistorySection />
      </ScrollView>
      {!embedded && (
        <BackLink float onPress={() => router.back()} label={t('common.done')} />
      )}
    </Frame>
  );
}

/**
 * Sessions is its own tool again (Eli, 2026-10-31: the Utilities card opened
 * Your Data and then went blank, because this route still redirected to a
 * segment Your Data no longer has). The route renders the panel with its own
 * chrome; quick-record's "open sessions" and Your Data's link both land here.
 */
export default function SessionsRoute() {
  return <SessionsPanel />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  scroll: { paddingTop: 12, paddingHorizontal: 18, gap: 12, paddingBottom: 120 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22, marginTop: 24 },
  sub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  activityLine: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  activityConf: { color: Palette.textMuted },

  timerCard: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 16, gap: 10 },
  timerKind: { fontFamily: Fonts.serif, color: Palette.ink80, fontSize: Type.caption },
  timerLabel: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  timerBig: {
    fontFamily: Fonts.display,
    color: Palette.text,
    fontSize: 44,
    textAlign: 'center',
    paddingVertical: 8,
  },
  stopBtn: { backgroundColor: '#5a1010' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    backgroundColor: Palette.surface3,
  },
  chipOn: { backgroundColor: Palette.greenDeep },
  chipText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  chipTextOn: { color: Palette.onAccent },
  input: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
  },
  estimateHint: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  noteLine: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, lineHeight: 17 },
  noteAt: { color: Palette.textMuted },
  noteRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-end' },
  noteInput: { flex: 1, maxHeight: 90 },
  fileLink: { color: Palette.green, fontFamily: Fonts.serifBold },

  section: { gap: 10, marginTop: 8 },
  sectionTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 14, gap: 8 },
  cardName: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.cardTitleSm },
  cardBody: { fontFamily: Fonts.serif, color: Palette.ink80, fontSize: Type.caption },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  applyBtn: {
    backgroundColor: Palette.greenDeep,
    borderRadius: Radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  applyText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.caption },
  autoRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  autoText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  smallBtn: {
    backgroundColor: Palette.surface2,
    borderRadius: Radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  smallBtnText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  dangerRow: { alignItems: 'flex-start', paddingVertical: 0, marginTop: 4 },
  dangerText: { fontSize: Type.caption },

  groupStats: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  rowLabel: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  rowMeta: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  empty: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: Type.body,
    fontStyle: 'italic',
    textAlign: 'center',
    marginTop: 12,
  },

  close: { position: 'absolute', top: 14, right: 20 },
});
