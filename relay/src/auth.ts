/**
 * Who is calling: a Firebase ID token, verified against Google's published
 * keys. The app signs in with Firebase Auth (Sign in with Apple or email) and
 * sends the ID token as a Bearer; the Worker never sees a password and never
 * mints an identity of its own. The `sub` claim is the account id, which is
 * the metering subject and the billing subject.
 *
 * Verification is the standard one for `securetoken.google.com` tokens:
 * RS256, issuer `https://securetoken.google.com/<project>`, audience
 * `<project>`, unexpired. jose fetches and caches the JWKS.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface FirebaseIdentity {
  uid: string;
  email?: string;
  /** e.g. "apple.com", "password". */
  provider?: string;
  /** When the person last actually signed in (ms). A refreshed token keeps the original. */
  authTime?: number;
}

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let remoteJwks: JWTVerifyGetKey | null = null;
let testJwks: JWTVerifyGetKey | null = null;

/** Test seam: verify against a local key set instead of Google's. */
export function __setJwksForTests(getKey: JWTVerifyGetKey | null): void {
  testJwks = getKey;
}

function keySet(): JWTVerifyGetKey {
  if (testJwks) return testJwks;
  if (!remoteJwks) {
    remoteJwks = createRemoteJWKSet(new URL(JWKS_URL), { cacheMaxAge: 6 * 60 * 60 * 1000 });
  }
  return remoteJwks;
}

/**
 * Null for anything that is not a valid, unexpired token for this project.
 * Never throws: a malformed token is an unauthenticated caller, not an error.
 */
export async function verifyFirebaseIdToken(
  token: string | null,
  projectId: string | undefined,
  nowMs: number,
): Promise<FirebaseIdentity | null> {
  if (!token || !projectId) return null;
  try {
    const { payload } = await jwtVerify(token, keySet(), {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      algorithms: ['RS256'],
      currentDate: new Date(nowMs),
    });
    const uid = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    // Firebase uids are 28 chars; anything wildly longer is not one of ours
    // and must not become a Durable Object name.
    if (!uid || uid.length > 128 || !/^[A-Za-z0-9_-]+$/.test(uid)) return null;
    const firebase = payload.firebase as { sign_in_provider?: unknown } | undefined;
    return {
      uid,
      ...(typeof payload.email === 'string' ? { email: payload.email } : {}),
      ...(typeof firebase?.sign_in_provider === 'string' ? { provider: firebase.sign_in_provider } : {}),
      ...(typeof payload.auth_time === 'number' ? { authTime: payload.auth_time * 1000 } : {}),
    };
  } catch {
    return null;
  }
}
