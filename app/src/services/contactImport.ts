import * as Contacts from 'expo-contacts/legacy';

import type { ParsedContact } from '@/types/outreach';

/**
 * Import contacts FROM the iPhone into Lists & Outreach — the inverse of
 * services/contactExport.ts.
 *
 * COMPLIANCE — why this uses the system picker and not `getContactsAsync`:
 * types/outreach.ts states the module never reads the device Contacts API, and
 * that promise is what keeps Skeypr clear of the "harvests your address book"
 * category at review. `presentContactPickerAsync` preserves it: iOS renders its
 * own picker, the user chooses one person, and the app receives ONLY that
 * person. The address book is never enumerated and — on iOS — no contacts
 * permission is requested at all.
 *
 * Bulk import stays where it already is: CSV (services/csvImport.ts).
 */

/** Unique, order-preserving, blank-stripped. */
function tidy(values: (string | undefined | null)[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    const s = (v ?? '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * Map an iOS contact record onto the same ParsedContact shape the CSV importer
 * produces, so both paths converge on OutreachContext.importContacts and get
 * identical dedupe treatment. Pure — unit-tested.
 */
export function deviceContactToParsed(contact: Contacts.Contact): ParsedContact {
  const name =
    (contact.name ?? '').trim() ||
    tidy([contact.firstName, contact.lastName]).join(' ').trim() ||
    'Unnamed contact';

  const custom: Record<string, string> = {};
  if (contact.jobTitle?.trim()) custom['Job title'] = contact.jobTitle.trim();
  if (contact.department?.trim()) custom.Department = contact.department.trim();
  if (contact.note?.trim()) custom.Note = contact.note.trim();

  return {
    name,
    phones: tidy((contact.phoneNumbers ?? []).map((p) => p.number)),
    emails: tidy((contact.emails ?? []).map((e) => e.email)),
    company: contact.company?.trim() || undefined,
    tags: [],
    custom,
  };
}

/**
 * Present the system contact picker once. Resolves to null when the user
 * cancels, or when the picker is unavailable on this platform/build.
 */
export async function pickContactFromDevice(): Promise<ParsedContact | null> {
  try {
    const picked = await Contacts.presentContactPickerAsync();
    if (!picked) return null;
    return deviceContactToParsed(picked);
  } catch (error) {
    console.warn('[contactImport] contact picker failed', error);
    return null;
  }
}

/**
 * Pick repeatedly until the user cancels, so adding several people is one
 * continuous flow rather than one tap per contact. `onPicked` fires after each
 * selection so the caller can show running progress.
 *
 * `limit` is a runaway guard, not a product cap — anyone importing more than
 * this should use CSV.
 */
export async function pickContactsFromDevice(
  onPicked?: (contact: ParsedContact, total: number) => void,
  limit = 50,
): Promise<ParsedContact[]> {
  const picked: ParsedContact[] = [];
  while (picked.length < limit) {
    const next = await pickContactFromDevice();
    if (!next) break;
    picked.push(next);
    onPicked?.(next, picked.length);
  }
  return picked;
}
