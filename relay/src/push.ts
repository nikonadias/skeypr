/**
 * Push to the person's phones, through Expo's push service.
 *
 * A push here is never a gate and never carries anything the person has to
 * trust: it names the vendor (never what a client called itself), says what
 * kind of thing is waiting, and carries an id the app uses to refresh and
 * scroll. Notifying is the safe direction, so there is no dry-run switch for
 * these — the digest engine keeps its own.
 */

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export interface PushMessage {
  title: string;
  body: string;
  data: Record<string, unknown>;
  /** Seconds the message may wait for the phone. */
  ttl?: number;
}

export interface PushEnv {
  /** Expo access token, when the project has enhanced push security on. */
  EXPO_PUSH_TOKEN?: string;
}

export interface PushOutcome {
  sent: number;
  /** Tokens Expo says no longer belong to a phone; the caller forgets them. */
  dead: string[];
}

export type PushFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Send one message to every token. Never throws: a failed push is logged and the phone simply is not told. */
export async function sendPush(tokens: string[], message: PushMessage, env: PushEnv, fetchImpl: PushFetch = fetch): Promise<PushOutcome> {
  const to = [...new Set(tokens.filter((t) => typeof t === 'string' && t.startsWith('ExponentPushToken[')))];
  if (to.length === 0) return { sent: 0, dead: [] };
  const payload = to.map((token) => ({
    to: token,
    title: message.title,
    body: message.body,
    data: message.data,
    sound: 'default',
    priority: 'high',
    ...(message.ttl ? { ttl: message.ttl } : {}),
  }));
  try {
    const res = await fetchImpl(EXPO_PUSH_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(env.EXPO_PUSH_TOKEN ? { authorization: `Bearer ${env.EXPO_PUSH_TOKEN}` } : {}),
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      console.log(`[push] expo answered ${res.status}`);
      return { sent: 0, dead: [] };
    }
    const body = (await res.json().catch(() => ({}))) as { data?: { status?: string; details?: { error?: string } }[] };
    const dead: string[] = [];
    let sent = 0;
    (body.data ?? []).forEach((ticket, i) => {
      if (ticket.status === 'ok') sent += 1;
      else if (ticket.details?.error === 'DeviceNotRegistered' && to[i]) dead.push(to[i]!);
    });
    return { sent, dead };
  } catch (e) {
    console.log(`[push] unreachable: ${e instanceof Error ? e.message : String(e)}`);
    return { sent: 0, dead: [] };
  }
}

/** The words on each kind of push. The vendor label is the only name that ever appears. */
export const PUSH_WORDS = {
  connectRequest: (vendor: string, canSuggest: boolean): PushMessage => ({
    title: `${vendor} wants to connect`,
    body: canSuggest ? 'It will see your week and can suggest changes. Approve or deny in Skeypr.' : 'It will see your week. Approve or deny in Skeypr.',
    data: { type: 'connect_request' },
    ttl: 600,
  }),
  proposals: (vendor: string, n: number): PushMessage => ({
    title: n === 1 ? `${vendor} suggests a change` : `${vendor} suggests ${n} changes`,
    body: 'Tap to review.',
    data: { type: 'proposals' },
  }),
  refusedWhilePaused: (vendor: string): PushMessage => ({
    title: `${vendor} tried while paused`,
    body: `You paused ${vendor}; it tried to reach your calendar and was refused.`,
    data: { type: 'refused' },
  }),
  deviceRequest: (): PushMessage => ({
    title: 'A new iPhone wants to approve for your account',
    body: 'Not you? Deny it in Skeypr.',
    data: { type: 'device_request' },
  }),
  palmRemovalScheduled: (): PushMessage => ({
    title: 'Palm protection comes off in 7 days',
    body: 'Not you? Open Skeypr and cancel it.',
    data: { type: 'palm_removal' },
  }),
  devicesReset: (): PushMessage => ({
    title: 'All iPhones were removed from your account',
    body: 'If this wasn’t you, change your Skeypr password now.',
    data: { type: 'devices_reset' },
  }),
  weekly: (summary: string): PushMessage => ({
    title: 'Your assistants this week',
    body: summary,
    data: { type: 'weekly' },
  }),
};
