import { describe, expect, it } from 'vitest';

import { isBlockedRedirect } from '../src/connect/vendors';
import { redirectUriAllowed, validateRegistration } from '../src/oauth/clients';

/** Eli, 2026-11-03: OpenAI services are blocked from Skeypr, every door. */
describe('OpenAI block', () => {
  const blocked = [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chat.openai.com/aip/callback',
    'https://platform.openai.com/cb',
    'https://anything.openai.com/x',
    'https://CHATGPT.com/upper',
  ];
  const allowed = ['https://claude.ai/api/mcp/auth_callback', 'https://www.cursor.com/cb', 'http://localhost:3000/cb', 'https://notopenai.com/cb'];

  it('names the OpenAI domains and their subdomains', () => {
    for (const u of blocked) expect(isBlockedRedirect(u), u).toBe(true);
    for (const u of allowed) expect(isBlockedRedirect(u), u).toBe(false);
  });

  it('refuses them as redirect URIs', () => {
    for (const u of blocked) expect(redirectUriAllowed(u), u).toBe(false);
    for (const u of allowed) expect(redirectUriAllowed(u), u).toBe(true);
  });

  it('refuses registration with the reason said in words', () => {
    const out = validateRegistration({ client_name: 'ChatGPT', redirect_uris: [blocked[0]] }, Date.now());
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toBe('invalid_redirect_uri');
      expect(out.description).toMatch(/OpenAI/);
    }
  });

  it('a mixed list is refused as a whole', () => {
    const out = validateRegistration({ client_name: 'x', redirect_uris: [allowed[0], blocked[1]] }, Date.now());
    expect(out.ok).toBe(false);
  });
});
