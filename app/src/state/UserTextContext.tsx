import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { BATCH_GAP_MS, BATCH_SIZE, needsTranslation, translatable, translateTexts } from '@/services/userText';
import { useAuth } from '@/state/AuthContext';
import { useLanguage } from '@/state/LanguageContext';

/**
 * What the person typed, shown in the language they picked. The stored text
 * never changes, so edit screens, sync and the agent all keep the original;
 * only the display reads a translated copy, cached on the phone per language.
 * Nothing runs until the person picks a language in the app, nothing runs for
 * English, and with Skeypr AI off nothing is sent at all.
 */
const QUEUE_DELAY_MS = 400;
const cacheKey = (locale: string) => `skeypr_usertext_${locale}`;

interface UserTextValue {
  /** The text in the picked language, or as typed until a copy exists. */
  tx: (text: string) => string;
}

const UserTextContext = createContext<UserTextValue>({ tx: (s) => s });

/** Own keys holding strings only: a title of __proto__ or constructor is not in the cache by accident. */
function lookup(cache: Record<string, string>, text: string): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(cache, text)) return undefined;
  const hit = cache[text];
  return typeof hit === 'string' && hit ? hit : undefined;
}

export function UserTextProvider({ children }: { children: ReactNode }) {
  const { locale, picked } = useLanguage();
  const { getIdToken, status } = useAuth();
  const active = picked && needsTranslation(locale);
  const [cache, setCache] = useState<Record<string, string>>({});
  const queue = useRef(new Set<string>());
  const tried = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const running = useRef(false);
  /** The language being served, set only once its cache is on hand. */
  const loadedFor = useRef<string | null>(null);
  /** That language's copies, and only that language's: what gets written to its storage. */
  const stored = useRef<Record<string, string>>({});
  /** Moves on every language change, so a batch that was in flight knows it is stale. */
  const generation = useRef(0);
  const flushRef = useRef<() => Promise<void>>(async () => {});

  const schedule = useCallback((delay = QUEUE_DELAY_MS) => {
    if (!timer.current) timer.current = setTimeout(() => void flushRef.current(), delay);
  }, []);

  const flush = useCallback(async () => {
    timer.current = null;
    const target = loadedFor.current;
    if (running.current || !target) return;
    running.current = true;
    const mine = generation.current;
    let again: number | null = null;
    try {
      const token = await getIdToken();
      if (!token) return;
      if (generation.current !== mine) {
        again = QUEUE_DELAY_MS;
        return;
      }
      const texts = [...queue.current].slice(0, BATCH_SIZE);
      if (texts.length === 0) return;
      texts.forEach((s) => queue.current.delete(s));
      const got = await translateTexts(texts, target, token);
      if (generation.current !== mine) {
        // Picked another language while this was out. These copies are for a
        // language nobody is looking at; dropped, never merged into the new one.
        again = QUEUE_DELAY_MS;
        return;
      }
      const next = { ...stored.current, ...got };
      stored.current = next;
      setCache(next);
      AsyncStorage.setItem(cacheKey(target), JSON.stringify(next)).catch(() => {});
      again = BATCH_GAP_MS;
    } catch {
      // No consent, out of allowance or offline: stay as typed, try again next launch.
      if (generation.current === mine) queue.current.clear();
      else again = QUEUE_DELAY_MS;
    } finally {
      running.current = false;
      if (again !== null && queue.current.size > 0) schedule(again);
    }
  }, [getIdToken, schedule]);

  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  useEffect(() => {
    let alive = true;
    generation.current += 1;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    queue.current.clear();
    tried.current.clear();
    loadedFor.current = null;
    stored.current = {};
    setCache({});
    if (!active) return;
    void (async () => {
      const raw = await AsyncStorage.getItem(cacheKey(locale)).catch(() => null);
      if (!alive) return;
      let loaded: Record<string, string> = {};
      try {
        const parsed: unknown = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) loaded = parsed as Record<string, string>;
      } catch {
        // A bad cache only costs a fresh translation.
      }
      stored.current = loaded;
      setCache(loaded);
      loadedFor.current = locale;
      // What rendered before the cache arrived was queued blind. Anything the
      // phone already has a copy of must not go to the AI again.
      for (const text of [...queue.current]) if (lookup(loaded, text)) queue.current.delete(text);
      if (queue.current.size > 0) schedule();
    })();
    return () => {
      alive = false;
    };
  }, [active, locale, schedule]);

  // Labels queued while signed out wait here for the sign in.
  useEffect(() => {
    if (status === 'signedIn' && queue.current.size > 0 && loadedFor.current) schedule();
  }, [status, schedule]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const tx = useCallback(
    (text: string) => {
      if (!active || !text) return text;
      const hit = lookup(cache, text);
      if (hit) return hit;
      if (translatable(text) && !tried.current.has(text)) {
        tried.current.add(text);
        queue.current.add(text);
        if (loadedFor.current === locale) schedule();
      }
      return text;
    },
    [active, cache, locale, schedule],
  );

  const value = useMemo(() => ({ tx }), [tx]);
  return <UserTextContext.Provider value={value}>{children}</UserTextContext.Provider>;
}

export function useUserText(): UserTextValue {
  return useContext(UserTextContext);
}

/** Inside a Text: the person's words in the picked language. */
export function UserString({ text }: { text: string }) {
  const { tx } = useUserText();
  return <>{tx(text)}</>;
}
