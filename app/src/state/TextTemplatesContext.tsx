import {
  isObjectArray,
  loadStore,
  persist,
  type StoreSpec,
} from '@/services/persistentStore';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { outreachId } from '@/services/outreachHelpers';
import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';
import { SEED_TEMPLATES, type TextTemplate } from '@/services/textTemplates';

/**
 * Pre-written text templates store. AsyncStorage-persisted with the same
 * hydrate-then-mirror pattern as OutreachContext/ScriptsContext. Seeded with
 * SEED_TEMPLATES on true first run (no stored key) so the picker demonstrates
 * the placeholder syntax; deleting every template stores `[]` and stays empty.
 */
interface TextTemplatesContextType {
  templates: TextTemplate[];
  ready: boolean;
  addTemplate: (name: string, body: string) => TextTemplate;
  updateTemplate: (id: string, updates: { name?: string; body?: string }) => void;
  deleteTemplate: (id: string) => void;
}

const TextTemplatesContext = createContext<TextTemplatesContextType | null>(null);

const KEY = 'skeypr_text_templates';

const TEMPLATES_STORE: StoreSpec<TextTemplate[]> = {
  key: KEY, fallback: [], version: 1, migrations: [(d) => d], validate: isObjectArray,
};

export function TextTemplatesProvider({ children }: { children: ReactNode }) {
  const [templates, setTemplates] = useState<TextTemplate[]>([]);
  const [ready, setReady] = useState(false);
  const hydrated = useRef(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const loaded = await loadStore(TEMPLATES_STORE);
      // `absent` means a first run and should seed; a frozen/unreadable store
      // must NOT reseed, or the seeds would look like real data to the user.
      const stored = loaded.status === 'absent' && loaded.writable ? null : loaded.value;
      if (!active) return;
      setTemplates(
        stored ??
          SEED_TEMPLATES.map((s) => ({
            id: outreachId(),
            name: s.name,
            body: s.body,
            createdAt: new Date().toISOString(),
          })),
      );
      hydrated.current = true;
      setReady(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated.current) persist(KEY, templates);
  }, [templates]);

  useStoreSync(SYNC.textTemplates, templates, setTemplates, { hydrated: ready });

  const addTemplate = (name: string, body: string): TextTemplate => {
    const template: TextTemplate = {
      id: outreachId(),
      name: name.trim() || 'Untitled',
      body: body.trim(),
      createdAt: new Date().toISOString(),
    };
    setTemplates((prev) => [...prev, template]);
    return template;
  };

  const updateTemplate: TextTemplatesContextType['updateTemplate'] = (id, updates) =>
    setTemplates((prev) =>
      prev.map((t) =>
        t.id === id
          ? {
              ...t,
              name: updates.name !== undefined ? updates.name.trim() || t.name : t.name,
              body: updates.body !== undefined ? updates.body.trim() : t.body,
            }
          : t,
      ),
    );

  const deleteTemplate = (id: string) => setTemplates((prev) => prev.filter((t) => t.id !== id));

  return (
    <TextTemplatesContext.Provider
      value={{ templates, ready, addTemplate, updateTemplate, deleteTemplate }}>
      {children}
    </TextTemplatesContext.Provider>
  );
}

export function useTextTemplates() {
  const ctx = useContext(TextTemplatesContext);
  if (!ctx) throw new Error('useTextTemplates must be used within a TextTemplatesProvider');
  return ctx;
}
