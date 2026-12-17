import * as Contacts from 'expo-contacts/legacy';
import { Alert } from 'react-native';

import type { OutreachContact } from '@/types/outreach';

/**
 * Write one Skeypr contact into the iPhone's contact list (one-way export —
 * Skeypr never reads the device contact list; see the compliance note in
 * types/outreach.ts). Meeting context (list tags + company) rides along in
 * the system contact's note-free fields only: name, company, phones, emails.
 */
export async function exportContactToPhone(
  contact: OutreachContact,
  labels: { granted: string; denied: string; done: string; failed: string },
): Promise<boolean> {
  try {
    const { status } = await Contacts.requestPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert(labels.denied);
      return false;
    }
    const [firstName, ...rest] = contact.name.trim().split(/\s+/);
    const phone: Contacts.Contact = {
      contactType: Contacts.ContactTypes.Person,
      name: contact.name.trim(),
      firstName: firstName || contact.name,
      lastName: rest.join(' ') || undefined,
      company: contact.company,
      phoneNumbers: contact.phones.map((number, i) => ({
        number,
        label: i === 0 ? 'mobile' : 'other',
        isPrimary: i === 0,
      })),
      emails: contact.emails.map((email, i) => ({
        email,
        label: 'work',
        isPrimary: i === 0,
      })),
    };
    await Contacts.addContactAsync(phone);
    Alert.alert(labels.done);
    return true;
  } catch {
    Alert.alert(labels.failed);
    return false;
  }
}
