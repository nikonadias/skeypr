import { useEffect } from 'react';

import { buildNotesShare } from '@/ai/notesShare';
import { useCallNotes } from '@/state/CallNotesContext';
import { useConnect } from '@/state/ConnectContext';
import { useOutreach } from '@/state/OutreachContext';

/**
 * Hands the call notes and the touch log to the connector. Lives inside
 * OutreachProvider and CallNotesProvider so it can read both stores.
 *
 * Nothing is built, let alone sent, unless some assistant may read notes:
 * the connector knows (`notesWanted`), and this bridge does not even
 * serialise the notes otherwise. The connector then sends only on change,
 * debounced, with consent re-checked at the send. Renders nothing.
 */
export function NotesShareBridge() {
  const { notes, ready } = useCallNotes();
  const { contacts, ready: outreachReady } = useOutreach();
  const connect = useConnect();
  const share = connect.shareNotes;
  const wanted = connect.notesWanted;
  useEffect(() => {
    if (!ready || !outreachReady || !wanted) return;
    share(buildNotesShare(notes, contacts));
  }, [ready, outreachReady, wanted, notes, contacts, share]);
  return null;
}
