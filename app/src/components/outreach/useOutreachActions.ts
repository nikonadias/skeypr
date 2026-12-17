import * as Linking from 'expo-linking';
import { useEffect, useRef } from 'react';
import { Alert, AppState, Platform } from 'react-native';

import { smsUrl, touchNoteForBody } from '@/services/textTemplates';
import { useOutreach } from '@/state/OutreachContext';
import type { OutreachContact } from '@/types/outreach';

/**
 * One-tap outreach actions (tel:/sms:/mailto: via expo-linking) with automatic
 * touch logging:
 *
 * - Calls: launching `tel:` backgrounds the app; when it becomes active again
 *   (past the bounce guard, so a dismissed dial sheet doesn't count) an
 *   'attempted' call touch is logged immediately — the call is on the record
 *   even if the outcome sheet gets skipped — then `onCallReturn(contactId,
 *   touchId)` fires so the caller can present LogTouchSheet to upgrade that
 *   same touch (via updateTouch) rather than append a duplicate.
 * - Texts: `sendText` opens the composer with an optional prefilled body and
 *   logs a 'sent' text touch right away, with the body as the timeline note.
 *
 * Compliance: each action targets exactly one user-imported contact —
 * there is deliberately no bulk/multi-select variant of this hook.
 */
export function useOutreachActions(onCallReturn: (contactId: string, touchId: string) => void) {
  const { logTouch } = useOutreach();
  const pendingCall = useRef<{ contactId: string; leftAt: number } | null>(null);
  const onReturnRef = useRef(onCallReturn);
  const logRef = useRef(logTouch);
  useEffect(() => {
    onReturnRef.current = onCallReturn;
    logRef.current = logTouch;
  }, [onCallReturn, logTouch]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active' || !pendingCall.current) return;
      const p = pendingCall.current;
      pendingCall.current = null;
      // Ignore instant bounces (e.g. the tel: permission alert was dismissed
      // without ever leaving the app).
      if (Date.now() - p.leftAt > 1000) {
        const touchId = logRef.current(p.contactId, { kind: 'call', outcome: 'attempted' });
        onReturnRef.current(p.contactId, touchId);
      }
    });
    return () => sub.remove();
  }, []);

  const open = async (url: string) => {
    try {
      await Linking.openURL(url);
      return true;
    } catch {
      Alert.alert('Could not open', 'This action is not available on this device.');
      return false;
    }
  };

  const call = async (contact: OutreachContact, number?: string) => {
    const phone = number ?? contact.phones[0];
    if (!phone) return;
    pendingCall.current = { contactId: contact.id, leftAt: Date.now() };
    const ok = await open(`tel:${encodeURIComponent(phone)}`);
    if (!ok) pendingCall.current = null;
  };

  /** Open the sms: composer (optionally prefilled) and log a 'sent' touch. */
  const sendText = async (
    contact: OutreachContact,
    opts?: { number?: string; body?: string },
  ) => {
    const phone = opts?.number ?? contact.phones[0];
    if (!phone) return;
    const body = opts?.body?.trim() || undefined;
    const ok = await open(smsUrl(phone, body, Platform.OS === 'android' ? 'android' : 'ios'));
    if (ok) {
      logTouch(contact.id, {
        kind: 'text',
        outcome: 'sent',
        note: body ? touchNoteForBody(body) : undefined,
      });
    }
  };

  const email = (contact: OutreachContact) => {
    const addr = contact.emails[0];
    if (!addr) return;
    void open(`mailto:${encodeURIComponent(addr)}`);
  };

  return { call, sendText, email };
}
