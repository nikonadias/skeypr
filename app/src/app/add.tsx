import { Stack, useRouter } from 'expo-router';
import { StyleSheet } from 'react-native';

import { SheetHeader } from '@/components/ui/SheetHeader';
import { AddView } from '@/screens/AddView';

/**
 * Talk to your Skeypr, as a sheet. There is no Add tab any more: the center
 * of the week wheel opens this (hold it to go straight to the mic), and so do
 * shared text (skeyprapp://add?text=…), the tour and the quick record route.
 * Type or speak anything; the classifier decides where it goes and replies
 * with editable cards to confirm. Assistants' suggestions wait here too.
 */
export default function AddRoute() {
  const router = useRouter();
  return (
    <>
      <Stack.Screen options={{ headerShown: false, presentation: 'modal' }} />
      <AddView header={<SheetHeader title="Skeypr" onClose={() => router.back()} style={styles.header} />} />
    </>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingTop: 12 },
});
