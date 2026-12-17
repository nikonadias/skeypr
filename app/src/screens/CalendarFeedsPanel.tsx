import { useRouter } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackLink } from '@/components/ui/BackLink';
import { MoreInfo } from '@/components/ui/MoreInfo';
import { Notice } from '@/components/ui/Notice';
import { hoursSinceSync, isValidFeedUrl, normalizeFeedUrl, syncState, type CalendarFeed } from '@/services/calendarFeeds';
import { holidayFeedUrl, presetsInOrder, regionalPreset, type HolidayPreset } from '@/services/holidayCalendars';
import { importEventsFromICS } from '@/services/icsImport';
import { featureOn } from '@/lib/releaseChannel';
import { formatRelative } from '@/services/outreachHelpers';
import { useAppleHealth } from '@/state/AppleHealthContext';
import { useCalendar } from '@/state/CalendarContext';
import { useCalendarFeeds } from '@/state/CalendarFeedsContext';
import { useDeviceCalendars } from '@/state/DeviceCalendarsContext';
import { useGoogleCalendar } from '@/state/GoogleCalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useLinkedCalendars, type LinkedState } from '@/state/LinkedCalendarsContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

const PASTE_COLOR = '#6FB7FF';

/** Words a person might type for a ready made calendar that its own label does not hold. */
const PRESET_WORDS: Record<string, string> = {
  us: 'united states america usa american holidays',
  mx: 'mexico mexican holidays',
  hn: 'honduras holidays',
  sv: 'el salvador holidays',
  do: 'dominican republic holidays',
  co: 'colombia holidays',
  ar: 'argentina holidays',
  es: 'spain spanish espana holidays',
  br: 'brazil brasil holidays',
  uk: 'united kingdom britain england holidays',
  ca: 'canada holidays',
  jewish: 'hebrew judaism holidays',
  christian: 'christianity easter christmas holidays',
  islamic: 'muslim islam ramadan eid holidays',
};
/** Lower case, accents off, so "mexico" finds "México". */
const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * One source of calendars as one row: its name, a short count, and its
 * switches behind a tap (Eli, 2026-11-17: the screen showed every source and
 * every calendar at once and was "a bit overwhelming").
 */
function Section({ id, title, summary, open, onToggle, children }: { id: string; title: string; summary: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Pressable onPress={onToggle} style={styles.sectionHead} accessibilityRole="button" accessibilityState={{ expanded: open }} testID={`section-${id}`}>
        <Text style={styles.sectionTitle}>{title}</Text>
        <Text style={styles.sectionSummary} numberOfLines={1}>
          {summary}
        </Text>
        <Text style={styles.sectionMark}>{open ? '▾' : '▸'}</Text>
      </Pressable>
      {open ? <View style={styles.sectionBody}>{children}</View> : null}
    </View>
  );
}

/**
 * Connected calendars. At the top, one search box adds a calendar: type a
 * name (a country's holidays, a faith's calendar, Google, Outlook) or paste a
 * link (Eli, 2026-11-17: "make that into a search box"). Under it, each
 * source the person has is one row with a count that opens on a tap.
 *
 * A feed added once STAYS current: Skeypr refreshes stale feeds on launch and
 * on every return to the foreground, and every row shows when it last
 * updated so "up to date" is distinguishable from "quietly broken".
 *
 * `embedded` drops the safe area, the title and the Done link, so the same
 * panel sits inside the Connect hub's Calendars segment (Eli, 2026-10-31:
 * "in the connect tab lets combine those two together").
 */
export function CalendarFeedsPanel({ embedded = false, onDone }: { embedded?: boolean; onDone?: () => void } = {}) {
  const router = useRouter();
  const { t, lang } = useLanguage();
  const { events, addEvent } = useCalendar();
  const { feeds, syncing, dataFrozen, addFeed, removeFeed, syncFeed, syncAll } = useCalendarFeeds();
  const device = useDeviceCalendars();
  const google = useGoogleCalendar();
  const linked = useLinkedCalendars();
  const health = useAppleHealth();

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const isOpen = (id: string) => !!openSections[id];
  const toggle = (id: string) => setOpenSections((was) => ({ ...was, [id]: !was[id] }));
  const [pasteText, setPasteText] = useState('');
  const [busy, setBusy] = useState(false);
  const [presetBusy, setPresetBusy] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const describe = (feed: CalendarFeed): string => {
    if (syncing.includes(feed.id)) return t('feeds.syncing');
    const state = syncState(feed);
    if (state === 'error') return t('feeds.errorState');
    if (state === 'never') return t('feeds.never');
    const hours = hoursSinceSync(feed);
    if (hours !== null && hours < 1) return t('feeds.justNow');
    return t('feeds.updated').replace('{when}', formatRelative(feed.lastSyncedAt as string, new Date(), lang));
  };

  const summarize = (added: number, skipped: number): string => {
    if (added === 0) return skipped > 0 ? t('feeds.upToDate') : t('imp.noUpcoming');
    return t(added === 1 ? 'imp.importedOne' : 'imp.importedMany').replace('{n}', String(added));
  };

  // The paste-the-text path stays for feeds behind a login or an offline
  // export; it is a one-off import, not a subscription, and says so.
  const importPasted = () => {
    const ics = pasteText.trim();
    if (!ics) return;
    setStatus('');
    setError('');
    const res = importEventsFromICS({ ics, color: PASTE_COLOR, existing: events, addEvent });
    setStatus(`${summarize(res.added, res.skipped)}, ${t('feeds.pasteOneOff')}`);
    setPasteText('');
  };

  const addLink = async (link: string) => {
    setBusy(true);
    setStatus('');
    setError('');
    try {
      const res = await addFeed(link);
      if (!res.ok) {
        setError(res.error === 'invalid-url' ? t('feeds.invalidUrl') : (res.error ?? t('imp.error')));
        return;
      }
      setStatus(summarize(res.added, res.skipped));
      setQuery('');
    } finally {
      setBusy(false);
    }
  };

  const presets = presetsInOrder();
  const home = regionalPreset();
  const hasPreset = (p: HolidayPreset) => feeds.some((f) => f.url === normalizeFeedUrl(holidayFeedUrl(p.googleId)));
  const addPreset = async (p: HolidayPreset) => {
    if (hasPreset(p)) return;
    setPresetBusy(p.key);
    setStatus('');
    setError('');
    try {
      const res = await addFeed(holidayFeedUrl(p.googleId), p.label);
      if (!res.ok) setError(res.error ?? t('imp.error'));
      else setStatus(`${p.label}: ${summarize(res.added, res.skipped)}`);
    } finally {
      setPresetBusy(null);
    }
  };

  const connectLinked = (s: LinkedState) => {
    if (!s.provider.consent) return void s.connect();
    Alert.alert(t(s.provider.consent.title), t(s.provider.consent.body), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('feeds.linkedConnect').replace('{name}', s.provider.name), onPress: () => void s.connect() },
    ]);
  };

  // What the search box offers: every ready made calendar, every account not
  // signed in yet, and the link itself when what was typed is one.
  type Hit = { key: string; label: string; done?: boolean; busy?: boolean; run: () => void };
  const typed = query.trim();
  const isLink = /^(https?|webcal):\/\//i.test(typed);
  const hits: Hit[] = [];
  if (isLink) {
    hits.push({ key: 'link', label: t('feeds.linkRow'), busy, run: () => (isValidFeedUrl(typed) ? void addLink(typed) : setError(t('feeds.invalidUrl'))) });
  } else {
    const want = plain(typed);
    const matches = (label: string, words = '') => !want || plain(`${label} ${words}`).includes(want);
    if (device.supported && device.permission !== 'granted' && matches(t('feeds.phoneTitle'), 'iphone icloud apple calendar'))
      hits.push({ key: 'device', label: t('feeds.phoneConnect'), run: () => void device.connect() });
    if (google.available && !google.connected && matches(t('feeds.googleTitle'), 'gmail'))
      hits.push({ key: 'google', label: t('feeds.googleTitle'), run: () => void google.connect() });
    for (const s of linked)
      if (!s.connected && matches(s.provider.name)) hits.push({ key: `linked-${s.provider.key}`, label: s.provider.name, run: () => connectLinked(s) });
    for (const p of presets)
      if (matches(p.label, `${p.key} ${p.regions.join(' ')} ${PRESET_WORDS[p.key] ?? ''}`))
        hits.push({ key: `preset-${p.key}`, label: p.label, done: hasPreset(p), busy: presetBusy === p.key, run: () => void addPreset(p) });
  }
  const showHits = searching || typed.length > 0;

  const confirmRemove = (feed: CalendarFeed) => {
    Alert.alert(t('feeds.removeConfirm'), t('feeds.removeBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('feeds.remove'), style: 'destructive', onPress: () => removeFeed(feed.id) },
    ]);
  };

  const body = (
    <ScrollView contentContainerStyle={embedded ? styles.bodyEmbedded : styles.body} keyboardShouldPersistTaps="handled">
      {!embedded ? (
        <View style={styles.header}>
          <Text style={styles.title}>{t('feeds.title')}</Text>
          <BackLink onPress={onDone ?? (() => router.back())} label={t('common.done')} />
        </View>
      ) : null}

      {dataFrozen ? <Notice tone="warn" title={t('feeds.frozenTitle')} body={t('feeds.frozenBody')} /> : null}

      <Text style={styles.hint}>{t('feeds.sub')}</Text>

      {/* Add a calendar: one box. A name finds it, a link connects it. */}
      <TextInput
        value={query}
        onChangeText={(v) => {
          setQuery(v);
          setError('');
        }}
        onFocus={() => setSearching(true)}
        onBlur={() => setSearching(false)}
        onSubmitEditing={() => (isLink ? hits[0]?.run() : undefined)}
        placeholder={t('feeds.searchPlaceholder')}
        placeholderTextColor={Palette.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
        accessibilityLabel={t('feeds.searchPlaceholder')}
        testID="calendar-search"
        style={styles.input}
      />
      {showHits ? (
        <View style={styles.hits}>
          {hits.length === 0 ? <Text style={styles.empty}>{t('feeds.searchNone')}</Text> : null}
          {hits.map((h) => (
            <Pressable key={h.key} onPress={h.run} disabled={h.done || h.busy || presetBusy !== null} style={styles.hitRow} accessibilityRole="button" testID={h.key}>
              <Text style={styles.hitName} numberOfLines={1}>
                {h.label}
              </Text>
              {h.busy ? <ActivityIndicator color={Palette.textDim} /> : <Text style={[styles.hitAction, h.done && styles.hitDone]}>{h.done ? `${t('feeds.added')} ✓` : t('feeds.addAction')}</Text>}
            </Pressable>
          ))}
        </View>
      ) : null}
      {!!status && <Text style={styles.status}>{status}</Text>}
      {!!error && <Text style={styles.error}>{error}</Text>}

      {/* Calendar links, each showing its own freshness. */}
      {feeds.length > 0 ? (
        <Section id="links" title={t('feeds.linksTitle')} summary={String(feeds.length)} open={isOpen('links')} onToggle={() => toggle('links')}>
          {feeds.map((feed) => (
            <View key={feed.id} style={styles.feedRow}>
              <View style={[styles.dot, { backgroundColor: feed.color }]} />
              <View style={styles.feedBody}>
                <Text style={styles.feedName}>{feed.label}</Text>
                <Text style={[styles.feedState, syncState(feed) === 'error' && styles.feedStateBad]}>{describe(feed)}</Text>
              </View>
              {syncing.includes(feed.id) ? (
                <ActivityIndicator color={Palette.textDim} />
              ) : (
                <Pressable hitSlop={8} onPress={() => void syncFeed(feed.id)}>
                  <Text style={styles.feedAction}>{t('feeds.refresh')}</Text>
                </Pressable>
              )}
              <Pressable hitSlop={8} onPress={() => confirmRemove(feed)}>
                <Text style={styles.feedRemove}>{t('feeds.remove')}</Text>
              </Pressable>
            </View>
          ))}
          <Pressable onPress={() => void syncAll()} hitSlop={6}>
            <Text style={styles.refreshAll}>{t('feeds.refreshAll')}</Text>
          </Pressable>
          <Text style={styles.autoNote}>{t('feeds.autoNote')}</Text>
        </Section>
      ) : null}

      {/* The calendars already on this iPhone: iCloud and every Google, Exchange or
          Outlook account iOS holds. Read only, one switch each, no import. */}
      {device.supported ? (
        <Section
          id="device"
          title={t('feeds.phoneTitle')}
          summary={device.permission !== 'granted' ? t('feeds.notConnected') : t('feeds.countOn').replace('{on}', String(device.calendars.filter((c) => device.selected.includes(c.id)).length)).replace('{n}', String(device.calendars.length))}
          open={isOpen('device')}
          onToggle={() => toggle('device')}>
          {device.permission !== 'granted' ? (
            <>
              <Pressable style={styles.btn} onPress={() => void device.connect()} testID="device-connect">
                <Text style={styles.btnText}>{t('feeds.phoneConnect')}</Text>
              </Pressable>
              {device.permission === 'denied' ? <Text style={styles.empty}>{t('feeds.phoneDenied')}</Text> : null}
            </>
          ) : device.calendars.length === 0 ? (
            <Text style={styles.empty}>{t('feeds.phoneNone')}</Text>
          ) : (
            <>
              {device.calendars.map((c) => {
                const on = device.selected.includes(c.id);
                return (
                  <View key={c.id} style={styles.feedRow} testID={`device-${c.id}`}>
                    <View style={[styles.dot, { backgroundColor: c.color }]} />
                    <View style={styles.feedBody}>
                      <Text style={styles.feedName}>{c.title}</Text>
                      <Text style={styles.feedState}>{c.account}</Text>
                    </View>
                    <Switch
                      value={on}
                      onValueChange={(v) => void device.setSelected(v ? [...device.selected, c.id] : device.selected.filter((x) => x !== c.id))}
                      trackColor={{ true: Palette.greenDeep, false: Palette.surface4 }}
                      thumbColor={Palette.text}
                    />
                  </View>
                );
              })}
              <Text style={styles.autoNote}>{device.syncing ? t('feeds.syncing') : device.last ? t('feeds.phoneSynced').replace('{n}', String(device.last.added + device.last.kept)) : ''}</Text>
            </>
          )}
        </Section>
      ) : null}

      {/* Google Calendar signed in directly, for accounts that are not on this phone. */}
      {google.available ? (
        <Section
          id="google"
          title={t('feeds.googleTitle')}
          summary={!google.connected ? t('feeds.notConnected') : t('feeds.countOn').replace('{on}', String(google.calendars.filter((c) => google.selected.includes(c.id)).length)).replace('{n}', String(google.calendars.length))}
          open={isOpen('google')}
          onToggle={() => toggle('google')}>
          {!google.connected ? (
            <Pressable style={styles.btn} onPress={() => void google.connect()} testID="google-calendar-connect">
              <Text style={styles.btnText}>{t('feeds.googleConnect')}</Text>
            </Pressable>
          ) : (
            <>
              {google.calendars.map((c) => {
                const on = google.selected.includes(c.id);
                return (
                  <View key={c.id} style={styles.feedRow}>
                    <View style={[styles.dot, { backgroundColor: c.color }]} />
                    <View style={styles.feedBody}>
                      <Text style={styles.feedName}>{c.title}</Text>
                    </View>
                    <Switch
                      value={on}
                      onValueChange={(v) => void google.setSelected(v ? [...google.selected, c.id] : google.selected.filter((x) => x !== c.id))}
                      trackColor={{ true: Palette.greenDeep, false: Palette.surface4 }}
                      thumbColor={Palette.text}
                    />
                  </View>
                );
              })}
              <Text style={styles.autoNote}>{google.syncing ? t('feeds.syncing') : google.total !== null ? t('feeds.googleSynced').replace('{n}', String(google.total)) : ''}</Text>
              <Pressable onPress={() => void google.disconnect()} hitSlop={6} testID="google-calendar-disconnect">
                <Text style={styles.refreshAll}>{t('feeds.googleDisconnect')}</Text>
              </Pressable>
            </>
          )}
          {google.error ? <Text style={styles.error}>{`${t('feeds.googleFailed')} (${google.error})`}</Text> : null}
        </Section>
      ) : null}

      {/* Outlook, Notion and whatever comes next: one sign in, one switch per calendar. */}
      {linked.map((s) => (
        <Section
          key={s.provider.key}
          id={`linked-${s.provider.key}`}
          title={s.provider.name}
          summary={!s.connected ? t('feeds.notConnected') : t('feeds.countOn').replace('{on}', String(s.calendars.filter((c) => s.selected.includes(c.id)).length)).replace('{n}', String(s.calendars.length))}
          open={isOpen(`linked-${s.provider.key}`)}
          onToggle={() => toggle(`linked-${s.provider.key}`)}>
          {!s.connected ? (
            <Pressable style={styles.btn} onPress={() => connectLinked(s)} testID={`linked-${s.provider.key}-connect`}>
              <Text style={styles.btnText}>{t('feeds.linkedConnect').replace('{name}', s.provider.name)}</Text>
            </Pressable>
          ) : (
            <>
              {s.calendars.length === 0 ? <Text style={styles.empty}>{t('feeds.linkedNone')}</Text> : null}
              {s.calendars.map((c) => (
                <View key={c.id} style={styles.feedRow}>
                  <View style={[styles.dot, { backgroundColor: c.color }]} />
                  <View style={styles.feedBody}>
                    <Text style={styles.feedName}>{c.title}</Text>
                  </View>
                  <Switch
                    value={s.selected.includes(c.id)}
                    onValueChange={(v) => void s.setSelected(v ? [...s.selected, c.id] : s.selected.filter((x) => x !== c.id))}
                    trackColor={{ true: Palette.greenDeep, false: Palette.surface4 }}
                    thumbColor={Palette.text}
                  />
                </View>
              ))}
              <Text style={styles.autoNote}>{s.syncing ? t('feeds.syncing') : s.total !== null ? t('feeds.linkedSynced').replace('{n}', String(s.total)) : ''}</Text>
              <Pressable onPress={() => void s.disconnect()} hitSlop={6} testID={`linked-${s.provider.key}-disconnect`}>
                <Text style={styles.refreshAll}>{t('feeds.linkedDisconnect').replace('{name}', s.provider.name)}</Text>
              </Pressable>
            </>
          )}
          {s.error ? <Text style={styles.error}>{`${t('feeds.linkedFailed').replace('{name}', s.provider.name)} (${s.error})`}</Text> : null}
        </Section>
      ))}

      {/* Apple Health: one switch. What it may read is managed in iOS, never here.
          Only in builds that carry HealthKit (beta and test). Wherever the
          binary links it the block is drawn, named Apple Health, so the use is
          visible on any device (App Review 2026-11-06, guideline 2.5.1): where
          there is no Health store the switch gives way to one line saying so.
          The store build links no HealthKit and shows nothing here. */}
      {featureOn('health') ? (
      <View style={styles.linked} testID="health-block">
        <Text style={styles.label}>{t('feeds.healthName')}</Text>
        {health.available ? (
          <>
            <View style={styles.feedRow}>
              <View style={styles.feedBody}>
                <Text style={styles.feedName}>{t('feeds.healthShow')}</Text>
              </View>
              <Switch
                value={health.on}
                onValueChange={(v) => void (v ? health.turnOn() : health.turnOff())}
                trackColor={{ true: Palette.greenDeep, false: Palette.surface4 }}
                thumbColor={Palette.text}
                testID="health-switch"
              />
            </View>
            <Text style={styles.autoNote}>{t('feeds.healthSub')}</Text>
            {health.on && health.shown.length === 0 ? <Text style={styles.autoNote}>{t('feeds.healthEmpty')}</Text> : null}
            {health.failed ? <Text style={styles.error}>{t('feeds.healthFailed')}</Text> : null}
          </>
        ) : (
          <Text style={styles.autoNote}>{t('feeds.healthUnavailable')}</Text>
        )}
      </View>
      ) : null}

      {/* A calendar that only exists as a file or behind a login: pasted once. */}
      <Section id="paste" title={t('feeds.pasteTitle')} summary="" open={isOpen('paste')} onToggle={() => toggle('paste')}>
        <TextInput
          value={pasteText}
          onChangeText={setPasteText}
          placeholder="BEGIN:VCALENDAR…"
          placeholderTextColor={Palette.textMuted}
          multiline
          style={[styles.input, styles.multiline]}
        />
        <Pressable style={[styles.btn, !pasteText.trim() && styles.btnOff]} onPress={importPasted} disabled={!pasteText.trim()}>
          <Text style={styles.btnText}>{t('imp.button')}</Text>
        </Pressable>
      </Section>

      <MoreInfo label={t('imp.helpTitle')} text={`${t('feeds.connectors')}\n\n${t('imp.help')}`} />
    </ScrollView>
  );

  if (embedded) return <View style={styles.flex}>{body}</View>;
  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      {body}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  flex: { flex: 1 },
  body: { padding: 24, gap: 12, paddingBottom: 48 },
  bodyEmbedded: { paddingHorizontal: 18, paddingTop: 4, gap: 12, paddingBottom: 140 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 24 },
  hint: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 20 },
  empty: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, lineHeight: 20, fontStyle: 'italic' },
  linked: { gap: 12 },
  hits: { gap: 2, backgroundColor: Palette.surface1, borderRadius: Radius.card, paddingVertical: 4 },
  hitRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 14 },
  hitName: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  hitAction: { fontFamily: Fonts.serifBold, color: Palette.green, fontSize: Type.caption },
  hitDone: { color: Palette.textMuted, fontFamily: Fonts.serif },
  section: { gap: 10 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: Palette.card, borderRadius: Radius.card, paddingVertical: 14, paddingHorizontal: 14 },
  sectionTitle: { flex: 1, fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  sectionSummary: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  sectionMark: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, width: 14, textAlign: 'center' },
  sectionBody: { gap: 10, paddingLeft: 10 },
  feedRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: Palette.card, borderRadius: Radius.card, paddingVertical: 12, paddingHorizontal: 14 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  feedBody: { flex: 1, gap: 2 },
  feedName: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  feedState: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  feedStateBad: { color: '#FF8700' },
  feedAction: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  feedRemove: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  refreshAll: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption, textAlign: 'center' },
  autoNote: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, textAlign: 'center', lineHeight: 16 },
  label: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, marginTop: 6 },
  input: { backgroundColor: Palette.surface1, borderRadius: Radius.card, padding: 14, color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.body },
  multiline: { minHeight: 90, textAlignVertical: 'top' },
  btn: { backgroundColor: Palette.greenDeep, borderRadius: 16, paddingVertical: 15, alignItems: 'center', marginTop: 8 },
  btnOff: { opacity: 0.6 },
  btnText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.cardTitle },
  status: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body, textAlign: 'center' },
  error: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body, textAlign: 'center' },
});
