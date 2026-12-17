import { readAsStringAsync } from 'expo-file-system/legacy';
import { Buffer } from 'buffer';

import { BYO_MODEL, BYO_TOKEN, anthropicMessages, closedSchema, replyText, stripFence } from './byoKey';
import { RELAY_URL } from './cloudCapture';
import { requireConsent } from './privacy';
import type { ParsedContact } from '@/types/outreach';

/**
 * Turn attachments the person picked in Add into contacts, by asking the relay's
 * AI to read them. Images (business cards, screenshots), PDFs and vcards all go
 * the same way: the file is read as base64 and sent as an attachment alongside
 * the person's own command ("add these to my contacts"). The model returns
 * structured contacts; NOTHING is saved here — the caller shows them for the
 * person to confirm, because an agent that files people away on its own is
 * exactly what the approval gate exists to prevent.
 *
 * The same `skeyprCloud` consent as every other cloud path gates the send, and
 * is re-checked at the wire, not just in the UI.
 */

/** The one model in the relay's table that reasons over files well. */
const EXTRACT_MODEL = 'skeypr-reason';
export const EXTRACT_TIMEOUT_MS = 45_000;
/** Matches the relay's own caps so we fail with a clear message, not a 400. */
export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export interface PickedFile {
  uri: string;
  mimeType: string;
  name: string;
  /** Bytes, when the picker reported it. */
  size?: number;
}

export class ExtractError extends Error {}
export class ExtractConsentError extends ExtractError {}
export class ExtractQuotaError extends ExtractError {
  upgradeable: boolean;
  constructor(message: string, upgradeable: boolean) {
    super(message);
    this.upgradeable = upgradeable;
  }
}

/** What the model is asked to return, and what the caller normalizes against. */
const CONTACTS_SCHEMA = {
  type: 'object',
  properties: {
    contacts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          company: { type: 'string' },
          title: { type: 'string' },
          phones: { type: 'array', items: { type: 'string' } },
          emails: { type: 'array', items: { type: 'string' } },
        },
        required: ['name'],
      },
    },
  },
  required: ['contacts'],
} as const;

const SYSTEM = [
  'You read the attached files and pull out the people in them as contacts:',
  'business cards, email signatures, screenshots of a chat, a vcard, a list of names.',
  'Return ONLY JSON matching the schema, one object per person.',
  'Copy names, companies, titles, phone numbers and emails exactly as written.',
  'Omit a field you cannot see rather than guessing. If there are no people, return an empty list.',
].join(' ');

/** An extracted person before they are saved — the caller renders these to confirm. */
export interface ExtractedContact {
  name: string;
  company?: string;
  title?: string;
  phones: string[];
  emails: string[];
}

const cleanList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean) : [];

const cleanStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Model JSON → the contacts we trust: a real name, and at least a name is required. */
export function normalizeExtracted(raw: unknown): ExtractedContact[] {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  const list = (parsed as { contacts?: unknown })?.contacts;
  if (!Array.isArray(list)) return [];
  const out: ExtractedContact[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const name = cleanStr(c.name);
    if (!name) continue; // a contact with no name is not a contact
    const company = cleanStr(c.company);
    const title = cleanStr(c.title);
    out.push({
      name,
      ...(company ? { company } : {}),
      ...(title ? { title } : {}),
      phones: cleanList(c.phones),
      emails: cleanList(c.emails),
    });
  }
  return out;
}

/** An ExtractedContact as the stores want it. Title, when present, is kept in custom. */
export function toParsedContact(c: ExtractedContact): ParsedContact {
  return {
    name: c.name,
    phones: c.phones,
    emails: c.emails,
    ...(c.company ? { company: c.company } : {}),
    tags: ['scanned'],
    custom: c.title ? { title: c.title } : {},
  };
}

const guessMime = (name: string, given?: string): string => {
  if (given && given !== 'application/octet-stream') return given.toLowerCase();
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const map: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
    heic: 'image/heic', heif: 'image/heif', pdf: 'application/pdf',
    vcf: 'text/vcard', txt: 'text/plain',
  };
  return map[ext] ?? 'application/octet-stream';
};

/**
 * Read the files, ask the relay, return contacts to confirm. Throws a typed
 * error the caller turns into one line: consent off, over quota, or unavailable.
 */
export async function extractContacts(
  files: PickedFile[],
  command: string,
  accessToken: string,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ contacts: ExtractedContact[]; servedBy?: string }> {
  if (files.length === 0) throw new ExtractError('no files to read');
  if (files.length > MAX_FILES) throw new ExtractError(`Attach up to ${MAX_FILES} files at a time.`);

  try {
    await requireConsent('skeyprCloud');
  } catch {
    throw new ExtractConsentError('Turn on Skeypr AI to read attachments.');
  }

  const attachments = [];
  for (const f of files) {
    if (f.size && f.size > MAX_FILE_BYTES) throw new ExtractError(`"${f.name}" is too large (max 5 MB).`);
    const data = await readAsStringAsync(f.uri, { encoding: 'base64' });
    if ((data.length * 3) / 4 > MAX_FILE_BYTES) throw new ExtractError(`"${f.name}" is too large (max 5 MB).`);
    attachments.push({ mimeType: guessMime(f.name, f.mimeType), data });
  }

  if (accessToken === BYO_TOKEN) return byoExtract(attachments, command, options);

  const doFetch = options.fetchImpl ?? fetch;
  const controller = options.signal ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), EXTRACT_TIMEOUT_MS) : null;

  let response: Response;
  try {
    response = await doFetch(`${RELAY_URL}/ai/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      signal: options.signal ?? controller!.signal,
      body: JSON.stringify({
        model: EXTRACT_MODEL,
        system: SYSTEM,
        messages: [{ role: 'user', content: command.trim() || 'Add the people in these files to my contacts.', attachments }],
        maxOutputTokens: 2048,
        temperature: 0,
        json: true,
        jsonSchema: CONTACTS_SCHEMA,
      }),
    });
  } catch (error) {
    throw new ExtractError(error instanceof Error && error.name === 'AbortError' ? 'Reading the files timed out.' : 'Skeypr could not reach the network.');
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!response.ok) {
    let detail: Record<string, unknown> = {};
    try {
      detail = (await response.json()) as Record<string, unknown>;
    } catch {
      // status only
    }
    if (response.status === 429 && detail.error === 'daily_cap') {
      throw new ExtractQuotaError('You have used today’s AI allowance.', detail.upgradeable === true);
    }
    if (response.status === 503) throw new ExtractError('Skeypr AI is busy right now. Try again in a moment.');
    throw new ExtractError(`Skeypr could not read the files (${response.status}).`);
  }

  let body: { text?: string; servedBy?: string };
  try {
    body = (await response.json()) as typeof body;
  } catch {
    throw new ExtractError('Skeypr returned something unreadable.');
  }
  return { contacts: normalizeExtracted(body.text), ...(body.servedBy ? { servedBy: body.servedBy } : {}) };
}

/**
 * The same read on the person's own Anthropic key: images go as image blocks,
 * PDFs as document blocks, anything else (a vcard) as text.
 */
async function byoExtract(
  attachments: { mimeType: string; data: string }[],
  command: string,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal },
): Promise<{ contacts: ExtractedContact[]; servedBy?: string }> {
  const blocks: Record<string, unknown>[] = attachments.map((a) => {
    if (a.mimeType.startsWith('image/')) return { type: 'image', source: { type: 'base64', media_type: a.mimeType, data: a.data } };
    if (a.mimeType === 'application/pdf') return { type: 'document', source: { type: 'base64', media_type: a.mimeType, data: a.data } };
    return { type: 'text', text: Buffer.from(a.data, 'base64').toString('utf8') };
  });
  blocks.push({ type: 'text', text: command.trim() || 'Add the people in these files to my contacts.' });
  const result = await anthropicMessages(
    {
      model: BYO_MODEL,
      max_tokens: 2048,
      thinking: { type: 'between_tools' },
      output_config: { effort: 'low', format: { type: 'json_schema', schema: closedSchema(CONTACTS_SCHEMA) } },
      system: SYSTEM,
      messages: [{ role: 'user', content: blocks }],
    },
    { timeoutMs: EXTRACT_TIMEOUT_MS, signal: options.signal, fetchImpl: options.fetchImpl },
  );
  if (!result.ok) {
    if (result.status === 401) throw new ExtractError('Your Anthropic key was rejected. Check it in Settings, Privacy.');
    throw new ExtractError(result.status === 0 ? 'Skeypr could not reach the network.' : `Anthropic could not read the files (${result.reason}).`);
  }
  return { contacts: normalizeExtracted(stripFence(replyText(result.json))), servedBy: BYO_MODEL };
}
