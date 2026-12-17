import * as Notifications from 'expo-notifications';
import { useRouter } from 'expo-router';
import { useEffect } from 'react';

import { pushKindOf } from '@/services/notifications';
import { useConnect } from '@/state/ConnectContext';

/**
 * A tap on a push from the relay: refresh, then show the Connect tab. The
 * push is never trusted for content — it only says "look" — so what the
 * person sees is always what the relay says now. Renders nothing.
 */
export function PushRouter() {
  const router = useRouter();
  const { refresh } = useConnect();
  useEffect(() => {
    const go = (response: Notifications.NotificationResponse | null | undefined) => {
      const push = pushKindOf(response);
      if (!push) return;
      void refresh();
      if (push.kind === 'connect_request' && push.id) router.push({ pathname: '/approve/[id]', params: { id: push.id } });
      else router.push('/(tabs)/connect');
    };
    let alive = true;
    void Notifications.getLastNotificationResponseAsync?.()
      .then((last) => {
        if (alive) go(last);
      })
      .catch(() => undefined);
    const sub = Notifications.addNotificationResponseReceivedListener((response) => go(response));
    return () => {
      alive = false;
      sub.remove();
    };
  }, [router, refresh]);
  return null;
}
