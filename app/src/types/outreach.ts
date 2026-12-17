/**
 * Lists & Outreach (CRM-lite) — ARCHITECTURE.md §2.1.
 * All data is user-imported (CSV paste/import) or hand-entered; the module never
 * reads the device Contacts API (App Store compliance) and offers no bulk
 * outreach actions — every call/text/email is initiated per contact.
 */

export type TouchKind = 'call' | 'email' | 'text' | 'meet';

/**
 * 'attempted' and 'sent' are the auto-logged outcomes: 'attempted' is stamped
 * the moment a tel: launch actually leaves the app (upgradeable to a real
 * outcome from the return-flow sheet), 'sent' when a prefilled sms: composer
 * is opened. The other five are user-picked in LogTouchSheet.
 */
export type TouchOutcome =
  | 'attempted'
  | 'sent'
  | 'reached'
  | 'voicemail'
  | 'no-answer'
  | 'replied'
  | 'booked';

/** A single logged interaction with a contact. */
export interface OutreachTouch {
  id: string;
  kind: TouchKind;
  outcome: TouchOutcome;
  note?: string;
  /** ISO timestamp of when the touch happened. */
  at: string;
}

export interface OutreachContact {
  id: string;
  /** Owning ContactList id. */
  listId: string;
  name: string;
  phones: string[];
  emails: string[];
  company?: string;
  tags: string[];
  /** Extra CSV columns preserved as-is (header → value). */
  custom: Record<string, string>;
  /** Newest-first log of interactions. */
  touches: OutreachTouch[];
  /** ISO timestamp of the next planned follow-up (mirrors a Reminder). */
  nextFollowUpAt?: string;
  /** Id of the Reminder created for the follow-up, so it can be cleaned up. */
  followUpReminderId?: string;
  createdAt: string;
}

export interface ContactList {
  id: string;
  name: string;
  createdAt: string;
}

/** Derived pipeline status shown as the row chip. */
export type ContactStatus = 'new' | TouchOutcome;

/** Contact fields (pre-id/list assignment) produced by the CSV importer. */
export interface ParsedContact {
  name: string;
  phones: string[];
  emails: string[];
  company?: string;
  tags: string[];
  custom: Record<string, string>;
}
