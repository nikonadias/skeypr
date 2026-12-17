/**
 * Who is this assistant, really?
 *
 * A dynamically registered client can call itself anything — `client_name`
 * is a string the registrant typed. What it cannot fake is where the
 * authorization code is delivered: the redirect URI. A registrant who claims
 * to be Claude but cannot receive a code at claude.ai never gets a token. So
 * the vendor on a connection's passport is derived from the redirect host
 * the code actually went to, and the self-declared name is kept only as a
 * label.
 *
 * Known hosts get a name and `known: true`. Anything else is shown by its
 * host, honestly, with `known: false` — the person decides whether they
 * trust it. A loopback redirect is an agent on the person's own machine.
 */
export interface Vendor {
  /** The redirect host the authorization code went to. */
  host: string;
  /** What to call it. For an unknown host this is the host itself. */
  name: string;
  /** True when the host is a vendor we can name. */
  known: boolean;
  /** True when the code went to the loopback interface — the person's own computer. */
  local: boolean;
}

/**
 * Exact hosts, never a suffix: a suffix also matches any host where a stranger
 * can publish a page (script.google.com, sites.google.com), and whoever can
 * receive the code there would wear the vendor's name and pass verifiedOnly.
 * A real callback host missing from this list only shows as unverified.
 */
const KNOWN: { hosts: ReadonlySet<string>; name: string }[] = [
  { hosts: new Set(['claude.ai']), name: 'Claude' },
  { hosts: new Set(['cursor.com', 'www.cursor.com', 'cursor.sh', 'www.cursor.sh']), name: 'Grok Bot (Cursor)' },
  { hosts: new Set(['meta.ai', 'www.meta.ai', 'muse.ai', 'www.muse.ai']), name: 'Muse (Meta)' },
  { hosts: new Set(['gemini.google.com']), name: 'Gemini' },
  { hosts: new Set(['grok.com', 'x.ai', 'console.x.ai']), name: 'Grok' },
];

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * OpenAI is not a vendor Skeypr connects to. Eli, 2026-11-03, after App Review
 * rejected 1.2.0 with China mainland selected: "let's just remove ChatGPT from
 * our app and block them so that we are good with China." Exact hosts and
 * every subdomain of the two OpenAI domains: a client that would deliver its
 * authorization code there is refused at registration, at authorize and at
 * the token exchange, so no OpenAI service can ever read a Skeypr account.
 */
const BLOCKED_DOMAINS = ['openai.com', 'chatgpt.com'];

export function isBlockedRedirect(redirectUri: string): boolean {
  let host = '';
  try {
    host = new URL(redirectUri).hostname.toLowerCase();
  } catch {
    return false;
  }
  return BLOCKED_DOMAINS.some((d) => host === d || host.endsWith('.' + d));
}

export function vendorFor(redirectUri: string): Vendor {
  let host = '';
  try {
    host = new URL(redirectUri).hostname.toLowerCase();
  } catch {
    host = '';
  }
  if (!host) return { host: '', name: 'Unknown', known: false, local: false };
  if (LOOPBACK.has(host)) return { host, name: 'An agent on your computer', known: false, local: true };
  const hit = KNOWN.find((k) => k.hosts.has(host));
  return hit ? { host, name: hit.name, known: true, local: false } : { host, name: host, known: false, local: false };
}
