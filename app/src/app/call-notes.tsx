import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { NotesView } from '@/screens/NotesView';
import { Palette } from '@/theme/skeypr';

/**
 * Call notes as a modal — route `skeyprapp://call-notes`.
 *
 *   /call-notes                 the list
 *   /call-notes?note=<id>       straight into one note
 *   /call-notes?contact=<id>    a new note, already filed under that person
 *   /call-notes?new=1           a new blank note
 *
 * This is how a phone reaches notes (from a person's page, or from Lists).
 * On an iPad the same screen is also a tab; see (tabs)/notes.
 */
export default function CallNotesRoute() {
  const params = useLocalSearchParams<{ note?: string; contact?: string; new?: string }>();
  const one = (v: string | string[] | undefined) => (typeof v === 'string' && v ? v : undefined);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: Palette.bg }} edges={['top']}>
      <NotesView
        noteId={one(params.note)}
        newFor={one(params.contact)}
        startNew={one(params.new) === '1'}
        onClose={() => router.back()}
      />
    </SafeAreaView>
  );
}
