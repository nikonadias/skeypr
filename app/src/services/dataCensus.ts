import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';

import { getStoreFaults, type StoreFault } from '@/services/persistentStore';
import type { ContactList, OutreachContact } from '@/types/outreach';

/**
 * Data census — the ship gate for app updates.
 *
 * RULE (Niko, 2026-08-29): no update ships without a census taken before it and
 * after it, and the "before" snapshot is a BACKUP, not just a number. Any
 * unexplained drop between the two blocks the release.
 *
 * Why counts alone are not enough: a migration that drops a renamed field
 * leaves the contact count identical while silently emptying `custom` (the
 * preserved CSV columns) or orphaning follow-up reminder links. The integrity
 * checks below exist for exactly those failures.
 *
 * PRIVACY: this reads AsyncStorage only. The Vault (`skeypr_vault_*`) lives in
 * expo-secure-store and is deliberately NOT part of any census or backup — see
 * the privacy guarantee at the top of services/vault.ts. The filter below is
 * belt-and-braces in case a vault key ever lands in AsyncStorage by mistake.
 *
 * Full rule: ~/.skeypr/knowledge/procedures/app-update-data-census.md
 */

const APP_PREFIX = 'skeypr_';
const VAULT_PREFIX = 'skeypr_vault_';
const ENVELOPE_TAG = '__skeypr';

export interface KeyStat {
  key: string;
  present: boolean;
  bytes: number;
  /** Schema version from the envelope, or null for a legacy/unversioned blob. */
  version: number | null;
}

export interface IntegrityCheck {
  label: string;
  ok: boolean;
  detail: string;
}

export interface DataCensus {
  takenAt: string;
  appVersion: string;
  keys: KeyStat[];
  counts: Record<string, number>;
  integrity: IntegrityCheck[];
  /** Stores frozen this session because they could not be read. */
  faults: StoreFault[];
  /** Quarantined blobs found on disk (`<key>__corrupt__<ts>`). */
  quarantined: string[];
}

/** Unwrap the versioned envelope, tolerating legacy bare JSON. */
function unwrap(parsed: unknown): { data: unknown; version: number | null } {
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    ENVELOPE_TAG in (parsed as Record<string, unknown>)
  ) {
    const env = parsed as { v?: number; data?: unknown };
    return { data: env.data, version: typeof env.v === 'number' ? env.v : null };
  }
  return { data: parsed, version: null };
}

/** Parse without ever throwing — the census must survive corrupt data, not die on it. */
function safeParse(raw: string | null): { data: unknown; version: number | null } {
  if (raw === null || raw === '') return { data: undefined, version: null };
  try {
    return unwrap(JSON.parse(raw));
  } catch {
    return { data: undefined, version: null };
  }
}

function asArray(data: unknown): unknown[] {
  return Array.isArray(data) ? data : [];
}

/** All app-owned AsyncStorage keys, excluding the Vault namespace. */
export async function appStorageKeys(): Promise<string[]> {
  const all = await AsyncStorage.getAllKeys();
  return all
    .filter((k) => k.startsWith(APP_PREFIX) && !k.startsWith(VAULT_PREFIX))
    .sort();
}

/**
 * THE BACKUP. Raw bytes of every app key, exactly as stored. This is the part
 * that lets a bad update be undone; the counts only tell you it happened.
 */
export async function dumpAllStores(): Promise<Record<string, string | null>> {
  const keys = await appStorageKeys();
  const pairs = await AsyncStorage.multiGet(keys);
  const out: Record<string, string | null> = {};
  for (const [k, v] of pairs) out[k] = v;
  return out;
}

export async function takeCensus(): Promise<DataCensus> {
  const keys = await appStorageKeys();
  const pairs = await AsyncStorage.multiGet(keys);
  const raw = new Map(pairs.map(([k, v]) => [k, v]));

  const keyStats: KeyStat[] = keys.map((key) => {
    const value = raw.get(key) ?? null;
    return {
      key,
      present: value !== null,
      bytes: value ? value.length : 0,
      version: safeParse(value).version,
    };
  });

  const contacts = asArray(safeParse(raw.get('skeypr_outreach_contacts') ?? null).data) as OutreachContact[];
  const lists = asArray(safeParse(raw.get('skeypr_outreach_lists') ?? null).data) as ContactList[];
  const reminders = asArray(safeParse(raw.get('skeypr_reminders') ?? null).data);

  const counts: Record<string, number> = {
    'outreach.lists': lists.length,
    'outreach.contacts': contacts.length,
    'outreach.touches': contacts.reduce((n, c) => n + asArray(c?.touches).length, 0),
    'outreach.followUps': contacts.filter((c) => c?.nextFollowUpAt).length,
    reminders: reminders.length,
    events: asArray(safeParse(raw.get('skeypr_events') ?? null).data).length,
    elements: asArray(safeParse(raw.get('skeypr_elements') ?? null).data).length,
    signals: asArray(safeParse(raw.get('skeypr_signals') ?? null).data).length,
    sessions: asArray(safeParse(raw.get('skeypr_sessions') ?? null).data).length,
    journal: asArray(safeParse(raw.get('skeypr_journal') ?? null).data).length,
    goals: asArray(safeParse(raw.get('skeypr_goals') ?? null).data).length,
    habits: asArray(safeParse(raw.get('skeypr_habits') ?? null).data).length,
    hourNotes: asArray(safeParse(raw.get('skeypr_hour_notes') ?? null).data).length,
    callNotes: asArray(safeParse(raw.get('skeypr_call_notes') ?? null).data).length,
    textTemplates: asArray(safeParse(raw.get('skeypr_text_templates') ?? null).data).length,
    calendarFeeds: asArray(safeParse(raw.get('skeypr_calendar_feeds') ?? null).data).length,
  };

  // Per-outcome touch breakdown — a migration that mangles the outcome union
  // keeps the total identical while destroying the pipeline view.
  for (const c of contacts) {
    for (const touch of asArray(c?.touches) as { outcome?: string }[]) {
      const key = `outreach.touch.${touch?.outcome ?? 'unknown'}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  // Contacts per list, so losing one list is visible even at a stable total.
  for (const l of lists) {
    counts[`outreach.list.${l?.id ?? 'unknown'}`] = contacts.filter((c) => c?.listId === l?.id).length;
  }

  const listIds = new Set(lists.map((l) => l?.id));
  const orphans = contacts.filter((c) => !listIds.has(c?.listId));
  const reminderIds = new Set((reminders as { id?: string }[]).map((r) => r?.id));
  const deadFollowUps = contacts.filter(
    (c) => c?.followUpReminderId && !reminderIds.has(c.followUpReminderId),
  );
  const missingCustom = contacts.filter(
    (c) => c && (typeof c.custom !== 'object' || c.custom === null),
  );
  const missingArrays = contacts.filter(
    (c) => c && (!Array.isArray(c.phones) || !Array.isArray(c.emails) || !Array.isArray(c.touches)),
  );

  const integrity: IntegrityCheck[] = [
    {
      label: 'every contact belongs to a real list',
      ok: orphans.length === 0,
      detail: orphans.length === 0 ? 'ok' : `${orphans.length} orphaned contact(s)`,
    },
    {
      label: 'every followUpReminderId resolves',
      ok: deadFollowUps.length === 0,
      detail: deadFollowUps.length === 0 ? 'ok' : `${deadFollowUps.length} dangling follow-up link(s)`,
    },
    {
      label: 'custom CSV columns preserved',
      ok: missingCustom.length === 0,
      detail: missingCustom.length === 0 ? 'ok' : `${missingCustom.length} contact(s) lost their custom map`,
    },
    {
      label: 'contact collection fields intact',
      ok: missingArrays.length === 0,
      detail: missingArrays.length === 0 ? 'ok' : `${missingArrays.length} contact(s) missing phones/emails/touches`,
    },
  ];

  return {
    takenAt: new Date().toISOString(),
    appVersion: String(Constants.expoConfig?.version ?? 'unknown'),
    keys: keyStats,
    counts,
    integrity,
    faults: getStoreFaults(),
    quarantined: keys.filter((k) => k.includes('__corrupt__')),
  };
}

export interface CensusDelta {
  label: string;
  before: number;
  after: number;
  delta: number;
}

/**
 * Compare two censuses. Any negative delta is a ship-blocker unless the release
 * intentionally removes data — there is no automatic "acceptable shrink".
 */
export function diffCensus(before: DataCensus, after: DataCensus): CensusDelta[] {
  const labels = new Set([...Object.keys(before.counts), ...Object.keys(after.counts)]);
  return [...labels]
    .map((label) => {
      const b = before.counts[label] ?? 0;
      const a = after.counts[label] ?? 0;
      return { label, before: b, after: a, delta: a - b };
    })
    .filter((d) => d.delta !== 0)
    .sort((x, y) => x.delta - y.delta);
}

/** True when the "after" census is safe to ship. */
export function censusPasses(before: DataCensus, after: DataCensus): boolean {
  if (after.faults.length > 0) return false;
  if (after.integrity.some((i) => !i.ok)) return false;
  return diffCensus(before, after).every((d) => d.delta >= 0);
}

/** Human-readable census + delta report. */
export function formatCensus(census: DataCensus, previous?: DataCensus): string {
  const lines: string[] = [
    `Skeypr data census — ${census.takenAt}`,
    `app version: ${census.appVersion}`,
    '',
    'COUNTS',
    ...Object.entries(census.counts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `  ${k.padEnd(34)} ${v}`),
    '',
    'INTEGRITY',
    ...census.integrity.map((i) => `  [${i.ok ? 'ok ' : 'FAIL'}] ${i.label} — ${i.detail}`),
    '',
    'KEYS',
    ...census.keys.map(
      (k) => `  ${k.key.padEnd(34)} ${k.present ? `${k.bytes}b` : 'absent'} v${k.version ?? 0}`,
    ),
  ];
  if (census.faults.length) {
    lines.push('', 'FROZEN STORES (failed to load — writes disabled)');
    for (const f of census.faults) {
      lines.push(`  ${f.key}: ${f.reason}${f.quarantineKey ? ` → ${f.quarantineKey}` : ''}`);
    }
  }
  if (census.quarantined.length) {
    lines.push('', 'QUARANTINED BLOBS', ...census.quarantined.map((q) => `  ${q}`));
  }
  if (previous) {
    const deltas = diffCensus(previous, census);
    lines.push('', `DELTA vs ${previous.takenAt}`);
    if (!deltas.length) lines.push('  (no change)');
    for (const d of deltas) {
      lines.push(`  ${d.delta < 0 ? 'LOSS ' : '     '}${d.label.padEnd(30)} ${d.before} → ${d.after} (${d.delta > 0 ? '+' : ''}${d.delta})`);
    }
    lines.push('', censusPasses(previous, census) ? 'RESULT: PASS' : 'RESULT: FAIL — do not ship');
  }
  return lines.join('\n');
}
