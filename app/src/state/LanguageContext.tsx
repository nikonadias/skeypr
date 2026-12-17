import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useContext, useEffect, useState, useCallback, useMemo, type ReactNode } from 'react';

import { translate, type Language, type TransKey } from '@/lib/translations';
import { downloadPack, isPackCode, loadCachedPack, PackUnavailableError, type LanguagePack } from '@/services/languagePacks';

/**
 * App-wide localization.
 *
 * Two languages ship in the binary (English, Spanish). Every other language
 * is a pack downloaded from the relay the first time it is chosen and kept on
 * the phone (services/languagePacks). `t(key)` reads the pack first, then the
 * built-in catalog for `lang`, then English, then the key, so the UI never
 * renders blank. `lang` is the built-in language that drives month and day
 * names; `locale` is what the person actually picked ('pt', 'ja', or 'en').
 *
 * - `locale` persists to AsyncStorage under 'skeypr_lang'.
 * - On first launch (no saved value) the device locale seeds the default.
 *
 * expo-localization is NOT installed; the device language comes from Intl.
 */

const KEY = 'skeypr_lang';
const BUILT_IN: readonly Language[] = ['en', 'es'];

/** Best-effort device language via Intl; always safe, always returns a built-in Language. */
function detectDeviceLang(): Language {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale; // e.g. "es-MX"
    const code = locale.slice(0, 2).toLowerCase();
    return (BUILT_IN as readonly string[]).includes(code) ? (code as Language) : 'en';
  } catch {
    return 'en';
  }
}

export type SetLocaleOutcome = 'ok' | 'unavailable' | 'offline';

interface LanguageContextType {
  /** The built-in language behind month and day names ('en' or 'es'). */
  lang: Language;
  /** What the person picked: a built-in code or a pack code. */
  locale: string;
  /** Switch language. A pack code downloads the pack first; the outcome says how it went. */
  setLang: (lang: Language) => void;
  setLocale: (code: string) => Promise<SetLocaleOutcome>;
  /** True once the person chose a language in the app, not just the phone default. */
  picked: boolean;
  /** True while a pack is downloading. */
  downloading: string | null;
  /** Translate a key to the active language. */
  t: (key: TransKey) => string;
  /** True once the persisted language has been loaded. */
  ready: boolean;
}

const LanguageContext = createContext<LanguageContextType | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Language>('en');
  const [locale, setLocaleState] = useState<string>('en');
  const [pack, setPack] = useState<LanguagePack | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [picked, setPicked] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const saved = await AsyncStorage.getItem(KEY);
        if (!active) return;
        if (saved) setPicked(true);
        if (saved && (BUILT_IN as readonly string[]).includes(saved)) {
          setLangState(saved as Language);
          setLocaleState(saved);
        } else if (saved && isPackCode(saved)) {
          const cached = await loadCachedPack(saved);
          if (!active) return;
          if (cached) {
            setPack(cached);
            setLangState(cached.dateLang);
            setLocaleState(saved);
          } else {
            setLangState(detectDeviceLang());
            setLocaleState(detectDeviceLang());
          }
        } else {
          const d = detectDeviceLang();
          setLangState(d);
          setLocaleState(d);
        }
      } catch {
        if (active) {
          const d = detectDeviceLang();
          setLangState(d);
          setLocaleState(d);
        }
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const persist = (code: string) => {
    // Fire-and-forget persistence; a storage failure must not crash the UI.
    setPicked(true);
    AsyncStorage.setItem(KEY, code).catch(() => {
      // language still applied in-memory for this session
    });
  };

  const setLang = useCallback((next: Language) => {
    setPack(null);
    setLangState(next);
    setLocaleState(next);
    persist(next);
  }, []);

  const setLocale = useCallback(
    async (code: string): Promise<SetLocaleOutcome> => {
      if ((BUILT_IN as readonly string[]).includes(code)) {
        setLang(code as Language);
        return 'ok';
      }
      if (!isPackCode(code)) return 'unavailable';
      setDownloading(code);
      try {
        const got = (await loadCachedPack(code)) ?? (await downloadPack(code));
        setPack(got);
        setLangState(got.dateLang);
        setLocaleState(code);
        persist(code);
        return 'ok';
      } catch (e) {
        return e instanceof PackUnavailableError ? 'unavailable' : 'offline';
      } finally {
        setDownloading(null);
      }
    },
    [setLang],
  );

  const t = useCallback(
    (key: TransKey) => {
      if (pack) {
        const v = Object.prototype.hasOwnProperty.call(pack.strings, key) ? pack.strings[key] : undefined;
        if (typeof v === 'string' && v) return v;
      }
      return translate(lang, key);
    },
    [lang, pack],
  );

  const value = useMemo<LanguageContextType>(
    () => ({ lang, locale, picked, setLang, setLocale, downloading, t, ready }),
    [lang, locale, picked, setLang, setLocale, downloading, t, ready],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextType {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error('useLanguage must be used within a LanguageProvider');
  return ctx;
}
