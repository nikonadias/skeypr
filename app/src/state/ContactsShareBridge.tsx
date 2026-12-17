import { useEffect } from 'react';

import { buildContactsShare } from '@/ai/contactsShare';
import { useConnect } from '@/state/ConnectContext';
import { useOutreach } from '@/state/OutreachContext';

/**
 * Hands the people to the connector. Lives inside OutreachProvider (which
 * sits below ConnectProvider in the tree) so it can read the store; the
 * connector decides whether anything is actually sent — only while an
 * assistant may see contacts, only on change, consent re-checked at the
 * send. Renders nothing.
 */
export function ContactsShareBridge() {
  const { contacts, lists, ready } = useOutreach();
  const connect = useConnect();
  const share = connect.shareContacts;
  useEffect(() => {
    if (!ready) return;
    share(buildContactsShare(contacts, lists));
  }, [ready, contacts, lists, share]);
  return null;
}
