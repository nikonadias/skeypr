/**
 * Pre-written text templates — pure logic (see __tests__/textTemplates.test.ts).
 *
 * Templates are user-authored message bodies with `{name}` / `{fullName}` /
 * `{company}` placeholders, filled in per contact right before the sms:
 * composer opens. Storage lives in TextTemplatesContext; everything here is
 * kept free of React/React-Native imports so it runs under plain jest, same
 * as outreachHelpers.ts.
 */

import type { OutreachContact } from '@/types/outreach';

export interface TextTemplate {
  id: string;
  /** Short label shown in the picker ("Follow up", "Missed you"). */
  name: string;
  /** Message body with optional {name} / {fullName} / {company} placeholders. */
  body: string;
  createdAt: string;
}

/** Contact fields the renderer needs (subset of OutreachContact). */
export type TemplateContact = Pick<OutreachContact, 'name' | 'company'>;

/** First word of the contact's name — "{name}" reads as a first name. */
export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? '';
}

/**
 * Fill a template body for a contact. Unknown placeholders are left verbatim
 * (better a visible `{typo}` in the composer than silently dropped words).
 * A missing company collapses to an empty string.
 */
export function renderTemplate(body: string, contact: TemplateContact): string {
  return body
    .replaceAll('{name}', firstName(contact.name))
    .replaceAll('{fullName}', contact.name.trim())
    .replaceAll('{company}', contact.company?.trim() ?? '');
}

/**
 * `sms:` URL with an optional prefilled body. The body separator is
 * platform-specific: iOS Messages wants `&body=`, Android `?body=`.
 */
export function smsUrl(phone: string, body?: string, platform: 'ios' | 'android' = 'ios'): string {
  const base = `sms:${encodeURIComponent(phone.trim())}`;
  if (!body) return base;
  const sep = platform === 'ios' ? '&' : '?';
  return `${base}${sep}body=${encodeURIComponent(body)}`;
}

/** Timeline-note version of a sent message (kept short so rows stay rows). */
export function touchNoteForBody(body: string, max = 120): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/**
 * Starter templates seeded on first run (only when nothing is stored yet) so
 * the picker demonstrates the placeholder syntax instead of opening empty.
 */
export const SEED_TEMPLATES: { name: string; body: string }[] = [
  {
    name: 'Follow up',
    body: 'Hi {name}, just following up on our last conversation — is now still a good time to chat?',
  },
  {
    name: 'Missed you',
    body: 'Hi {name}, I just tried giving you a call. Let me know when would be a good time to reach you!',
  },
  {
    name: 'Thank you',
    body: 'Hi {name}, great speaking with you today! I’ll send over the details we discussed shortly.',
  },
];
