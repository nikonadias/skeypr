import { Screen } from '@/components/Screen';
import { NotesView } from '@/screens/NotesView';

/**
 * Call notes as a tab. The tab bar shows it only when the window has room for
 * two panes (an iPad); on a phone the route still resolves, but notes are
 * reached from a person's page and from Lists instead.
 */
export default function NotesTab() {
  return (
    <Screen wide>
      <NotesView />
    </Screen>
  );
}
