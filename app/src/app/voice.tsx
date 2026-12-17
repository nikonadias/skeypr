import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, useColorScheme, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Polygon } from 'react-native-svg';

import { buildAgentSystem, type AgentCall } from '@/ai/agent';
import { CloudPausedError, CloudQuotaError } from '@/ai/cloudCapture';
import { LiveAudio } from '@/ai/liveAudio';
import { BYO_TOKEN, hasByoVoice } from '@/ai/byoKey';
import { ElevenSession, elevenInit } from '@/ai/elevenVoice';
import { endLiveSession, LiveSession, liveSetup, requestLiveTicket, voiceSystem, type LiveHandlers, type LiveSocket, type LiveState, type VoiceEngine, type VoiceSession, type VoiceTicket } from '@/ai/liveVoice';
import { ConsentRequiredError, getConsent } from '@/ai/privacy';
import { useAgentExecutor, type CallSummary } from '@/ai/useAgent';
import { polygonPoints } from '@/components/geometry/polygon';
import { logAgentEvent } from '@/lib/agentLog';
import { useTimeProfileSummary } from '@/lib/timeProfile';
import type { TransKey } from '@/lib/translations';
import { heavyFeedback, tapFeedback } from '@/services/haptics';
import { useAuth } from '@/state/AuthContext';
import { useCalendar } from '@/state/CalendarContext';
import { useEntitlement } from '@/state/EntitlementContext';
import { useLanguage } from '@/state/LanguageContext';
import { useProfile } from '@/state/ProfileContext';
import { Fonts, Palette, Radius, Type, faces } from '@/theme/skeypr';

/**
 * Skeypr Voice (route `/voice`): talk to the calendar and it talks back, a
 * whole conversation, hands free (Eli, 2026-11-14). The heptagon breathes with
 * whoever is speaking; the last thing each side said sits under it. Anything
 * the agent would ask before doing on the Add sheet it asks here too, with
 * the same card, and nothing happens until the tap.
 */

const CONFIRM_LINE: Record<CallSummary['kind'], TransKey> = {
  remove: 'add.confirmRemove',
  change: 'add.confirmChange',
  brief: 'add.confirmBrief',
  disconnect: 'add.confirmDisconnect',
  schedule: 'add.confirmSchedule',
};

const STATE_LINE: Record<LiveState, TransKey> = {
  connecting: 'voice.connecting',
  listening: 'voice.listening',
  speaking: 'voice.speaking',
  working: 'voice.working',
  closed: 'voice.ended',
};

const ORB = 220;
const HEPT = polygonPoints(50, 50, 46, 7, -90);

type Problem = 'signIn' | 'consent' | 'mic' | 'quota' | 'paused' | 'offline' | null;

/**
 * The side by side listen (Eli, 2026-11-14): Voice A is Gemini Live, Voice B
 * is ElevenLabs, named by letter so the ear decides. Kept for the
 * visit. Comes out once one engine wins.
 */
const ENGINES: { engine: VoiceEngine; label: TransKey }[] = [
  { engine: 'gemini', label: 'voice.engineA' },
  { engine: 'elevenlabs', label: 'voice.engineB' },
];

export default function VoiceScreen() {
  const router = useRouter();
  const { t, locale } = useLanguage();
  const auth = useAuth();
  const entitlement = useEntitlement();
  const { username } = useProfile();
  const { elements } = useCalendar();
  const timeType = useTimeProfileSummary();
  const agent = useAgentExecutor();
  const mode = useColorScheme() === 'light' ? 'light' : 'dark';
  const insets = useSafeAreaInsets();

  const [state, setState] = useState<LiveState>('connecting');
  const [problem, setProblem] = useState<Problem>(null);
  const [you, setYou] = useState('');
  const [skeypr, setSkeypr] = useState('');
  const [did, setDid] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const [muted, setMuted] = useState(false);
  const [engine, setEngine] = useState<VoiceEngine>('gemini');
  const engineRef = useRef<VoiceEngine>('gemini');

  const session = useRef<VoiceSession | null>(null);
  const billing = useRef<{ ticket: VoiceTicket; token: string } | null>(null);
  const audio = useRef<LiveAudio | null>(null);
  const pending = useRef<((yes: boolean) => void) | null>(null);
  const mutedRef = useRef(false);
  const level = useSharedValue(0);

  const askConfirm = useCallback(
    (calls: AgentCall[]): Promise<boolean> =>
      new Promise((resolve) => {
        heavyFeedback();
        setConfirm(calls.map((call) => {
          const { kind, title } = agent.describe(call);
          return t(CONFIRM_LINE[kind]).replace('{title}', () => title);
        }));
        pending.current = (yes) => {
          pending.current = null;
          setConfirm(null);
          resolve(yes);
        };
      }),
    [agent, t],
  );

  const stop = useCallback(async () => {
    pending.current?.(false);
    const live = session.current;
    live?.end();
    session.current = null;
    const bill = billing.current;
    billing.current = null;
    if (bill) void endLiveSession(bill.token, bill.ticket, live instanceof ElevenSession ? live.conversationId : null);
    const a = audio.current;
    audio.current = null;
    await a?.stop();
  }, []);

  const begin = useCallback(async (which: VoiceEngine = engineRef.current) => {
    setProblem(null);
    setState('connecting');
    const ownVoice = await hasByoVoice();
    if (!ownVoice && auth.status !== 'signedIn') return setProblem('signIn');
    if (!(await getConsent()).skeyprCloud) return setProblem('consent');
    if (!(await LiveAudio.permitted())) return setProblem('mic');
    const token = ownVoice ? BYO_TOKEN : await auth.getIdToken();
    if (!token) return setProblem('signIn');
    let ticket;
    try {
      ticket = await requestLiveTicket(token, fetch, which);
    } catch (e) {
      if (e instanceof CloudQuotaError) {
        if (e.allowance) entitlement.applyAllowance(e.allowance);
        return setProblem('quota');
      }
      if (e instanceof CloudPausedError) return setProblem('paused');
      if (e instanceof ConsentRequiredError) return setProblem('consent');
      return setProblem('offline');
    }
    if (ticket.allowance) entitlement.applyAllowance(ticket.allowance);

    const out = new LiveAudio();
    audio.current = out;
    const system = voiceSystem(buildAgentSystem({ name: username.trim(), lang: locale, elements, timeType }));
    const handlers: LiveHandlers = {
      onAudio: (b64, rate) => {
        void out.play(b64, rate).then(() => {
          level.set(withTiming(out.speakingLevel, { duration: 90 }));
        });
      },
      onInterrupted: () => out.flush(),
      onState: setState,
      onTranscript: (who, text, final) => {
        if (who === 'you') setYou(text);
        else setSkeypr(text);
        if (final && text) void logAgentEvent({ from: who, kind: 'said', text });
      },
      onAction: (a) => setDid((prev) => [...prev.slice(-2), a.label]),
      onClosed: (reason) => {
        void out.stop();
        if (reason) setProblem('offline');
      },
    };
    billing.current = { ticket, token };
    const live: VoiceSession =
      ticket.engine === 'elevenlabs'
        ? new ElevenSession(new WebSocket(ticket.wsUrl) as unknown as LiveSocket, { init: elevenInit(system), execute: agent.execute, confirm: askConfirm, handlers })
        : new LiveSession(new WebSocket(`${ticket.wsUrl}?${ticket.authParam ?? 'access_token'}=${encodeURIComponent(ticket.token)}`) as unknown as LiveSocket, {
            setup: liveSetup(ticket, system),
            execute: agent.execute,
            confirm: askConfirm,
            handlers,
          });
    session.current = live;
    try {
      await out.start((samples, lvl) => {
        if (mutedRef.current) return;
        live.sendAudio(samples);
        level.set(withTiming(lvl, { duration: 90 }));
      });
    } catch {
      live.end();
      return setProblem('mic');
    }
    // The token dies at maxSeconds; end cleanly a beat before Google cuts it.
    setTimeout(() => live.end(), Math.max(10, ticket.maxSeconds - 5) * 1000);
  }, [agent.execute, askConfirm, auth, elements, entitlement, level, locale, timeType, username]);

  useEffect(() => {
    // Started a tick later, so the first state change is not inside the effect itself.
    const start = setTimeout(() => void begin(), 0);
    return () => {
      clearTimeout(start);
      void stop();
    };
    // Once per visit: the session is the screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (next: VoiceEngine) => {
    if (next === engine) return;
    tapFeedback();
    engineRef.current = next;
    setEngine(next);
    void stop().then(() => begin(next));
  };

  const close = () => {
    tapFeedback();
    void stop();
    router.back();
  };

  const toggleMute = () => {
    tapFeedback();
    mutedRef.current = !mutedRef.current;
    setMuted(mutedRef.current);
    if (mutedRef.current) level.set(withTiming(0, { duration: 120 }));
  };

  const orb = useAnimatedStyle(() => ({ transform: [{ scale: 0.86 + level.value * 0.4 }] }));
  const glow = useAnimatedStyle(() => ({ opacity: level.value * 0.55, transform: [{ scale: 1 + level.value * 0.7 }] }));

  const fill = state === 'speaking' ? Palette.cyan : state === 'working' ? Palette.green : faces.ringBright[mode];
  const status = problem ? t(`voice.problem.${problem}` as TransKey) : muted && state !== 'closed' ? t('voice.muted') : t(STATE_LINE[state]);

  return (
    <View style={[styles.root, { backgroundColor: faces.bg[mode], paddingTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 12) }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.top}>
        <Text style={styles.title}>{t('voice.title')}</Text>
        <View style={styles.engines}>
          {ENGINES.map((e) => (
            <Pressable
              key={e.engine}
              onPress={() => pick(e.engine)}
              accessibilityRole="button"
              accessibilityState={{ selected: engine === e.engine }}
              testID={`voice-engine-${e.engine}`}
              style={[styles.engine, engine === e.engine && styles.engineOn]}>
              <Text style={[styles.engineText, engine === e.engine && styles.engineTextOn]}>{t(e.label)}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.stage}>
        <Animated.View style={[styles.glow, { backgroundColor: fill }, glow]} pointerEvents="none" />
        <Animated.View style={orb}>
          <Svg width={ORB} height={ORB} viewBox="0 0 100 100">
            <Polygon points={HEPT} fill={fill} opacity={state === 'closed' || problem ? 0.35 : 0.95} />
          </Svg>
        </Animated.View>
        <Text style={styles.status} accessibilityLiveRegion="polite" testID="voice-status">
          {status}
        </Text>
      </View>

      <View style={styles.captions}>
        {you ? (
          <Text style={styles.you} numberOfLines={3}>
            {you}
          </Text>
        ) : null}
        {skeypr ? (
          <Text style={styles.skeypr} numberOfLines={4}>
            {skeypr}
          </Text>
        ) : null}
        {did.map((label, i) => (
          <Text key={`${i}-${label}`} style={styles.did} numberOfLines={1}>
            {label}
          </Text>
        ))}
      </View>

      {confirm ? (
        <View style={styles.card}>
          <Text style={styles.cardAsk}>{t('add.confirmAsk')}</Text>
          {confirm.map((line, i) => (
            <Text key={i} style={styles.cardLine}>
              {line}
            </Text>
          ))}
          <View style={styles.cardRow}>
            <Pressable testID="voice-confirm-no" style={styles.no} onPress={() => pending.current?.(false)}>
              <Text style={styles.noText}>{t('common.cancel')}</Text>
            </Pressable>
            <Pressable testID="voice-confirm-yes" style={styles.yes} onPress={() => pending.current?.(true)}>
              <Text style={styles.yesText}>{t('common.confirm')}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <View style={styles.controls}>
        {problem === 'signIn' ? (
          <Pressable style={[styles.round, styles.primary]} onPress={() => router.replace('/sign-in')} testID="voice-sign-in">
            <Text style={styles.yesText}>{t('voice.signIn')}</Text>
          </Pressable>
        ) : problem || state === 'closed' ? (
          <Pressable style={[styles.round, styles.primary]} onPress={() => void stop().then(() => begin())} testID="voice-again">
            <Text style={styles.yesText}>{t('voice.again')}</Text>
          </Pressable>
        ) : (
          <Pressable style={styles.round} onPress={toggleMute} accessibilityRole="button" accessibilityLabel={muted ? t('voice.unmute') : t('voice.mute')} testID="voice-mute">
            <Text style={styles.roundText}>{muted ? t('voice.unmute') : t('voice.mute')}</Text>
          </Pressable>
        )}
        <Pressable style={[styles.round, styles.end]} onPress={close} accessibilityRole="button" accessibilityLabel={t('voice.end')} testID="voice-end">
          <Text style={styles.endText}>{t('voice.end')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  top: { alignItems: 'center' },
  title: { fontFamily: Fonts.serif, fontSize: Type.screenTitle, color: Palette.text, letterSpacing: 1 },
  engines: { flexDirection: 'row', gap: 8, marginTop: 10 },
  engine: { paddingVertical: 6, paddingHorizontal: 14, borderRadius: Radius.pill, borderWidth: 1, borderColor: Palette.ringDim },
  engineOn: { backgroundColor: Palette.text, borderColor: Palette.text },
  engineText: { fontFamily: Fonts.serif, fontSize: Type.caption, color: Palette.textDim },
  engineTextOn: { color: Palette.bg },
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  glow: { position: 'absolute', width: ORB * 0.8, height: ORB * 0.8, borderRadius: ORB },
  status: { marginTop: 28, fontFamily: Fonts.serif, fontSize: Type.body, color: Palette.textDim },
  captions: { paddingHorizontal: 28, gap: 10, minHeight: 120 },
  you: { fontFamily: Fonts.serif, fontSize: Type.body, color: Palette.textDim, textAlign: 'right' },
  skeypr: { fontFamily: Fonts.serifBold, fontSize: Type.body, color: Palette.text },
  did: { fontFamily: Fonts.serif, fontSize: Type.caption, color: Palette.green },
  card: { marginHorizontal: 20, marginTop: 12, padding: 14, borderRadius: Radius.card, backgroundColor: Palette.labelCard, borderWidth: 1, borderColor: Palette.ringDim, gap: 6 },
  cardAsk: { fontFamily: Fonts.serifBold, fontSize: Type.body, color: Palette.text },
  cardLine: { fontFamily: Fonts.serif, fontSize: Type.body, color: Palette.text },
  cardRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 6 },
  no: { paddingVertical: 10, paddingHorizontal: 16 },
  noText: { fontFamily: Fonts.serif, fontSize: Type.body, color: Palette.textDim },
  yes: { paddingVertical: 12, paddingHorizontal: 22, borderRadius: Radius.pill, backgroundColor: Palette.text },
  yesText: { fontFamily: Fonts.serifBold, fontSize: Type.body, color: Palette.bg },
  controls: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 18, paddingVertical: 20 },
  round: { minWidth: 96, paddingVertical: 14, paddingHorizontal: 18, borderRadius: Radius.pill, borderWidth: 1, borderColor: Palette.ringDim, alignItems: 'center' },
  roundText: { fontFamily: Fonts.serif, fontSize: Type.body, color: Palette.text },
  primary: { backgroundColor: Palette.text, borderColor: Palette.text },
  end: { backgroundColor: '#B3261E', borderColor: '#B3261E' },
  endText: { fontFamily: Fonts.serifBold, fontSize: Type.body, color: '#FFFFFF' },
});
