import type { useRouter } from 'expo-router';

type Router = ReturnType<typeof useRouter>;

/**
 * Leave the current screen. A pushed screen or sheet pops; a tab reached by
 * the bar (Settings from the gear, Connect from a card) has no history, so it
 * goes home to the calendar instead of doing nothing.
 */
export function goBack(router: Router): void {
  if (router.canGoBack()) router.back();
  else router.navigate('/calendar');
}
