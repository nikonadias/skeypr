import AsyncStorage from '@react-native-async-storage/async-storage';

import { RELAY_URL } from '@/ai/cloudCapture';
import type { Language } from '@/lib/translations';

/**
 * Languages beyond the two that ship in the binary (English and Spanish)
 * arrive as packs: a JSON map of the same keys, fetched from the relay the
 * first time the person picks the language and kept on the phone. The app
 * stays small and still speaks widely (Eli, 2026-11-01: "they dont need to
 * come pre installed i dont want to make this a huge application").
 *
 * A pack is a plain map {key: text}. Anything missing falls back to English.
 * Month and day names stay in the pack's `dateLang` (en or es) until a pack
 * carries its own; the picker lists what the relay publishes.
 */
export interface LanguagePack {
  code: string;
  /** How the language names itself. */
  nativeLabel: string;
  /** The built-in language used for month and day names while the pack has none. */
  dateLang: Language;
  strings: Record<string, string>;
  fetchedAt: number;
}

export interface PackListing {
  code: string;
  nativeLabel: string;
  label: string;
}

/** The languages the relay knows how to publish. The picker shows these; a tap downloads. */
export const PACK_LANGUAGES: PackListing[] = [
  { code: 'pt', nativeLabel: 'Português', label: 'Portuguese' },
  { code: 'fr', nativeLabel: 'Français', label: 'French' },
  { code: 'de', nativeLabel: 'Deutsch', label: 'German' },
  { code: 'it', nativeLabel: 'Italiano', label: 'Italian' },
  { code: 'he', nativeLabel: 'עברית', label: 'Hebrew' },
  { code: 'ar', nativeLabel: 'العربية', label: 'Arabic' },
  { code: 'hi', nativeLabel: 'हिन्दी', label: 'Hindi' },
  { code: 'zh', nativeLabel: '中文', label: 'Chinese' },
  { code: 'ja', nativeLabel: '日本語', label: 'Japanese' },
  { code: 'ko', nativeLabel: '한국어', label: 'Korean' },
  { code: 'ru', nativeLabel: 'Русский', label: 'Russian' },
  { code: 'tl', nativeLabel: 'Filipino', label: 'Filipino' },
];

const packKey = (code: string) => `skeypr_i18n_pack_${code}`;

export function isPackCode(code: string): boolean {
  return PACK_LANGUAGES.some((p) => p.code === code);
}

export async function loadCachedPack(code: string): Promise<LanguagePack | null> {
  try {
    const raw = await AsyncStorage.getItem(packKey(code));
    if (!raw) return null;
    const v = JSON.parse(raw) as LanguagePack;
    return v && typeof v.strings === 'object' ? v : null;
  } catch {
    return null;
  }
}

export class PackUnavailableError extends Error {}

/** Fetch a pack from the relay and keep it. Throws PackUnavailableError when the relay has none yet. */
export async function downloadPack(code: string, fetchImpl: typeof fetch = fetch): Promise<LanguagePack> {
  const listing = PACK_LANGUAGES.find((p) => p.code === code);
  if (!listing) throw new PackUnavailableError(code);
  const response = await fetchImpl(`${RELAY_URL}/i18n/${encodeURIComponent(code)}.json`);
  if (response.status === 404) throw new PackUnavailableError(code);
  if (!response.ok) throw new Error(`pack ${code}: ${response.status}`);
  const body = (await response.json()) as { strings?: Record<string, unknown>; dateLang?: string };
  const strings: Record<string, string> = {};
  for (const [k, v] of Object.entries(body.strings ?? {})) if (typeof v === 'string') strings[k] = v;
  if (Object.keys(strings).length === 0) throw new PackUnavailableError(code);
  const pack: LanguagePack = {
    code,
    nativeLabel: listing.nativeLabel,
    dateLang: body.dateLang === 'es' ? 'es' : 'en',
    strings,
    fetchedAt: Date.now(),
  };
  try {
    await AsyncStorage.setItem(packKey(code), JSON.stringify(pack));
  } catch {
    // still usable this session
  }
  return pack;
}

export async function forgetPack(code: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(packKey(code));
  } catch {
    // nothing to forget
  }
}
