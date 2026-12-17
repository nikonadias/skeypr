/**
 * A list of people, with or without an instruction about them.
 *
 *   John Smith
 *   Maria Lopez
 *   David Chen
 *   add these to my contacts
 *
 * Before this module that input had nowhere to go: no line carries a reminder,
 * event or task cue, so the parser filed the whole block as ONE journal note,
 * and the cloud schema could not say "contact" either. The instruction at the
 * end was read as more text, not as what to do with the text above it.
 *
 * PURE, like ./classify: no storage, no network, no native modules, so the
 * audit script can run it under node.
 */

export interface ListedPerson {
  name: string;
  company?: string;
  phone?: string;
  email?: string;
}

export interface NameList {
  people: ListedPerson[];
  /** The line(s) that are not people — what to do with them. Null when it is a bare list. */
  instruction: string | null;
  /** The instruction plainly means "these are contacts". Only then does the parser answer by itself. */
  wantsContacts: boolean;
  /** A list the instruction named ("to my Miami realtors list"). */
  list?: string;
}

const BULLET_RE = /^\s*(?:[-*•·–]|\d{1,2}[.)])\s+/;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/;
const PHONE_RE = /\+?\d[\d\s().-]{5,}\d/;
/** One word of a name: letters, with the punctuation names carry ("O'Neil", "Jean-Luc", "J."). */
const NAME_WORD_RE = /^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.-]*$/;
const CAPITAL_RE = /^[A-ZÀ-Þ]/;
/** Lower-case words that sit inside a name without being a new clause. */
const PARTICLES = new Set(['de', 'del', 'la', 'las', 'los', 'van', 'von', 'der', 'den', 'da', 'di', 'do', 'dos', 'bin', 'ibn', 'al', 'el', 'y', 'le', 'du', 'st', 'st.']);
/** A line that opens with one of these is an instruction, never a person. */
const VERB_FIRST_RE =
  /^(?:please\s+)?(?:add|save|put|file|store|import|create|make|remind|call|text|email|message|invite|schedule|follow|send|set|note|log|agrega|añade|anade|guarda|pon|recu[eé]rdame|llama|manda|env[ií]a)\b/i;
const CONTACTS_INTENT_RE =
  /\b(?:contacts?|people|leads?|prospects?|clients?|customers?|crm|network(?:ing)?|outreach|contactos?|clientes?|prospectos?|personas)\b/i;
/** Everything a single-line list may be cut on. */
const INLINE_SPLIT_RE = /\s*[,;]\s*(?:and\s+|y\s+)?|\s+(?:and|y)\s+/;

const MAX_PEOPLE = 60;
const MAX_NAME_WORDS = 4;

function normalizePhone(raw: string): string | undefined {
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15) return undefined;
  return (raw.trim().startsWith('+') ? '+' : '') + digits;
}

/** The words of a name, or null when `text` is not one. `strict` wants every word capitalised. */
function asName(text: string, strict: boolean): string | null {
  const words = text.trim().replace(/[.,;:]+$/, '').split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > MAX_NAME_WORDS) return null;
  if (!words.every((w) => NAME_WORD_RE.test(w))) return null;
  if (VERB_FIRST_RE.test(words.join(' '))) return null;
  if (words.every((w) => PARTICLES.has(w.toLowerCase()))) return null;
  if (strict) {
    if (!CAPITAL_RE.test(words[0]!)) return null;
    if (!words.every((w) => CAPITAL_RE.test(w) || PARTICLES.has(w.toLowerCase()))) return null;
  }
  return words.join(' ');
}

/** One line as a person: a name, then optionally a company, a phone, an email. */
function personFromLine(line: string, strict: boolean): ListedPerson | null {
  let rest = line.replace(BULLET_RE, '').trim();
  if (!rest || rest.length > 120) return null;

  const email = rest.match(EMAIL_RE)?.[0];
  if (email) rest = rest.replace(email, ' ');
  const phoneRaw = rest.match(PHONE_RE)?.[0];
  const phone = phoneRaw ? normalizePhone(phoneRaw) : undefined;
  if (phoneRaw && phone) rest = rest.replace(phoneRaw, ' ');
  rest = rest.replace(/\s+/g, ' ').replace(/[\s,;:|–—-]+$/, '').trim();

  // "Maria Lopez - Stripe", "Maria Lopez (Stripe)", "Maria Lopez, Stripe", "Maria Lopez at Stripe"
  let namePart = rest;
  let company: string | undefined;
  const cut = rest.match(/\s+[-–—|]\s+|\s*\(|,\s*|\s+(?:at|from|@)\s+(?=[A-ZÀ-Þ0-9])/);
  if (cut && cut.index !== undefined && cut.index > 0) {
    namePart = rest.slice(0, cut.index);
    company = rest.slice(cut.index + cut[0].length).replace(/\)\s*$/, '').trim() || undefined;
  }

  const name = asName(namePart, strict);
  if (!name) return null;
  return {
    name,
    ...(company ? { company } : {}),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
  };
}

/** A list the instruction named, when it named one that is not just "my contacts". */
function listNameIn(instruction: string): string | undefined {
  const called = instruction.match(/\b(?:list|lista)\s+(?:called|named|llamada)\s+["“'‘]?([^"”'’\n.]{2,40})/i);
  const into = instruction.match(
    /\b(?:to|in|into|under|on|a|en)\s+(?:my\s+|the\s+|a\s+|mi\s+|la\s+)?["“'‘]?([^"”'’\n.,]{2,40}?)["”'’]?\s+(?:contacts?\s+)?list\b/i,
  );
  const raw = (called?.[1] ?? into?.[1] ?? '').trim();
  if (!raw) return undefined;
  if (/^(?:my|the|a|new|contacts?|contact|people|networking)$/i.test(raw)) return undefined;
  return raw;
}

function build(people: ListedPerson[], instructions: string[]): NameList | null {
  if (people.length < 2 || people.length > MAX_PEOPLE) return null;
  const instruction = instructions.map((s) => s.trim()).filter(Boolean).join(' ') || null;
  const list = instruction ? listNameIn(instruction) : undefined;
  return {
    people,
    instruction,
    wantsContacts: !!instruction && (CONTACTS_INTENT_RE.test(instruction) || list !== undefined),
    ...(list ? { list } : {}),
  };
}

/** Several lines: people, with at most one instruction line before and one after. */
function fromLines(lines: string[]): NameList | null {
  const intent = lines.some((l) => CONTACTS_INTENT_RE.test(l) && VERB_FIRST_RE.test(l.replace(BULLET_RE, '')));
  const parsed = lines.map((l) => personFromLine(l, !intent));
  const instructions: string[] = [];
  const people: ListedPerson[] = [];
  for (let i = 0; i < lines.length; i++) {
    const person = parsed[i];
    if (person) {
      people.push(person);
      continue;
    }
    // Prose in the middle of the block means this is not a list at all.
    if (i !== 0 && i !== lines.length - 1) return null;
    instructions.push(lines[i]!);
  }
  return build(people, instructions);
}

/** One line: "add these to my contacts: A, B and C" or "A, B, C add these to my contacts". */
function fromOneLine(text: string): NameList | null {
  // Instruction first, then a colon.
  const colon = text.indexOf(':');
  if (colon > 0 && VERB_FIRST_RE.test(text.slice(0, colon))) {
    const head = text.slice(0, colon);
    const pieces = text.slice(colon + 1).split(INLINE_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
    const people = pieces.map((p) => personFromLine(p, true));
    if (people.some((p) => p === null)) return null;
    return build(people as ListedPerson[], [head]);
  }

  // The instruction wrapped around the names: "add A, B and C to my contacts".
  const wrapped = text.match(
    /^((?:please\s+)?(?:add|save|put|import|file|agrega|añade|anade|guarda))\s+(.+?)\s+((?:to|in|into|as|under|a|en)\s+.+)$/i,
  );
  if (wrapped) {
    const pieces = wrapped[2]!.split(INLINE_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
    const people = pieces.map((p) => personFromLine(p, true));
    if (people.length >= 2 && people.every((p) => p !== null)) {
      return build(people as ListedPerson[], [`${wrapped[1]} these ${wrapped[3]}`]);
    }
  }

  // People first. The last piece may run straight into the instruction, with
  // or without a full stop: peel capitalised words off its front as the name.
  const pieces = text.split(INLINE_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
  if (pieces.length < 2) return null;
  const last = pieces[pieces.length - 1]!;
  const lead = pieces.slice(0, -1).map((p) => personFromLine(p, true));
  if (lead.some((p) => p === null)) return null;

  const sentence = last.match(/^(.*?)[.!?]\s+(.+)$/);
  let tailName = sentence ? sentence[1]! : last;
  let instruction = sentence ? sentence[2]! : '';
  if (!sentence) {
    const words = last.split(/\s+/);
    let n = 0;
    while (
      n < words.length &&
      n < MAX_NAME_WORDS &&
      NAME_WORD_RE.test(words[n]!) &&
      CAPITAL_RE.test(words[n]!) &&
      !VERB_FIRST_RE.test(words.slice(n).join(' '))
    ) {
      n++;
    }
    tailName = words.slice(0, n).join(' ');
    instruction = words.slice(n).join(' ');
  }
  const tail = tailName ? personFromLine(tailName, true) : null;
  if (!tail) return null;
  const people = [...(lead as ListedPerson[]), tail];
  // On one line, bare capitalised words are too easy to mistake for a list
  // ("Lunch, Dinner and Coffee"). Ask for an instruction, or for full names.
  if (!instruction && !people.every((p) => p.name.includes(' '))) return null;
  return build(people, instruction ? [instruction] : []);
}

/**
 * The people in a list-shaped entry, or null when the entry is not one.
 *
 * Deliberately generous about what a "name" is: a false positive only costs a
 * cloud call (the parser answers by itself only when the instruction says
 * these are contacts), while a miss is the bug this module exists to fix.
 */
export function detectNameList(input: string): NameList | null {
  const text = input.trim();
  if (!text || text.length > 6000) return null;
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2) {
    const viaLines = fromLines(lines);
    if (viaLines) return viaLines;
    // "Add these to my contacts:" on one line, the names comma-separated on the next.
    if (lines.length === 2) return fromOneLine(`${lines[0]!.replace(/:\s*$/, '')}: ${lines[1]}`) ?? fromOneLine(lines.join(' '));
    return null;
  }
  return fromOneLine(text);
}

/**
 * Inputs the small capture model is not the right tool for: a list of people,
 * several lines, or a long paragraph. Those go to the reasoning model.
 */
export function isHardCapture(input: string): boolean {
  const text = input.trim();
  if (text.length > 280) return true;
  if (text.split(/\n+/).filter((l) => l.trim()).length >= 3) return true;
  return detectNameList(text) !== null;
}

/**
 * One person named outright with an instruction to keep them: "add John Smith
 * 305 555 0101 john@acme.com to my contacts", "save Maria Lopez as a lead".
 * A phone number or an email makes it certain; without either, the words
 * between the verb and the destination have to look like a name.
 */
const SINGLE_RE =
  /^(?:please\s+)?(?:add|save|put|agrega|añade|anade|guarda)\s+(.+?)\s+(?:to|in|into|as|under|a|en)\s+(?:(?:my|a|an|the|mis|mi)\s+)?(?:new\s+)?(contacts?|contactos?|leads?|prospects?|clients?|clientes?|network|(.+?)\s+list)\s*$/i;
const SINGLE_STOP_RE = /^(?:the|a|an|this|that|these|those|them|it|my|all|everyone|everybody|some|new|task|note|reminder|event|file|number|info)$/i;
const SINGLE_EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/;
const SINGLE_PHONE_RE = /\+?\d[\d\s().-]{5,}\d/;

export function detectSingleContact(input: string): (ListedPerson & { list?: string }) | null {
  const text = input.trim();
  if (!text || text.includes('\n') || text.length > 200) return null;
  const m = text.match(SINGLE_RE);
  if (!m) return null;
  let who = m[1]!;
  const email = who.match(SINGLE_EMAIL_RE)?.[0];
  if (email) who = who.replace(email, ' ');
  const phoneRaw = who.match(SINGLE_PHONE_RE)?.[0];
  if (phoneRaw) who = who.replace(phoneRaw, ' ');
  const digits = phoneRaw?.replace(/[^\d]/g, '') ?? '';
  const phone = digits.length >= 7 && digits.length <= 15 ? (phoneRaw!.trim().startsWith('+') ? '+' : '') + digits : undefined;
  // "maria lopez from stripe": where they work rides along.
  const from = who.match(/^(.+?)\s+(?:from|at|de)\s+(\S+(?:\s+\S+)?)\s*$/i);
  const company = from ? from[2]!.trim() : undefined;
  if (from) who = from[1]!;
  const words = who.replace(/[,;:()]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > MAX_NAME_WORDS) return null;
  if (!words.every((w) => NAME_WORD_RE.test(w))) return null;
  if (words.some((w) => SINGLE_STOP_RE.test(w))) return null;
  // With no number or address to anchor it, insist on a first and last name,
  // and on capitals unless the destination is plainly people: "add milk to my
  // list" must stay a to-do.
  const peopleDest = !m[3];
  if (!email && !phone && (words.length < 2 || !(peopleDest || words.every((w) => CAPITAL_RE.test(w))))) return null;
  const cap = (w: string) => (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w);
  const name = words.map(cap).join(' ');
  const list = m[3]?.trim();
  return {
    name,
    ...(company ? { company: company.split(/\s+/).map(cap).join(' ') } : {}),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    ...(list ? { list } : {}),
  };
}
