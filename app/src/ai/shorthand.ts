/**
 * People type the way they text: "meetign w carlos tmrw at 3", "dentist appt
 * nxt tues". Every cue the parser knows is a whole, correctly spelled word, so
 * one slip used to send the entry down the wrong branch — "tmrw" was not
 * tomorrow, so the meeting landed today.
 *
 * `expandShorthand` rewrites the shorthand and the common slips into the words
 * the parser reads, and touches nothing else. It is PURE and idempotent, keeps
 * line breaks (a list of names depends on them), and is deliberately narrow: a
 * word is only repaired into a scheduling word, never into anything else.
 */

/** Written-out forms of the abbreviations and slips seen in real entries. */
const ABBREVIATIONS: [RegExp, string][] = [
  [/\b(?:tmrw|tmr|tmw|tmro|tomm|tomo|2morrow|2moro|2mrw|tommorow|tomorow|tommorrow|tomorro|tmmrw)\b/gi, 'tomorrow'],
  [/\b(?:tdy|2day)\b/gi, 'today'],
  [/\b(?:tonite|2nite|2night|tnite)\b/gi, 'tonight'],
  [/\bnxt\b/gi, 'next'],
  [/\bwknd\b/gi, 'weekend'],
  [/\bmtg\b/gi, 'meeting'],
  [/\bmins\b/gi, 'minutes'],
  [/\b(?:thurs|thur|thu)\b/gi, 'thursday'],
  [/\b(?:tues|tue)\b/gi, 'tuesday'],
  [/\b(?:weds|wed|wednsday|wensday|wendsday)\b/gi, 'wednesday'],
  [/\bmon\b/gi, 'monday'],
  [/\bfri\b/gi, 'friday'],
  // "w/ sarah" and a lone "w" between two words: "lunch w sarah".
  [/\bw\/\s*/gi, 'with '],
  [/(?<=[a-z]\s)w(?=\s+[a-z])/gi, 'with'],
];

/**
 * "sat" and "sun" are also plain words ("I sat down", "the sun"), so they are
 * read as days only where a day fits: after on/next/this/every, or right
 * before a time.
 */
const SAT_SUN_RES: [RegExp, string][] = [
  [/\b(on|next|this|every|each)\s+sat\b/gi, '$1 saturday'],
  [/\b(on|next|this|every|each)\s+sun\b/gi, '$1 sunday'],
  [/(?<!\b(?:i|we|he|she|they|just|and)\s)\bsat(?=\s+(?:at\b|\d|morning|afternoon|evening|night|noon))/gi, 'saturday'],
  [/(?<!\bthe\s)\bsun(?=\s+(?:at\b|\d|morning|afternoon|evening|night|noon))/gi, 'sunday'],
];

/**
 * The words a slip may be repaired into. Scheduling words only: repairing
 * arbitrary English is a spell-checker's job and would rewrite people's names.
 */
const REPAIR_WORDS = [
  'meeting', 'remind', 'reminder', 'tomorrow', 'tonight', 'today', 'appointment', 'lunch', 'dinner', 'coffee',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'morning', 'afternoon', 'evening', 'every', 'schedule', 'birthday', 'doctor', 'dentist', 'workout',
  'interview', 'cancel', 'reschedule', 'weekend', 'alarm', 'email',
];
const REPAIR_SET = new Set(REPAIR_WORDS);

/** `a` is `b` with exactly one pair of neighbouring letters swapped ("meetign"). */
function isSwap(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (i >= a.length - 1) return false;
  return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}

/** `a` is `b` with exactly one letter missing ("tomorow", "apointment"). */
function isDrop(a: string, b: string): boolean {
  if (a.length !== b.length - 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i) === b.slice(i + 1);
}

function repairWord(word: string): string {
  const w = word.toLowerCase();
  if (w.length < 5 || REPAIR_SET.has(w)) return word;
  for (const target of REPAIR_WORDS) {
    // A dropped letter is only trusted on the longer words: "dinner" is one
    // letter from "diner", and that is a place people eat.
    if (isSwap(w, target) || (target.length >= 7 && isDrop(w, target))) return target;
  }
  return word;
}

/** Shorthand and slips written out. Everything else is returned untouched. */
export function expandShorthand(input: string): string {
  let text = input;
  for (const [re, to] of ABBREVIATIONS) text = text.replace(re, to);
  for (const [re, to] of SAT_SUN_RES) text = text.replace(re, to);
  return text.replace(/[A-Za-z]{5,}/g, repairWord);
}

/**
 * Asking to CHANGE something that already exists — "cancel my 3pm", "move
 * lunch with Sarah to 1", "reschedule the dentist to Friday". The Add tab only
 * creates, so the honest answer is to say so; before this the words became a
 * brand-new event titled "cancel my".
 */
const EDIT_DROP_RE = /^(?:please\s+|can you\s+|pls\s+)?(?:cancel|delete|remove|clear|reschedule|postpone)\b/i;
const EDIT_MOVE_RE = /^(?:please\s+|can you\s+|pls\s+)?(?:move|push(?:\s+back)?|change|shift|bump)\b.+\bto\b/i;
const EXISTING_REF_RE =
  /\b(?:my|the|that|this|today'?s|tomorrow'?s)\b|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b(?:meeting|appointment|appt|lunch|dinner|coffee|call|interview|class|gym|workout|flight|party|session|standup|sync|event|reminder|alarm)\b/i;

/** News that something already booked has changed: "meeting moved to 4", "class got cancelled". */
const CHANGED_RE =
  /\b(?:meeting|appointment|appt|lunch|dinner|coffee|call|interview|class|gym|workout|flight|party|session|standup|sync|event|demo)\b.*\b(?:(?:moved|pushed(?:\s+back)?|rescheduled|postponed|changed)\s+to\b|(?:is|was|got|been)\s+cancell?ed\b)/i;

export function isEditRequest(input: string): boolean {
  const text = expandShorthand(input.trim());
  if (text.includes('\n')) return false;
  if (CHANGED_RE.test(text) && text.split(/\s+/).length <= 10) return true;
  if (EDIT_MOVE_RE.test(text)) return EXISTING_REF_RE.test(text);
  if (!EDIT_DROP_RE.test(text)) return false;
  // "cancel Netflix" is a to-do. "cancel my 3pm" names something on the calendar.
  return /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b(?:meeting|appointment|appt|lunch|dinner|coffee|call|interview|class|gym|workout|flight|party|session|standup|sync|event|reminder|alarm)\b|\b(?:today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(
    text,
  );
}
