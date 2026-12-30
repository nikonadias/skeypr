/**
 * MeterDO — one Durable Object per account (idFromName(`u:<uid>`)), plus the
 * singleton `__global__` that holds the daily kill switch.
 *
 * A Durable Object is the only place on Cloudflare where a read-modify-write
 * is atomic. The KV ledger this replaced could be raced: two requests read the
 * same count, both passed the cap, both wrote count+1. A cost limit that can
 * be raced is not a limit.
 *
 * The state lives in `storage` under one key and is loaded once per instance
 * in the constructor (blockConcurrencyWhile). Every mutation writes through.
 * Input gates keep requests from interleaving across a storage await.
 *
 * The Worker talks to it over fetch with tiny JSON bodies — see meterClient.ts.
 * The DO trusts its caller because nothing but the Worker can reach it.
 */
import {
  allowance,
  capsFromEnv,
  closeVoice,
  emptyState,
  openVoice,
  nextDayResetMs,
  purgedState,
  release,
  reserve,
  roll,
  dayKey,
  setTier,
  settle,
  type MeterCaps,
  type MeterState,
  type Tier,
} from './metering';
import { claimGoal, goalStanding } from './goals';
import {
  apply as applyFor,
  cleanNote,
  decide,
  listed,
  remove as removeApplication,
  type ApplicationBook,
} from './applications';
import { apply as betaApply, decide as betaDecide, listed as betaListed, type BetaBook, type BetaValidation } from './beta';

const STATE_KEY = 'state';
/** Plus applications, on the `__global__` instance only. */
const BOOK_KEY = 'applications';
/** Beta tester applications from skeypr.com/beta, on the `__global__` instance too. */
const BETA_KEY = 'beta-applications';

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

/** The env vars the DO reads; a subset of the Worker's Env. */
export interface MeterEnv {
  FREE_DAILY_CAPTURES?: string;
  PLUS_DAILY_CAPTURES?: string;
  PLUS_DAILY_MICROUSD?: string;
  GLOBAL_DAILY_MICROUSD?: string;
  RATE_PER_MINUTE?: string;
  EVERYONE_PLUS?: string;
  FREE_PLANNED_GOALS?: string;
}

export class MeterDO implements DurableObject {
  private state: DurableObjectState;
  private caps: MeterCaps;
  private meter: MeterState | null = null;

  constructor(state: DurableObjectState, env: MeterEnv) {
    this.state = state;
    this.caps = capsFromEnv(env as Record<string, string | undefined>);
    void this.state.blockConcurrencyWhile(async () => {
      this.meter = (await this.state.storage.get<MeterState>(STATE_KEY)) ?? null;
    });
  }

  private current(nowMs: number): MeterState {
    return this.meter ?? emptyState(nowMs);
  }

  private async book(): Promise<ApplicationBook> {
    return (await this.state.storage.get<ApplicationBook>(BOOK_KEY)) ?? {};
  }

  private async write(next: MeterState): Promise<void> {
    this.meter = next;
    await this.state.storage.put(STATE_KEY, next);
  }

  /** The midnight after a purge: nothing of the deleted account stays. */
  async alarm(): Promise<void> {
    if (this.meter?.purgedAt === undefined) return;
    if (this.meter.day === dayKey(Date.now())) return;
    this.meter = null;
    await this.state.storage.deleteAll();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const nowMs = Date.now();
    let body: Record<string, unknown> = {};
    if (request.method === 'POST') {
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        body = {};
      }
    }

    switch (url.pathname) {
      case '/reserve': {
        const est = Number(body.estMicroUsd) || 0;
        const outcome = reserve(this.current(nowMs), this.caps, nowMs, est, { global: body.global === true });
        await this.write(outcome.state);
        if (outcome.ok) {
          return json({ ok: true, reservationId: outcome.reservationId, allowance: outcome.allowance });
        }
        return json({
          ok: false,
          reason: outcome.reason,
          ...(outcome.retryAfterSec !== undefined ? { retryAfterSec: outcome.retryAfterSec } : {}),
          allowance: outcome.allowance,
        });
      }
      case '/settle': {
        const next = settle(this.current(nowMs), String(body.reservationId ?? ''), Number(body.microUsd) || 0, nowMs);
        await this.write(next);
        return json({ ok: true, allowance: allowance(next, this.caps, nowMs) });
      }
      case '/release': {
        const next = release(this.current(nowMs), String(body.reservationId ?? ''), nowMs);
        await this.write(next);
        return json({ ok: true, allowance: allowance(next, this.caps, nowMs) });
      }
      case '/voice/open': {
        const entry = {
          id: String(body.id ?? ''),
          charged: Math.max(0, Math.floor(Number(body.charged) || 0)),
          at: nowMs,
          ...(typeof body.conversationId === 'string' ? { conversationId: body.conversationId } : {}),
        };
        if (!entry.id) return json({ ok: false }, 400);
        await this.write(openVoice(this.current(nowMs), entry, nowMs));
        return json({ ok: true });
      }
      case '/voice/pending': {
        return json({ voice: roll(this.current(nowMs), nowMs).voice ?? [] });
      }
      case '/voice/close': {
        const out = closeVoice(this.current(nowMs), String(body.id ?? ''), Number(body.actualMicroUsd) || 0, nowMs);
        await this.write(out.state);
        return json({ ok: true, refunded: out.refunded, allowance: allowance(out.state, this.caps, nowMs) });
      }
      case '/status': {
        const s = roll(this.current(nowMs), nowMs);
        return json({
          tier: s.tier,
          tierUntil: s.tierUntil,
          productId: s.productId ?? null,
          originalTransactionId: s.originalTransactionId ?? null,
          allowance: allowance(s, this.caps, nowMs),
          month: { count: s.monthCount, microUsd: s.monthMicroUsd },
          total: { count: s.totalCount, microUsd: s.totalMicroUsd },
          goals: goalStanding(s, this.caps.freePlannedGoals),
        });
      }
      case '/goals/claim': {
        const s = roll(this.current(nowMs), nowMs);
        const tier = allowance(s, this.caps, nowMs).tier;
        const out = claimGoal(s, String(body.goalId ?? ''), tier, this.caps.freePlannedGoals);
        if (out.state !== s) await this.write(out.state);
        return json(out.reply);
      }
      case '/tier': {
        const tier: Tier = body.tier === 'plus' ? 'plus' : 'free';
        const until = Number.isFinite(Number(body.until)) && Number(body.until) > 0 ? Number(body.until) : null;
        const next = setTier(this.current(nowMs), tier, until, {
          ...(typeof body.productId === 'string' ? { productId: body.productId } : {}),
          ...(typeof body.originalTransactionId === 'string'
            ? { originalTransactionId: body.originalTransactionId }
            : {}),
        });
        await this.write(next);
        return json({ ok: true, tier: next.tier, tierUntil: next.tierUntil });
      }
      // The day's counters outlive the account; the alarm below clears them.
      case '/purge': {
        const kept = purgedState(this.meter, nowMs);
        this.meter = null;
        await this.state.storage.deleteAll();
        if (kept) {
          await this.write(kept);
          await this.state.storage.setAlarm?.(nextDayResetMs(nowMs));
        }
        return json({ ok: true });
      }
      // Plus applications: only ever called on the `__global__` instance.
      case '/applications/apply': {
        const uid = String(body.uid ?? '');
        if (!uid) return json({ error: 'missing_uid' }, 400);
        const out = applyFor(await this.book(), {
          uid,
          email: typeof body.email === 'string' ? body.email : null,
          note: cleanNote(body.note),
        }, nowMs);
        await this.state.storage.put(BOOK_KEY, out.book);
        return json({ ok: true, application: out.application });
      }
      case '/applications/get': {
        const book = await this.book();
        return json({ application: book[String(body.uid ?? '')] ?? null });
      }
      case '/applications/decide': {
        const status = body.status === 'declined' ? 'declined' : 'approved';
        const next = decide(await this.book(), String(body.uid ?? ''), status, nowMs);
        await this.state.storage.put(BOOK_KEY, next);
        return json({ ok: true, application: next[String(body.uid ?? '')] ?? null });
      }
      case '/applications/remove': {
        await this.state.storage.put(BOOK_KEY, removeApplication(await this.book(), String(body.uid ?? '')));
        return json({ ok: true });
      }
      case '/applications/list': {
        return json({ applications: listed(await this.book()) });
      }
      // Beta testers (src/beta.ts): the site posts, the owner lists and decides.
      case '/beta/apply': {
        const value = body.value as BetaValidation & { ok: true };
        if (!value || value.ok !== true) return json({ error: 'invalid' }, 400);
        const book = (await this.state.storage.get<BetaBook>(BETA_KEY)) ?? {};
        const out = betaApply(book, value, nowMs);
        await this.state.storage.put(BETA_KEY, out.book);
        return json({ ok: true, application: out.application });
      }
      case '/beta/decide': {
        const status = body.status === 'declined' ? 'declined' : 'approved';
        const book = (await this.state.storage.get<BetaBook>(BETA_KEY)) ?? {};
        const next = betaDecide(book, String(body.email ?? ''), status, nowMs);
        await this.state.storage.put(BETA_KEY, next);
        return json({ ok: true, application: next[String(body.email ?? '').toLowerCase()] ?? null });
      }
      case '/beta/list': {
        return json({ applications: betaListed((await this.state.storage.get<BetaBook>(BETA_KEY)) ?? {}) });
      }
      default:
        return json({ error: 'not_found' }, 404);
    }
  }
}
