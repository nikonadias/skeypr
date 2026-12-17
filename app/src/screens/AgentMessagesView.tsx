import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import type { ConnectActivity } from '@/ai/connectClient';
import { logAgentEvent, mergeFeed, useAgentLog, type AgentLogEntry } from '@/lib/agentLog';
import type { TransKey } from '@/lib/translations';
import { selectionFeedback } from '@/services/haptics';
import { useConnect } from '@/state/ConnectContext';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Messages: the chat between the person and their agents, inside Connect
 * (Eli, 2026-11-05: "for now we will keep it on a separate chat within the
 * assistant tab, eventually it will be part of the calendar"). Left bubbles
 * are the agents (a connected assistant's suggestion and what it did, the
 * Skeypr agent's replies), right bubbles are the person (briefs sent out,
 * suggestions applied or dismissed). The line at the bottom sends a brief to
 * every connected assistant through the same path as direct_assistants.
 */

const TOOL_WORDS: Record<string, TransKey> = {
  get_week: 'connect.act.read',
  find_items: 'connect.act.search',
  list_proposals: 'connect.act.list',
};

const KIND_WORD: Record<NonNullable<AgentLogEntry['proposalKind']>, TransKey> = {
  create: 'msgs.kind.create',
  'contact.create': 'msgs.kind.contactCreate',
  'contact.update': 'msgs.kind.contactUpdate',
  move: 'msgs.kind.move',
  delete: 'msgs.kind.delete',
  complete: 'msgs.kind.complete',
};

function when(at: number, now: Date, lang: string): string {
  const d = new Date(at);
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' });
  return sameDay ? time : `${d.toLocaleDateString(lang, { month: 'short', day: 'numeric' })} ${time}`;
}

function Bubble({ mine, who, body, stamp, children }: { mine: boolean; who: string; body: string; stamp: string; children?: React.ReactNode }) {
  return (
    <View style={[styles.row, mine && styles.rowMine]}>
      <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
        <Text style={[styles.who, mine && styles.whoMine]}>{who}</Text>
        <Text style={[styles.body, mine && styles.bodyMine]}>{body}</Text>
        {children}
        <Text style={[styles.stamp, mine && styles.stampMine]}>{stamp}</Text>
      </View>
    </View>
  );
}

export function AgentMessagesView() {
  const { t, lang } = useLanguage();
  const router = useRouter();
  const connect = useConnect();
  const log = useAgentLog();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const now = useMemo(() => new Date(), []);

  const feed = useMemo(() => mergeFeed(log, connect.activity), [log, connect.activity]);
  const pending = useMemo(() => new Set(connect.proposals.map((p) => p.id)), [connect.proposals]);

  const fill = (key: TransKey, vars: Record<string, string>) =>
    Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, v), t(key));

  const describe = (e: AgentLogEntry): string => {
    const word = e.proposalKind ? KIND_WORD[e.proposalKind] : undefined;
    const what = word ? fill(word, { title: e.text }) : e.text;
    const withWhen = e.when ? `${what} (${e.when})` : what;
    switch (e.kind) {
      case 'suggested':
        return fill('msgs.suggested', { what: withWhen });
      case 'applied':
        return fill('msgs.applied', { what: withWhen });
      case 'dismissed':
        return fill('msgs.dismissed', { what: withWhen });
      case 'brief':
        return e.text;
      case 'said':
        return e.text;
      default:
        return e.text;
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    selectionFeedback();
    setSending(true);
    const before = connect.directions?.text ?? '';
    const ok = await connect.setDirections(before ? `${before} ${text}` : text);
    setSending(false);
    if (!ok) return;
    setDraft('');
    await logAgentEvent({ from: 'you', kind: 'brief', text });
  };

  const noAssistants = connect.connections.length === 0;

  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
        <Text style={styles.intro}>{t('msgs.sub')}</Text>
        {feed.length === 0 ? <Text style={styles.empty}>{t('msgs.empty')}</Text> : null}
        {feed.map((item) => {
          if (item.type === 'activity') {
            const a: ConnectActivity = item.activity;
            return (
              <Text key={`a-${a.at}-${a.tool}`} style={styles.activityLine}>
                {`${a.clientName} ${a.detail ?? t(a.ok ? (TOOL_WORDS[a.tool] ?? 'connect.act.other') : 'connect.act.blocked')}, ${when(a.at, now, lang)}`}
              </Text>
            );
          }
          const e = item.entry;
          const mine = e.from === 'you';
          const who = e.from === 'you' ? t('msgs.you') : e.from === 'skeypr' ? 'Skeypr' : (e.who ?? t('msgs.assistant'));
          const open = e.kind === 'suggested' && e.proposalId && pending.has(e.proposalId);
          return (
            <Bubble key={e.id} mine={mine} who={who} body={describe(e)} stamp={when(e.at, now, lang)}>
              {open ? (
                <Pressable
                  style={styles.reviewBtn}
                  onPress={() => router.push({ pathname: '/approve/[id]', params: { id: e.proposalId! } })}
                  hitSlop={6}
                  testID={`msgs-review-${e.proposalId}`}>
                  <Text style={styles.reviewText}>{t('msgs.review')}</Text>
                </Pressable>
              ) : null}
            </Bubble>
          );
        })}
      </ScrollView>
      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder={noAssistants ? t('msgs.placeholderNone') : t('msgs.placeholder')}
          placeholderTextColor={Palette.textMuted}
          editable={!noAssistants && !sending}
          multiline
          testID="msgs-input"
        />
        <Pressable
          style={[styles.sendBtn, (!draft.trim() || noAssistants || sending) && styles.sendBtnOff]}
          disabled={!draft.trim() || noAssistants || sending}
          onPress={() => void send()}
          hitSlop={6}
          testID="msgs-send">
          <Text style={styles.sendText}>{t('msgs.send')}</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 16, gap: 10 },
  intro: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 20, marginBottom: 4 },
  empty: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, fontStyle: 'italic', textAlign: 'center', marginTop: 24 },
  row: { flexDirection: 'row', justifyContent: 'flex-start' },
  rowMine: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '86%', borderRadius: Radius.card, paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  bubbleTheirs: { backgroundColor: Palette.card, borderBottomLeftRadius: 4 },
  bubbleMine: { backgroundColor: Palette.greenDeep, borderBottomRightRadius: 4 },
  who: { fontFamily: Fonts.serifBold, color: Palette.textDim, fontSize: Type.caption, textTransform: 'uppercase', letterSpacing: 1 },
  whoMine: { color: Palette.onAccent, opacity: 0.85 },
  body: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, lineHeight: 20 },
  bodyMine: { color: Palette.onAccent },
  stamp: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: 11, alignSelf: 'flex-end' },
  stampMine: { color: Palette.onAccent, opacity: 0.8 },
  activityLine: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, textAlign: 'center', paddingVertical: 2 },
  reviewBtn: { alignSelf: 'flex-start', backgroundColor: Palette.greenDeep, borderRadius: Radius.pill, paddingHorizontal: 12, paddingVertical: 6, marginTop: 2 },
  reviewText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.caption },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: Palette.hairline,
    backgroundColor: Palette.bg,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    backgroundColor: Palette.surface1,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
  },
  sendBtn: { backgroundColor: Palette.greenDeep, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 11 },
  sendBtnOff: { opacity: 0.4 },
  sendText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
});
