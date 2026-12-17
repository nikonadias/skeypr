import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';

/**
 * Sign in with Google, without the native Google SDK.
 *
 * The iOS OAuth client Firebase made for com.skeypr.app is a public client:
 * the authorization code flow with PKCE needs no secret, and Google's token
 * endpoint hands back an ID token that Firebase accepts through
 * GoogleAuthProvider.credential. The sign-in itself runs in the system's
 * ASWebAuthenticationSession (expo-web-browser), which Google allows; an
 * embedded web view it does not, which is why this is not a WebView.
 *
 * The client id ships in the bundle (it is not a secret; the redirect scheme
 * is what binds it to this app) and comes from EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID.
 * The reversed id has to be registered as a URL scheme in Info.plist for
 * the browser session to hand the code back.
 */

WebBrowser.maybeCompleteAuthSession();

export const GOOGLE_IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '';
export const googleAvailable = GOOGLE_IOS_CLIENT_ID.endsWith('.apps.googleusercontent.com');

/** "612…-abc.apps.googleusercontent.com" becomes "com.googleusercontent.apps.612…-abc". */
export function reversedClientId(clientId: string): string {
  const stem = clientId.replace(/\.apps\.googleusercontent\.com$/, '');
  return `com.googleusercontent.apps.${stem}`;
}

export function googleRedirectUri(clientId = GOOGLE_IOS_CLIENT_ID): string {
  return `${reversedClientId(clientId)}:/oauth2redirect`;
}

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const b64url = (b64: string) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function randomToken(bytes = 48): string {
  return b64url(btoa(String.fromCharCode(...Crypto.getRandomBytes(bytes))));
}

export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(48);
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 });
  return { verifier, challenge: b64url(digest) };
}

export function buildGoogleAuthUrl(opts: { clientId: string; redirectUri: string; challenge: string; state: string; scope?: string; extra?: Record<string, string> }): string {
  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: 'code',
    scope: opts.scope ?? 'openid email profile',
    code_challenge: opts.challenge,
    code_challenge_method: 'S256',
    state: opts.state,
    prompt: 'select_account',
    ...(opts.extra ?? {}),
  });
  return `${AUTH_URL}?${params.toString()}`;
}

/** Pull code and state out of the redirect the browser session came back with. */
export function parseGoogleRedirect(url: string): { code: string | null; state: string | null; error: string | null } {
  const q = url.split('?')[1] ?? '';
  const params = new URLSearchParams(q.split('#')[0]);
  return { code: params.get('code'), state: params.get('state'), error: params.get('error') };
}

export class GoogleSignInError extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message);
  }
}

/**
 * Run the sign-in and return Google's ID token. 'cancelled' is the person
 * closing the sheet, a decision, never an error.
 */
export async function googleIdToken(fetchImpl: typeof fetch = fetch): Promise<{ idToken: string; accessToken: string | null } | 'cancelled'> {
  const body = await googleAuthorize(undefined, undefined, fetchImpl);
  if (body === 'cancelled') return 'cancelled';
  if (!body.id_token) throw new GoogleSignInError('auth/google-no-token');
  return { idToken: body.id_token, accessToken: body.access_token ?? null };
}

/** The consent sheet and the code exchange, for sign-in and for Google Calendar. */
export async function googleAuthorize(
  scope: string | undefined,
  extra: Record<string, string> | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id_token?: string; access_token?: string; refresh_token?: string } | 'cancelled'> {
  if (!googleAvailable) throw new GoogleSignInError('auth/google-not-configured');
  const { verifier, challenge } = await pkce();
  const state = randomToken(16);
  const redirectUri = googleRedirectUri();
  const result = await WebBrowser.openAuthSessionAsync(buildGoogleAuthUrl({ clientId: GOOGLE_IOS_CLIENT_ID, redirectUri, challenge, state, scope, extra }), redirectUri, {
    preferEphemeralSession: false,
  });
  if (result.type !== 'success') return 'cancelled';
  const back = parseGoogleRedirect(result.url);
  if (back.error === 'access_denied') return 'cancelled';
  if (back.error) throw new GoogleSignInError(`auth/google-${back.error}`);
  if (!back.code || back.state !== state) throw new GoogleSignInError('auth/google-bad-redirect');

  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: back.code,
      client_id: GOOGLE_IOS_CLIENT_ID,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }).toString(),
  });
  if (!response.ok) throw new GoogleSignInError('auth/google-token-failed', `Google token endpoint returned ${response.status}`);
  return (await response.json()) as { id_token?: string; access_token?: string; refresh_token?: string };
}
