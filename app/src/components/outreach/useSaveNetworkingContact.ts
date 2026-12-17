import { dayKey } from '@/lib/calendarUtils';
import { translate, type Language } from '@/lib/translations';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useOutreach } from '@/state/OutreachContext';
import type { OutreachContact } from '@/types/outreach';

/**
 * Networking capture: people tagged from the Add flow ("met Sarah Chen at the
 * mixer") land in a contact list, created on first use. The capture note is
 * logged as a 'meet' touch, and a "Met {name}" block is dropped on the calendar
 * at the capture time — so the week becomes a map of who you met.
 *
 * The target list was a hard-coded "Networking" until 2026-09-12, which made
 * "add Dana to my investors list" unexpressible: every captured person went to
 * the same pile. `list` now names it, and falls back to Networking so existing
 * callers are unchanged.
 *
 * `followUpDate` schedules a real follow-up (a Reminder with an alarm) through
 * the same store action the contact screen uses. "Met Dana, follow up Tuesday"
 * is one sentence and it should not take two trips through the app.
 */
export const NETWORKING_LIST_NAME = 'Networking';

/** Chip color shared with the Add tab's Contact preview card. */
export const CONTACT_COLOR = '#FFB86B';

function metTitle(lang: Language, name: string): string {
  return translate(lang, 'contacts.metEvent').replace('{name}', name);
}

export function useSaveNetworkingContact() {
  const { lists, addList, addContact, logTouch, setFollowUp } = useOutreach();
  const { addEvent } = useCalendar();
  const { lang } = useLanguage();

  return (c: {
    name: string;
    company?: string;
    phone?: string;
    email?: string;
    note?: string;
    /** Contact list to file them under. Created if it does not exist. */
    list?: string;
    /** YYYY-MM-DD. Schedules a follow-up reminder alongside the contact. */
    followUpDate?: string;
  }): OutreachContact => {
    const wanted = c.list?.trim() || NETWORKING_LIST_NAME;
    const list =
      lists.find((l) => l.name.trim().toLowerCase() === wanted.toLowerCase()) ?? addList(wanted);
    const contact = addContact(list.id, {
      name: c.name.trim(),
      phones: c.phone?.trim() ? [c.phone.trim()] : [],
      emails: c.email?.trim() ? [c.email.trim()] : [],
      company: c.company?.trim() || undefined,
      tags: ['networking'],
      custom: {},
    });
    logTouch(contact.id, { kind: 'meet', outcome: 'reached', note: c.note?.trim() || undefined });

    // A follow-up date turns into a real Reminder with an alarm, through the
    // same action the contact screen uses. Parsed as LOCAL noon, not UTC
    // midnight — `new Date('2026-09-15')` is UTC and lands on the 14th in Miami.
    if (c.followUpDate) {
      const [y, m, d] = c.followUpDate.split('-').map(Number);
      if (y && m && d) setFollowUp(contact.id, new Date(y, m - 1, d, 12, 0, 0));
    }

    // Pin the meeting on the calendar at the capture moment. v1 no longer tags
    // it with a place — saved places went with the location tracking.
    const now = new Date();
    void (async () => {
      addEvent({
        title: metTitle(lang, contact.name),
        description: c.note?.trim() || undefined,
        date: dayKey(now),
        startTime: now.getHours() + Math.floor(now.getMinutes() / 30) * 0.5,
        duration: 0.5,
        color: CONTACT_COLOR,
        source: 'ai',
      });
    })();

    return contact;
  };
}
