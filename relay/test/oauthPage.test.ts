import { describe, expect, it } from 'vitest';
import { authorizePage } from '../src/oauth/authorize';

// 2026-11-04: the consent page shipped for days with a syntax error in its module
// script (a \' inside the TS template literal came out as a bare apostrophe), so
// no handler attached and Safari submitted the sign in form as a GET with the
// email and password in the URL. The page is one string, so the only check that
// catches that is to parse what the browser would get.
function rendered(): string {
  return authorizePage(
    {
      ok: true,
      request: { clientId: 'c', redirectUri: 'https://x.example/cb', challenge: 'a'.repeat(43), scope: ['calendar:read', 'calendar:propose'], state: 's' },
      client: { client_id: 'c', client_name: 'Test Assistant', redirect_uris: ['https://x.example/cb'], created_at: 0 },
    } as never,
    { firebaseConfig: { apiKey: 'k', authDomain: 'a', projectId: 'p' }, appleEnabled: true },
  );
}

describe('authorize page', () => {
  it('ships a module script that parses', () => {
    const html = rendered();
    const m = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    expect(m, 'module script present').toBeTruthy();
    // import declarations are module only; strip them and parse the rest as a function body.
    const body = (m?.[1] ?? "").replace(/^\s*import [^\n]*\n/gm, '');
    expect(() => new Function(body)).not.toThrow();
  });

  it('never lets the sign in form fall back to a GET with the password in the URL', () => {
    const html = rendered();
    expect(html).toMatch(/<form id="email-form"[^>]*method="post"/);
    expect(html).toMatch(/<form id="email-form"[^>]*onsubmit="return false"/);
  });
});
