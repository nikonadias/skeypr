import type { CalendarEvent, Element, Habit, Reminder, ReminderCategory, Signal } from '@/lib/types';
import type { CalendarFeed } from '@/services/calendarFeeds';
import type { CallNote } from '@/services/callNotes';
import type { HourNote } from '@/services/hourNotes';
import type { TextTemplate } from '@/services/textTemplates';
import type { Goal, GoalStep, JournalEntry, Ramble, WeeklySummary } from '@/state/RambleContext';
import type { ContactList, OutreachContact } from '@/types/outreach';
import type { Session } from '@/types/sessions';

import type { SyncSpec } from './types';

/**
 * Every store that syncs, and what stays on this device.
 *
 * `version` mirrors the provider's StoreSpec.version — bump both together.
 * `localOnly` fields never leave the phone and are kept from the local copy
 * on an inbound merge: notification ids belong to this device's notification
 * centre; a voice memo's audio and an hour note's attachments are files on
 * this device (a later stage uploads them); a feed's lastSyncedAt is this
 * device's fetch state.
 *
 * Not here on purpose: profile, language, lock, consent, intro flags,
 * haptics, weather, the entitlement cache, and everything in SecureStore
 * (the Vault above all).
 */
const spec = <T extends { id: string }>(s: SyncSpec<T>): SyncSpec<T> => s;

/**
 * externalId prefixes of events mirrored from a calendar this device reads
 * itself (phone, Google, Outlook, Notion, WHOOP). A plain list rather than imports so
 * this file stays free of native modules. Subscribed ICS feeds are not here:
 * the feed list syncs, and their ids are stable across devices.
 */
export const MIRRORED_EVENT_PREFIXES = ['ek:', 'gcal:', 'outlook:', 'notion:', 'whoop:', 'health:'];

/**
 * Health data: on top of never syncing, these never go in the fortnight shared
 * with connected assistants, because that copy is stored on the relay. Skeypr AI
 * reads them only while it is on, like any calendar.
 */
export const HEALTH_EVENT_PREFIXES = ['whoop:', 'health:'];

/**
 * Apple Health. Held in memory for display and never in the event store (see
 * src/services/appleHealth.ts), so it should reach none of the doors that test
 * this prefix. They test it anyway: this is the one kind no AI may ever read.
 */
export const APPLE_HEALTH_PREFIX = 'health:';

export const isAppleHealthEvent = (e: Pick<CalendarEvent, 'externalId'>): boolean => !!e.externalId?.startsWith(APPLE_HEALTH_PREFIX);

export const isHealthEvent = (e: Pick<CalendarEvent, 'externalId'>): boolean =>
  !!e.externalId && HEALTH_EVENT_PREFIXES.some((p) => e.externalId!.startsWith(p));

export const isMirroredEvent = (e: Pick<CalendarEvent, 'externalId'>): boolean =>
  !!e.externalId && MIRRORED_EVENT_PREFIXES.some((p) => e.externalId!.startsWith(p));

export const SYNC = {
  events: spec<CalendarEvent>({ name: 'events', key: 'skeypr_events', version: 1, localOnly: ['notificationId'], deviceOnly: isMirroredEvent }),
  elements: spec<Element>({ name: 'elements', key: 'skeypr_elements', version: 1 }),
  signals: spec<Signal>({ name: 'signals', key: 'skeypr_signals', version: 1 }),
  reminders: spec<Reminder>({ name: 'reminders', key: 'skeypr_reminders', version: 1, localOnly: ['notificationId'] }),
  reminderCategories: spec<ReminderCategory>({ name: 'reminder_categories', key: 'skeypr_reminder_categories', version: 1 }),
  outreachLists: spec<ContactList>({ name: 'outreach_lists', key: 'skeypr_outreach_lists', version: 1 }),
  outreachContacts: spec<OutreachContact>({ name: 'outreach_contacts', key: 'skeypr_outreach_contacts', version: 1 }),
  goals: spec<Goal>({ name: 'goals', key: 'skeypr_goals', version: 1 }),
  goalSteps: spec<GoalStep>({ name: 'goal_steps', key: 'skeypr_goal_steps', version: 1 }),
  journal: spec<JournalEntry>({ name: 'journal', key: 'skeypr_journal', version: 2, localOnly: ['audio'] }),
  rambles: spec<Ramble>({ name: 'rambles', key: 'skeypr_rambles', version: 1 }),
  weeklySummaries: spec<WeeklySummary>({ name: 'weekly_summaries', key: 'skeypr_weekly_summaries', version: 1 }),
  // One document per note, so a note typed on the iPad never fights the phone
  // over a whole contact (see services/callNotes).
  callNotes: spec<CallNote>({ name: 'call_notes', key: 'skeypr_call_notes', version: 1 }),
  hourNotes: spec<HourNote>({ name: 'hour_notes', key: 'skeypr_hour_notes', version: 1, localOnly: ['attachments'] }),
  habits: spec<Habit>({ name: 'habits', key: 'skeypr_habits', version: 1 }),
  sessions: spec<Session>({ name: 'sessions', key: 'skeypr_sessions', version: 1 }),
  textTemplates: spec<TextTemplate>({ name: 'text_templates', key: 'skeypr_text_templates', version: 1 }),
  calendarFeeds: spec<CalendarFeed>({ name: 'calendar_feeds', key: 'skeypr_calendar_feeds', version: 1, localOnly: ['lastSyncedAt'] }),
};

/** Subcollection names, for account deletion. */
export const SYNC_STORE_NAMES: string[] = Object.values(SYNC).map((s) => s.name);
