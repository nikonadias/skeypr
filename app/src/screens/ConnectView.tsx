import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { Alert, Linking, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { useRouter } from 'expo-router';

import { DAILY_BUDGETS, levelOf, MCP_SERVER_URL, type ConnectActivity, type ConnectionSummary, type DeviceSummary, type Level, type Resource } from '@/ai/connectClient';
import { getConsent } from '@/ai/privacy';
import { Screen, ScreenTitle } from '@/components/Screen';
import { MoreInfo } from '@/components/ui/MoreInfo';
import type { TransKey } from '@/lib/translations';
import { formatRelative } from '@/services/outreachHelpers';
import { useAuth } from '@/state/AuthContext';
import { useConnect, type ApproveOutcome, type GatedOutcome } from '@/state/ConnectContext';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Connect — its own tab now, not a card buried in Settings. Everything about
 * letting an assistant reach the calendar lives here: the address to paste, who
 * is connected, what each one has done, and the switch to cut any of them off.
 *
 * Every state has words. Signed out, Skeypr AI off, nothing connected, and the
 * live list — a person should never have to guess whether something out there
 * can see their week.
 */

/** The Grok Bot template link, once Eli publishes one; the button hides until then. */
const BOT_TEMPLATE_URL = process.env.EXPO_PUBLIC_SKEYPR_BOT_TEMPLATE_URL ?? '';

/** Tool names an assistant can call, in words a person would use. */
const TOOL_WORDS: Record<string, TransKey> = {
  get_week: 'connect.act.read',
  find_items: 'connect.act.search',
  list_proposals: 'connect.act.list',
  propose_event: 'connect.act.suggest',
  propose_reminder: 'connect.act.suggest',
  propose_move: 'connect.act.suggest',
  propose_delete: 'connect.act.suggest',
  propose_complete: 'connect.act.suggest',
  identity_challenge: 'connect.act.other',
  prove_identity: 'connect.act.other',
};

/** The Know Your Agent line under an assistant's name. */
function kyaKey(c: ConnectionSummary): TransKey {
  const id = c.identity;
  if (!id) return 'connect.kya.none';
  if (id.verified) return 'connect.kya.verified';
  if (id.registered) return 'connect.kya.registered';
  if (id.signatureValid) return 'connect.kya.keyOnly';
  return 'connect.kya.failed';
}

/** How an approval that did not land is explained. Cancel says nothing — it was a decision. */
const OUTCOME_WORDS: Record<Exclude<ApproveOutcome['status'], 'approved' | 'cancelled'>, TransKey> = {
  expired: 'connect.approveExpired',
  timeout: 'connect.approveExpired',
  failed: 'connect.approveFailed',
  unavailable: 'connect.approveUnavailable',
  no_device: 'connect.approveNoDevice',
};

export function ConnectView({ embedded = false }: { embedded?: boolean } = {}) {
  const { t, lang } = useLanguage();
  const auth = useAuth();
  const connect = useConnect();
  const [cloudOn, setCloudOn] = useState<boolean | null>(null);
  const [showHow, setShowHow] = useState(false);
  const [copied, setCopied] = useState(false);
  const [openLog, setOpenLog] = useState<string | null>(null);
  const [logLines, setLogLines] = useState<ConnectActivity[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [palmBusy, setPalmBusy] = useState(false);
  const [palmNote, setPalmNote] = useState<TransKey | null>(null);

  useEffect(() => {
    let alive = true;
    void getConsent().then((c) => {
      if (alive) setCloudOn(c.skeyprCloud);
    });
    return () => {
      alive = false;
    };
  }, [auth.status]);

  // The tab about assistants is where being told about them makes sense:
  // iOS asks its permission sheet here, once, and the token goes to the relay.
  const enablePush = connect.enablePush;
  useEffect(() => {
    if (auth.status === 'signedIn') void enablePush();
  }, [auth.status, enablePush]);

  const copyAddress = () => {
    void Clipboard.setStringAsync(MCP_SERVER_URL).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const confirmDisconnect = (family: string, name: string) => {
    Alert.alert(t('connect.disconnectTitle').replace('{name}', name), t('connect.disconnectBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('connect.disconnect'), style: 'destructive', onPress: () => void connect.disconnect(family) },
    ]);
  };

  const now = new Date();
  const ago = (ms: number) => formatRelative(new Date(ms).toISOString(), now, lang);

  const nameOf = (c: ConnectionSummary) => c.vendor?.known ? c.vendor.name : c.clientName;
  const viaLine = (c: ConnectionSummary) => {
    if (!c.vendor) return null;
    if (c.vendor.local) return t('connect.viaLocal');
    if (c.vendor.known) return t('connect.via').replace('{name}', c.vendor.name);
    return t('connect.viaUnverified').replace('{host}', c.vendor.host);
  };

  const toggleLog = async (family: string) => {
    if (openLog === family) {
      setOpenLog(null);
      return;
    }
    setOpenLog(family);
    setLogLines(await connect.activityFor(family));
  };

  const togglePaused = async (c: ConnectionSummary) => {
    setBusy(c.family);
    try {
      await connect.setPaused(c.family, !c.paused);
    } finally {
      setBusy(null);
    }
  };

  /** Say how a gated change ended, unless the person simply cancelled. */
  const explain = (title: string, outcome: GatedOutcome | 'scheduled') => {
    if (outcome === 'done' || outcome === 'cancelled' || outcome === 'approved') return;
    if (outcome === 'scheduled') {
      Alert.alert(title, t('connect.palm.removeScheduled'));
      return;
    }
    Alert.alert(title, t(OUTCOME_WORDS[outcome]));
  };

  /** Narrow is immediate. Widen is the person's signed yes: Face ID, and the palm when they turned it on. */
  const setLevel = async (c: ConnectionSummary, resource: Resource, level: Level) => {
    if (levelOf(c, resource).level === level) return;
    setBusy(c.family);
    try {
      const outcome = await connect.setLevel(c.family, resource, level);
      if (outcome.ok) return;
      if (outcome.reason === 'beyond_grant') {
        Alert.alert(t(`connect.resource.${resource}`), t('connect.beyondGrant'));
        return;
      }
      if (outcome.reason !== 'approval_required') return;
      const got = await connect.approve(outcome.kind, { family: c.family });
      if (got.status !== 'approved') {
        if (got.status !== 'cancelled') Alert.alert(nameOf(c), t(OUTCOME_WORDS[got.status]));
        return;
      }
      const again = await connect.setLevel(c.family, resource, level, got.id);
      if (!again.ok) Alert.alert(nameOf(c), t('connect.approveExpired'));
    } finally {
      setBusy(null);
    }
  };

  const confirmStopSharing = () => {
    Alert.alert(t('connect.shares.stopTitle'), t('connect.shares.stopBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('connect.shares.stop'), style: 'destructive', onPress: () => void connect.stopSharingContacts() },
    ]);
  };

  const confirmStopSharingNotes = () => {
    Alert.alert(t('connect.shares.stopNotesTitle'), t('connect.shares.stopNotesBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('connect.shares.stopNotes'), style: 'destructive', onPress: () => void connect.stopSharingNotes() },
    ]);
  };

  const bindPalm = async () => {
    setPalmBusy(true);
    setPalmNote(null);
    try {
      const result = await connect.bindPalm();
      if (result === 'expired') setPalmNote('connect.palm.expired');
      else if (result === 'failed') setPalmNote('connect.palm.failed');
      else if (result === 'unavailable') setPalmNote('connect.approveUnavailable');
    } finally {
      setPalmBusy(false);
    }
  };

  const confirmRemovePalm = () => {
    Alert.alert(t('connect.palm.removeTitle'), t('connect.palm.removeBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('connect.palm.remove'), style: 'destructive', onPress: () => void connect.removePalm().then((o) => explain(t('connect.palm.title'), o)) },
    ]);
  };

  const confirmRemovePhone = (d: DeviceSummary) => {
    Alert.alert(t('connect.phone.removeTitle').replace('{name}', d.name), d.deviceId === connect.thisDeviceId ? t('connect.phone.removeThisBody') : t('connect.phone.removeBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('connect.phone.remove'), style: 'destructive', onPress: () => void connect.removePhone(d.deviceId).then((o) => explain(d.name, o)) },
    ]);
  };

  const thisPhone = connect.devices.find((d) => d.deviceId === connect.thisDeviceId) ?? null;
  const thisPhoneWaiting = thisPhone?.status === 'pending';
  const router = useRouter();

  const nowMs = now.getTime();
  const daysUntil = (ms: number) => Math.ceil((ms - nowMs) / 86_400_000);

  const confirmPauseAll = () => {
    if (connect.allPaused) {
      void connect.pauseAll(false);
      return;
    }
    Alert.alert(t('connect.pauseAllTitle'), t('connect.pauseAllBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('connect.pauseAll'), onPress: () => void connect.pauseAll(true) },
    ]);
  };
  const confirmDisconnectAll = () => {
    Alert.alert(t('connect.disconnectAllTitle'), t('connect.disconnectAllBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('connect.disconnectAll'), style: 'destructive', onPress: () => void connect.disconnectAll() },
    ]);
  };
  const confirmClearDirections = () => {
    Alert.alert(t('connect.directions.clearTitle'), t('connect.directions.clearBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('connect.directions.clear'), style: 'destructive', onPress: () => void connect.setDirections('') },
    ]);
  };
  const exportLog = async () => {
    const ok = await connect.exportLog();
    if (!ok) Alert.alert(t('connect.export'), t('connect.exportFailed'));
  };

  let body: React.ReactNode;
  if (auth.status === 'unavailable') {
    body = <Text style={styles.mission}>{t('account.unavailable')}</Text>;
  } else if (auth.status !== 'signedIn') {
    body = <Text style={styles.mission}>{t('connect.signInFirst')}</Text>;
  } else if (cloudOn === false) {
    body = <Text style={styles.mission}>{t('connect.aiOff')}</Text>;
  } else {
    body = (
      <>
        {connect.allPaused ? (
          <View style={[styles.request, styles.pausedBanner]} testID="all-paused">
            <Text style={styles.bodyStrong}>{t('connect.allPaused')}</Text>
            <Pressable onPress={confirmPauseAll} style={styles.chip} hitSlop={4}>
              <Text style={styles.chipText}>{t('connect.resumeAll')}</Text>
            </Pressable>
          </View>
        ) : null}
        {connect.requests.map((r) => {
          const who = r.vendor.known ? r.vendor.name : r.vendor.local ? t('connect.viaLocal') : r.vendor.host;
          const canSuggest = r.scope.includes('calendar:propose');
          return (
            <View key={r.id} style={styles.request} testID={`request-${r.id}`}>
              <Text style={styles.bodyStrong}>{(r.vendor.known ? t('connect.request.title') : t('connect.request.titleUnverified')).replace('{name}', who)}</Text>
              {!r.vendor.known && !r.vendor.local ? <Text style={[styles.subtitle, styles.warn]}>{t('connect.request.callsItself').replace('{name}', r.clientName)}</Text> : null}
              <Text style={styles.subtitle}>{t(canSuggest ? 'connect.request.bodySuggest' : 'connect.request.bodyRead')}</Text>
              {r.scope.some((sc) => sc.startsWith('contacts:')) ? (
                <Text style={styles.subtitle}>{t(r.scope.includes('contacts:propose') ? 'connect.request.seesContacts' : 'connect.request.seesContactsRead')}</Text>
              ) : null}
              {r.scope.includes('notes:read') ? <Text style={[styles.subtitle, styles.warn]}>{t('connect.request.readsNotes')}</Text> : null}
              <Text style={[styles.subtitle, styles.faint]}>{t('connect.request.meta').replace('{asked}', ago(r.createdAt)).replace('{expires}', ago(r.expiresAt))}</Text>
              {thisPhoneWaiting ? <Text style={[styles.subtitle, styles.warn]}>{t('connect.phone.waiting').replace('{when}', ago(thisPhone!.activeAt))}</Text> : null}
              <View style={styles.controls}>
                <Pressable
                  onPress={() => void connect.approveRequest(r.id).then((o) => (o === 'gone' ? Alert.alert(who, t('connect.request.gone')) : explain(who, o)))}
                  disabled={thisPhoneWaiting}
                  style={[styles.chip, styles.chipPrimary]}
                  hitSlop={4}
                  testID={`approve-${r.id}`}
                >
                  <Text style={styles.chipText}>{t('connect.request.approve')}</Text>
                </Pressable>
                <Pressable onPress={() => void connect.denyRequest(r.id)} hitSlop={6} testID={`deny-${r.id}`}>
                  <Text style={styles.disconnect}>{t('connect.request.deny')}</Text>
                </Pressable>
              </View>
            </View>
          );
        })}

        {connect.connections.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.bodyStrong}>{t('connect.none')}</Text>
            <Text style={styles.subtitle}>{t('connect.noneSub')}</Text>
          </View>
        ) : (
          connect.connections.map((c) => {
            const via = viaLine(c);
            return (
              <View key={c.family} style={styles.row} testID={`connection-${c.family}`}>
                <View style={styles.rowHead}>
                  <View style={styles.rowBody}>
                    <View style={styles.nameLine}>
                      <Text style={styles.bodyStrong}>{nameOf(c)}</Text>
                      {c.paused ? (
                        <View style={styles.pill}>
                          <Text style={styles.pillText}>{t('connect.paused')}</Text>
                        </View>
                      ) : null}
                    </View>
                    {via ? <Text style={[styles.subtitle, !c.vendor?.known && !c.vendor?.local ? styles.warn : null]}>{via}</Text> : null}
                    <Text style={[styles.subtitle, c.identity?.verified ? styles.good : null]}>{t(kyaKey(c))}</Text>
                    <Text style={styles.subtitle}>
                      {c.lastUsedAt ? t('connect.lastUsed').replace('{when}', ago(c.lastUsedAt)) : t('connect.neverUsed')}
                    </Text>
                  </View>
                  <Pressable onPress={() => confirmDisconnect(c.family, nameOf(c))} hitSlop={8}>
                    <Text style={styles.disconnect}>{t('connect.disconnect')}</Text>
                  </Pressable>
                </View>

                <View style={styles.controls}>
                  <Pressable
                    onPress={() => void togglePaused(c)}
                    disabled={busy === c.family}
                    style={[styles.chip, c.paused ? styles.chipOn : null]}
                    hitSlop={4}
                    testID={`pause-${c.family}`}
                  >
                    <Text style={styles.chipText}>{c.paused ? t('connect.resume') : t('connect.pause')}</Text>
                  </Pressable>
                  <Pressable onPress={() => void toggleLog(c.family)} style={styles.chip} hitSlop={4} testID={`log-${c.family}`}>
                    <Text style={styles.chipText}>{openLog === c.family ? t('connect.logHide') : t('connect.log')}</Text>
                  </Pressable>
                </View>
                {/* Contacts and call notes are no longer offered to an assistant (Eli, 2026-11-18). */}
                {(['calendar'] as const)
                  .map((resource) => ({ resource, ...levelOf(c, resource) }))
                  .filter((r) => r.ceiling !== 'off')
                  .map(({ resource, ceiling, level }) => (
                    <View key={resource} style={styles.levelRow} testID={`levels-${resource}-${c.family}`}>
                      <Text style={[styles.subtitle, styles.levelLabel]}>{t(`connect.resource.${resource}`)}</Text>
                      <View style={styles.segment}>
                        {(['off', 'read', 'suggest'] as const)
                          .filter((lv) => lv !== 'suggest' || ceiling === 'suggest')
                          .map((lv) => (
                            <Pressable
                              key={lv}
                              onPress={() => void setLevel(c, resource, lv)}
                              disabled={busy === c.family}
                              style={[styles.segmentPart, level === lv ? styles.chipOn : null]}
                              hitSlop={4}
                              testID={`${resource}-${lv}-${c.family}`}
                            >
                              <Text style={styles.chipText}>{t(`connect.level.${lv}`)}</Text>
                            </Pressable>
                          ))}
                      </View>
                    </View>
                  ))}

                <View style={styles.levelRow}>
                  <Text style={[styles.subtitle, styles.levelLabel, c.expiresAt && c.expiresAt < nowMs ? styles.warn : null]}>
                    {c.expiresAt ? (c.expiresAt < nowMs ? t('connect.expired') : daysUntil(c.expiresAt) <= 0 ? t('connect.expiresToday') : t('connect.expiresIn').replace('{n}', String(daysUntil(c.expiresAt)))) : ''}
                  </Text>
                  {c.expiresAt && daysUntil(c.expiresAt) <= 14 ? (
                    <Pressable onPress={() => void connect.renew(c.family)} style={styles.chip} hitSlop={4} testID={`renew-${c.family}`}>
                      <Text style={styles.chipText}>{t('connect.renew')}</Text>
                    </Pressable>
                  ) : null}
                </View>
                <View style={styles.levelRow}>
                  <Text style={[styles.subtitle, styles.levelLabel]}>{t('connect.budget')}</Text>
                  <View style={styles.segment}>
                    {DAILY_BUDGETS.map((b) => (
                      <Pressable key={b} onPress={() => void connect.setBudget(c.family, b)} style={[styles.segmentPart, (c.dailyBudget ?? 1000) === b ? styles.chipOn : null]} hitSlop={4} testID={`budget-${b}-${c.family}`}>
                        <Text style={styles.chipText}>{String(b)}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
                <View style={styles.switchRow}>
                  <Text style={[styles.subtitle, styles.switchLabel]}>{t('connect.verifiedOnly')}</Text>
                  <Switch value={!!c.verifiedOnly} onValueChange={(v) => void connect.setVerifiedOnly(c.family, v)} testID={`verified-only-${c.family}`} />
                </View>

                {openLog === c.family ? (
                  <View style={styles.log}>
                    {logLines.length === 0 ? (
                      <Text style={styles.subtitle}>{t('connect.logNone')}</Text>
                    ) : (
                      logLines.slice(0, 20).map((a, i) => (
                        <Text key={`${a.at}-${i}`} style={styles.subtitle}>
                          {`${a.detail ?? t(a.ok ? (TOOL_WORDS[a.tool] ?? 'connect.act.other') : 'connect.act.blocked')} · ${ago(a.at)}`}
                        </Text>
                      ))
                    )}
                  </View>
                ) : null}
              </View>
            );
          })
        )}

        <Text style={styles.shared}>
          {connect.sharedAt ? t('connect.sharedAt').replace('{when}', ago(connect.sharedAt)) : t('connect.sharedNever')}
        </Text>
        {connect.shares.contacts ? (
          <View style={styles.sharesRow} testID="shares-contacts">
            <Text style={[styles.shared, styles.switchLabel]}>{t('connect.shares.contacts').replace('{n}', String(connect.shares.contacts.count))}</Text>
            <Pressable onPress={confirmStopSharing} hitSlop={6}>
              <Text style={styles.disconnect}>{t('connect.shares.stop')}</Text>
            </Pressable>
          </View>
        ) : connect.connections.length > 0 ? (
          <Text style={styles.shared}>{t('connect.shares.contactsNone')}</Text>
        ) : null}
        {connect.shares.notes ? (
          <View style={styles.sharesRow} testID="shares-notes">
            <Text style={[styles.shared, styles.switchLabel]}>{t('connect.shares.notes').replace('{n}', String(connect.shares.notes.count))}</Text>
            <Pressable onPress={confirmStopSharingNotes} hitSlop={6}>
              <Text style={styles.disconnect}>{t('connect.shares.stopNotes')}</Text>
            </Pressable>
          </View>
        ) : connect.connections.length > 0 ? (
          // The line about call notes sharing went with call notes (Eli, 2026-11-18).
          null
        ) : null}

        {connect.weekly ? (
          <View style={styles.palm} testID="weekly-card">
            <Text style={styles.activityLabel}>{t('connect.weekly.title')}</Text>
            <Text style={styles.subtitle}>
              {t('connect.weekly.body')
                .replace('{calls}', String(connect.weekly.calls))
                .replace('{made}', String(connect.weekly.suggestions.made))
                .replace('{confirmed}', String(connect.weekly.suggestions.confirmed))
                .replace('{refused}', String(connect.weekly.refusals.count))}
            </Text>
            {connect.weekly.newAssistants.length ? <Text style={[styles.subtitle, styles.faint]}>{t('connect.weekly.new').replace('{names}', connect.weekly.newAssistants.join(', '))}</Text> : null}
            {connect.weekly.expiringSoon.length ? <Text style={[styles.subtitle, styles.warn]}>{t('connect.weekly.expiring').replace('{n}', String(connect.weekly.expiringSoon.length))}</Text> : null}
            {connect.weekly.truncated ? <Text style={[styles.subtitle, styles.faint]}>{t('connect.weekly.truncated')}</Text> : null}
          </View>
        ) : null}

        {connect.connections.length > 0 ? (
          <View style={[styles.controls, styles.bulk]}>
            <Pressable onPress={confirmPauseAll} style={styles.chip} hitSlop={4} testID="pause-all">
              <Text style={styles.chipText}>{connect.allPaused ? t('connect.resumeAll') : t('connect.pauseAll')}</Text>
            </Pressable>
            <Pressable onPress={() => void exportLog()} style={styles.chip} hitSlop={4} testID="export-log">
              <Text style={styles.chipText}>{t('connect.export')}</Text>
            </Pressable>
            <Pressable onPress={confirmDisconnectAll} hitSlop={6} testID="disconnect-all">
              <Text style={styles.disconnect}>{t('connect.disconnectAll')}</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.palm} testID="approvals-section">
          <Text style={styles.activityLabel}>{t('connect.approvals.title')}</Text>
          <Text style={styles.subtitle}>{thisPhoneWaiting ? t('connect.phone.waiting').replace('{when}', ago(thisPhone!.activeAt)) : t('connect.approvals.body')}</Text>
          {(
            [
              ['connect', 'connect.approvals.connect'],
              ['delete', 'connect.approvals.delete'],
            ] as const
          ).map(([gate, key]) => (
            <View key={gate} style={styles.switchRow}>
              <Text style={[styles.subtitle, styles.switchLabel]}>{t(key)}</Text>
              <Switch value={connect.gates[gate]} onValueChange={(v) => void connect.setGate(gate, v).then((o) => explain(t(key), o))} testID={`gate-${gate}`} />
            </View>
          ))}
          <MoreInfo text={t('connect.approvals.widenAlways')} />
        </View>

        <View style={styles.palm} testID="phones-section">
          <Text style={styles.activityLabel}>{t('connect.phone.title')}</Text>
          {connect.devices.length === 0 ? (
            <Text style={styles.subtitle}>{t('connect.phone.none')}</Text>
          ) : (
            connect.devices.map((d) => (
              <View key={d.deviceId} style={styles.switchRow} testID={`phone-${d.deviceId}`}>
                <View style={styles.switchLabel}>
                  <Text style={styles.subtitle}>
                    {d.name}
                    {d.deviceId === connect.thisDeviceId ? ` · ${t('connect.phone.this')}` : ''}
                  </Text>
                  <Text style={[styles.subtitle, styles.faint]}>
                    {d.status === 'pending' ? t('connect.phone.pendingUntil').replace('{when}', ago(d.activeAt)) : t('connect.phone.active').replace('{when}', ago(d.lastSeenAt))}
                  </Text>
                </View>
                {d.status === 'pending' && d.deviceId !== connect.thisDeviceId ? (
                  <>
                    <Pressable onPress={() => void connect.approvePhone(d.deviceId).then((o) => explain(d.name, o))} style={styles.chip} hitSlop={4}>
                      <Text style={styles.chipText}>{t('connect.phone.approve')}</Text>
                    </Pressable>
                    <Pressable onPress={() => void connect.denyPhone(d.deviceId)} hitSlop={6}>
                      <Text style={styles.disconnect}>{t('connect.phone.deny')}</Text>
                    </Pressable>
                  </>
                ) : (
                  <Pressable onPress={() => confirmRemovePhone(d)} hitSlop={6}>
                    <Text style={styles.disconnect}>{t('connect.phone.remove')}</Text>
                  </Pressable>
                )}
              </View>
            ))
          )}
        </View>

        <View style={styles.palm} testID="palm-section">
          <Text style={styles.activityLabel}>{t('connect.palm.title')}</Text>
          {!connect.identity || connect.identity.status === 'expired' || connect.identity.status === 'failed' ? (
            <>
              <Text style={styles.subtitle}>{t(palmNote ?? (connect.identity?.status === 'expired' ? 'connect.palm.expired' : connect.identity?.status === 'failed' ? 'connect.palm.failed' : 'connect.palm.offBody'))}</Text>
              <Pressable onPress={() => void bindPalm()} disabled={palmBusy} style={styles.copyBtn} hitSlop={6} testID="palm-setup">
                <Text style={styles.copyText}>{palmBusy ? t('connect.palm.pending') : t('connect.palm.setUp')}</Text>
              </Pressable>
            </>
          ) : connect.identity.status === 'pending' ? (
            <>
              <Text style={styles.subtitle}>{t('connect.palm.pending')}</Text>
              <Pressable onPress={() => void bindPalm()} disabled={palmBusy} style={styles.copyBtn} hitSlop={6}>
                <Text style={styles.copyText}>{t('connect.palm.openAgain')}</Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text style={[styles.subtitle, styles.good]}>{t('connect.palm.on').replace('{when}', ago(connect.identity.verifiedAt ?? connect.identity.createdAt))}</Text>
              {connect.identity.removalAt ? (
                <View style={styles.switchRow}>
                  <Text style={[styles.subtitle, styles.switchLabel, styles.warn]}>{t('connect.palm.removalScheduled').replace('{when}', ago(connect.identity.removalAt))}</Text>
                  <Pressable onPress={() => void connect.cancelPalmRemoval()} style={styles.chip} hitSlop={4}>
                    <Text style={styles.chipText}>{t('connect.palm.keep')}</Text>
                  </Pressable>
                </View>
              ) : null}
              {(
                [
                  ['widen', 'connect.palm.askWiden'],
                  ['connect', 'connect.palm.askConnect'],
                  ['delete', 'connect.palm.askDelete'],
                ] as const
              ).map(([kind, key]) => (
                <View key={kind} style={styles.switchRow}>
                  <Text style={[styles.subtitle, styles.switchLabel]}>{t(key)}</Text>
                  <Switch value={connect.identity!.palmFor[kind]} onValueChange={(v) => void connect.setPalmFor({ [kind]: v }).then((o) => explain(t(key), o))} testID={`palm-${kind}`} />
                </View>
              ))}
              <Pressable onPress={confirmRemovePalm} hitSlop={6}>
                <Text style={styles.disconnect}>{t('connect.palm.remove')}</Text>
              </Pressable>
            </>
          )}
          <MoreInfo text={t('connect.palm.privacy')} />
        </View>

        {/* What the person told every assistant, through the Skeypr agent. Written
            from Add ("tell my assistants to…"); shown and cleared here. */}
        <View style={styles.palm} testID="directions-section">
          <Text style={styles.activityLabel}>{t('connect.directions.title')}</Text>
          {connect.directions ? (
            <>
              <Text style={styles.subtitle}>{connect.directions.text}</Text>
              <View style={styles.controls}>
                <Text style={[styles.subtitle, styles.faint]}>{t('connect.directions.updated').replace('{when}', ago(connect.directions.updatedAt))}</Text>
                <Pressable onPress={confirmClearDirections} hitSlop={6} testID="directions-clear">
                  <Text style={styles.disconnect}>{t('connect.directions.clear')}</Text>
                </Pressable>
              </View>
            </>
          ) : (
            <Text style={styles.subtitle}>{t('connect.directions.none')}</Text>
          )}
          <MoreInfo text={t('connect.directions.how')} />
        </View>

        <Pressable style={styles.addRow} onPress={() => setShowHow((v) => !v)} hitSlop={4} testID="connect-add">
          <Text style={styles.bodyStrong}>{t('connect.add')}</Text>
          {!showHow ? <Text style={styles.subtitle}>{MCP_SERVER_URL}</Text> : null}
        </Pressable>
        {showHow ? (
          <View style={styles.how}>
            <Text style={styles.subtitle}>{t('connect.addHow')}</Text>
            <Text selectable style={styles.url}>
              {MCP_SERVER_URL}
            </Text>
            <Pressable onPress={copyAddress} style={styles.copyBtn} hitSlop={6} testID="connect-copy">
              <Text style={styles.copyText}>{copied ? t('connect.copied') : t('connect.copyUrl')}</Text>
            </Pressable>
            {BOT_TEMPLATE_URL ? (
              <Pressable onPress={() => void Linking.openURL(BOT_TEMPLATE_URL)} style={styles.copyBtn} hitSlop={6}>
                <Text style={styles.copyText}>{t('connect.botTemplate')}</Text>
              </Pressable>
            ) : (
              <Text style={styles.subtitle}>{t('connect.botTemplateSoon')}</Text>
            )}
          </View>
        ) : null}

        {connect.activity.length > 0 ? (
          <View style={styles.activity}>
            <Text style={styles.activityLabel}>{t('connect.activity')}</Text>
            {connect.activity.slice(0, 8).map((a, i) => (
              <Text key={`${a.at}-${i}`} style={styles.subtitle}>
                {`${a.clientName} ${t(a.ok ? (TOOL_WORDS[a.tool] ?? 'connect.act.other') : 'connect.act.blocked')} · ${ago(a.at)}`}
              </Text>
            ))}
          </View>
        ) : null}

        <MoreInfo text={t('connect.whatItSees')} />
      </>
    );
  }

  const scroll = (
    <ScrollView contentContainerStyle={styles.list}>
      <Text style={styles.intro}>{t('connect.sub')}</Text>
      <View style={styles.card}>{body}</View>
    </ScrollView>
  );
  // Inside the Connect hub the hub owns the title and the safe area.
  if (embedded) return <View style={styles.flex}>{scroll}</View>;
  return (
    <Screen>
      <ScreenTitle>{t('connect.title')}</ScreenTitle>
      {scroll}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { padding: 18, gap: 14 },
  intro: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, lineHeight: 20 },
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 16, gap: 6 },
  mission: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, marginTop: 2 },
  empty: { gap: 4, paddingVertical: 4 },
  row: { gap: 10, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Palette.ink15 },
  rowHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  rowBody: { flex: 1, gap: 5 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pill: { backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2 },
  pillText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 11 },
  warn: { color: '#FFB86B' },
  good: { color: '#8BE39B' },
  controls: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chip: { backgroundColor: Palette.surface2, borderRadius: 12, paddingVertical: 8, paddingHorizontal: 12 },
  chipOn: { backgroundColor: '#3A3A3A', borderWidth: 1, borderColor: Palette.ink35 },
  chipPrimary: { backgroundColor: '#004000' },
  request: { gap: 6, padding: 12, borderRadius: 12, backgroundColor: 'rgba(0,64,0,0.35)', borderWidth: 1, borderColor: 'rgba(139,227,155,0.4)', marginBottom: 6 },
  chipText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption },
  segment: { flexDirection: 'row', backgroundColor: '#1E1E1E', borderRadius: 12, overflow: 'hidden' },
  segmentPart: { paddingVertical: 8, paddingHorizontal: 12 },
  log: { gap: 3, paddingLeft: 4 },
  levelRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  levelLabel: { width: 76, fontSize: Type.caption, opacity: 0.8 },
  sharesRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  pausedBanner: { backgroundColor: 'rgba(255,107,107,0.12)', borderColor: 'rgba(255,107,107,0.4)', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  bulk: { paddingVertical: 10 },
  palm: { gap: 10, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Palette.ink15 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  switchLabel: { flex: 1 },
  faint: { opacity: 0.6, fontSize: Type.caption },
  bodyStrong: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  subtitle: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, opacity: 0.92 },
  disconnect: { fontFamily: Fonts.serifBold, color: Palette.danger, fontSize: Type.caption },
  shared: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, opacity: 0.75, paddingVertical: 6 },
  addRow: { gap: 5, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Palette.ink15 },
  how: { gap: 10, paddingBottom: 4 },
  url: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, opacity: 0.9 },
  copyBtn: { alignSelf: 'flex-start', backgroundColor: Palette.surface2, borderRadius: 12, paddingVertical: 9, paddingHorizontal: 14 },
  copyText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption },
  activity: { gap: 4, paddingTop: 12 },
  activityLabel: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption, opacity: 0.7 },
  what: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, opacity: 0.7, paddingTop: 12 },
});
