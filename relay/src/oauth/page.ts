/**
 * The sign-in and consent page an assistant sends the person to. Served by
 * the Worker as one self-contained document: Skeypr's look, one sentence
 * saying exactly what the assistant will be able to do, Firebase sign-in with
 * the same providers as the app, and Allow / Don't allow. It never sees a
 * password — Firebase's SDK does — and it hands the Worker only the ID token.
 *
 * The request the client made is echoed back verbatim to /oauth/authorize/
 * complete, where it is validated a second time before a code is issued.
 */

export interface AuthorizePageInput {
  clientName: string;
  /** The validated authorize request, as query parameters. */
  request: Record<string, string>;
  firebaseConfig: Record<string, string>;
  appleEnabled: boolean;
  scopeSentence: string;
  /** One checkbox per scope asked for; the person can uncheck before Allow. */
  scopeLines: { scope: string; text: string; checked: boolean }[];
  /** Where "Don't allow" sends the person (redirect_uri with error=access_denied). */
  denyUrl: string;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const SEP_2028 = new RegExp(String.fromCharCode(0x2028), 'g');
const SEP_2029 = new RegExp(String.fromCharCode(0x2029), 'g');

/**
 * JSON safe to inline in a <script> block: `<` is escaped so a string can
 * never open a tag, and the two Unicode line separators are escaped because
 * they are valid in JSON but end a line in JavaScript. The separators are
 * built with fromCharCode so this source file never contains one itself.
 */
const inlineJson = (v: unknown) =>
  JSON.stringify(v).replace(/</g, '\\u003c').replace(SEP_2028, '\\u2028').replace(SEP_2029, '\\u2029');

export const FIREBASE_JS_VERSION = '12.19.0';

export function renderAuthorizePage(input: AuthorizePageInput): string {
  const name = escapeHtml(input.clientName);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>Connect ${name} to Skeypr</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #000; color: #fff; font: 16px/1.45 Georgia, "Times New Roman", serif; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; }
  main { width: 100%; max-width: 420px; }
  h1 { font-weight: 700; font-size: 26px; margin: 0 0 6px; }
  .brand { font-size: 13px; letter-spacing: .18em; text-transform: uppercase; color: rgba(255,255,255,.62); margin-bottom: 28px; }
  p { color: rgba(255,255,255,.85); margin: 0 0 14px; }
  .card { background: #161616; border-radius: 16px; padding: 16px; margin: 18px 0; }
  .card li { margin: 4px 0 4px 18px; color: rgba(255,255,255,.85); }
  .card ul { padding: 0; margin: 6px 0 0; }
  label { display: block; font-size: 13px; color: rgba(255,255,255,.62); margin: 10px 0 4px; }
  input { width: 100%; background: #1c1c1c; color: #fff; border: 1px solid rgba(255,255,255,.12); border-radius: 12px; padding: 12px 14px; font: inherit; }
  input:focus { outline: 2px solid rgba(255,255,255,.35); }
  button { width: 100%; border: 0; border-radius: 16px; padding: 14px; font: inherit; font-weight: 700; cursor: pointer; margin-top: 12px; }
  .primary { background: #004000; color: #fff; }
  .ghost { background: transparent; color: rgba(255,255,255,.85); border: 1px solid rgba(255,255,255,.35); font-weight: 400; }
  .apple { background: #fff; color: #000; }
  .row { display: flex; gap: 10px; }
  .row button { margin-top: 12px; }
  .error { color: #FF6B6B; min-height: 1.4em; margin-top: 10px; }
  .fine { font-size: 13px; color: rgba(255,255,255,.62); margin-top: 18px; }
  .hidden { display: none; }
  a { color: #fff; }
</style>
</head>
<body>
<main>
  <div class="brand">Skeypr</div>
  <h1>Connect ${name}</h1>
  <p><strong>${name}</strong> ${escapeHtml(input.scopeSentence)}</p>
  <div class="card">
    <strong>What it can do</strong>
    <ul id="scopes" style="list-style:none">
${input.scopeLines
  .map(
    (l) =>
      `      <li style="margin-left:0"><label style="display:flex;gap:10px;align-items:flex-start;color:rgba(255,255,255,.85);font-size:15px;margin:0"><input type="checkbox" name="scope" value="${escapeHtml(l.scope)}" ${l.checked ? 'checked' : ''} style="width:auto;margin-top:4px"> <span>${escapeHtml(l.text)}</span></label></li>`,
  )
  .join('\n')}
    </ul>
    <p style="margin:10px 0 0">It can <strong>never</strong> change anything on its own. Every suggestion shows up in Skeypr for you to confirm, and you can narrow or turn off each of these any time in Skeypr → Connect.</p>
  </div>

  <section id="signin">
    <p>Sign in to the Skeypr account to connect.</p>
    <button id="apple" class="apple ${input.appleEnabled ? '' : 'hidden'}" type="button"> Sign in with Apple</button>
    <form id="email-form" method="post" action="#" onsubmit="return false" autocomplete="on">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="username" required>
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required>
      <button class="primary" type="submit">Sign in and continue</button>
    </form>
    <div id="error" class="error" role="alert"></div>
  </section>

  <section id="consent" class="hidden">
    <p>Signed in as <strong id="who"></strong>.</p>
    <div class="row">
      <button id="deny" class="ghost" type="button">Don't allow</button>
      <button id="allow" class="primary" type="button">Allow</button>
    </div>
    <div id="error2" class="error" role="alert"></div>
  </section>

  <section id="waiting" class="hidden" aria-live="polite">
    <h2 id="wait-title" style="font-size:20px;margin:0 0 6px">Approve in Skeypr on your iPhone</h2>
    <p id="wait-body">Open Skeypr and tap Approve on the Connect tab. This page will continue by itself.</p>
    <a id="open-app" class="hidden" href="#" style="display:block;text-align:center;background:#262626;border-radius:16px;padding:14px;font-weight:700;text-decoration:none;margin-top:12px">Open Skeypr</a>
    <p id="wait-sub" class="fine">Waiting…</p>
    <button id="retry" class="ghost hidden" type="button">Try again</button>
  </section>

  <p class="fine">You can disconnect at any time in Skeypr › Settings › Connected assistants. <a href="https://skeypr.com/privacy">Privacy policy</a></p>
</main>
<script type="application/json" id="req">${inlineJson(input.request)}</script>
<script type="application/json" id="fb">${inlineJson(input.firebaseConfig)}</script>
<script type="module">
  // This block is emitted through a TS template literal: a \' here reaches the browser as a bare quote and kills the whole module (2026-11-04). Avoid apostrophes in strings; test/oauthPage.test.ts parses the output.
  import { initializeApp } from "https://www.gstatic.com/firebasejs/${FIREBASE_JS_VERSION}/firebase-app.js";
  import { getAuth, signInWithEmailAndPassword, signInWithPopup, OAuthProvider } from "https://www.gstatic.com/firebasejs/${FIREBASE_JS_VERSION}/firebase-auth.js";

  const request = JSON.parse(document.getElementById('req').textContent);
  const config = JSON.parse(document.getElementById('fb').textContent);
  const denyUrl = ${inlineJson(input.denyUrl)};
  const auth = getAuth(initializeApp(config));
  const $ = (id) => document.getElementById(id);
  const say = (el, text) => { $(el).textContent = text; };
  const words = (e) => {
    const code = (e && e.code) || '';
    // One message for wrong password AND no such account, on purpose: telling a
    // stranger which emails have Skeypr accounts is an enumeration gift. Someone
    // who has no account is told to make one, without confirming this email lacks one.
    if (code.includes('wrong-password') || code.includes('invalid-credential') || code.includes('user-not-found'))
      return 'That email and password do not match a Skeypr account. If you have not made one, create it in the app first.';
    if (code.includes('too-many-requests')) return 'Too many tries. Wait a minute and try again.';
    if (code.includes('network')) return 'You appear to be offline.';
    if (code.includes('popup-closed')) return 'The sign-in window was closed before it finished.';
    return 'Sign-in did not go through. Try again.';
  };

  let user = null;
  const showConsent = (u) => { user = u; say('who', u.email || 'your Apple ID'); $('signin').classList.add('hidden'); $('consent').classList.remove('hidden'); };

  $('email-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    say('error', '');
    try {
      const cred = await signInWithEmailAndPassword(auth, $('email').value.trim(), $('password').value);
      showConsent(cred.user);
    } catch (e) { say('error', words(e)); }
  });

  $('apple').addEventListener('click', async () => {
    say('error', '');
    try {
      const provider = new OAuthProvider('apple.com');
      provider.addScope('email');
      const cred = await signInWithPopup(auth, provider);
      showConsent(cred.user);
    } catch (e) { say('error', words(e)); }
  });

  $('deny').addEventListener('click', () => { location.assign(denyUrl); });

  $('allow').addEventListener('click', async () => {
    say('error2', '');
    $('allow').disabled = true;
    try {
      const idToken = await user.getIdToken(true);
      // What the person left checked is what the assistant gets.
      const chosen = Array.from(document.querySelectorAll('input[name=scope]:checked')).map((el) => el.value);
      if (chosen.length === 0) throw new Error('allow at least one "See" line, or choose Do not allow');
      const res = await fetch('/oauth/authorize/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idToken, request: { ...request, scope: chosen.join(' ') } }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.pending) return waitForPhone(body.pending, body.expiresAt);
      if (!res.ok || !body.redirect) throw new Error(body.error_description || body.error || 'complete failed');
      location.assign(body.redirect);
    } catch (e) {
      $('allow').disabled = false;
      say('error2', 'Could not finish connecting: ' + (e && e.message ? e.message : 'unknown error') + '. Try Allow again.');
    }
  });

  // The person's phone decides. This page only waits, and leaves through
  // the assistant's redirect whichever way the decision goes.
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  function waitForPhone(id, expiresAt) {
    $('consent').classList.add('hidden');
    $('waiting').classList.remove('hidden');
    if (ios) { const a = $('open-app'); a.href = 'skeyprapp://approve/' + encodeURIComponent(id); a.classList.remove('hidden'); }
    let done = false;
    const tick = () => {
      const left = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
      say('wait-sub', 'Waiting… expires in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'));
    };
    tick();
    const clock = setInterval(tick, 1000);
    const finish = (title, bodyText, redirect) => {
      done = true; clearInterval(clock);
      say('wait-title', title); say('wait-body', bodyText); say('wait-sub', '');
      $('open-app').classList.add('hidden');
      if (redirect) setTimeout(() => location.assign(redirect), 1200);
      else $('retry').classList.remove('hidden');
    };
    const poll = async () => {
      if (done) return;
      try {
        const idToken = await user.getIdToken();
        const res = await fetch('/oauth/authorize/pending', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken, id }) });
        const body = await res.json().catch(() => ({}));
        if (body.status === 'approved') return finish('Approved', 'Returning to ' + ${inlineJson(input.clientName)} + '…', body.redirect);
        if (body.status === 'denied') return finish('Not connected', 'You said no in Skeypr. Nothing was connected.', body.redirect);
        if (body.status === 'expired') return finish('This request expired', 'Start again from your assistant.', body.redirect);
      } catch (e) { /* offline for a moment; keep waiting */ }
      if (!done) setTimeout(poll, document.hidden ? 5000 : 2000);
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !done) void poll(); });
    void poll();
  }
  $('retry').addEventListener('click', () => location.reload());
</script>
</body>
</html>`;
}
