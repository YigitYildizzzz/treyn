import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * OAuth authorization-code flow with PKCE.
 *
 * Written once and shared, because every provider we connect will need the same four
 * defences and getting any of them wrong is the kind of bug that quietly hands somebody
 * else's mailbox to an attacker:
 *
 *  - **PKCE.** The authorization code is useless without the verifier, so intercepting
 *    the redirect — a malicious app registered on the same custom scheme, a leaked
 *    server log — does not get anyone a token.
 *  - **`state`.** Binds the callback to the browser that started it. Without it, an
 *    attacker can feed a victim a callback URL carrying the attacker's own code and
 *    silently connect the attacker's mailbox to the victim's account.
 *  - **Single use, short lived.** A pending authorization is consumed on first callback
 *    and expires on its own.
 *  - **Exact redirect matching.** Checked here as well as at the provider, because a
 *    prefix match is how open redirects turn into token theft.
 */

export interface PendingAuthorization {
  state: string;
  codeVerifier: string;
  userId: string;
  provider: string;
  redirectUri: string;
  createdAt: Date;
}

export class OAuthRejected extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "OAuthRejected";
    this.code = code;
  }
}

/** A pending authorization is only useful for a few minutes. */
export const AUTHORIZATION_TTL_SECONDS = 600;

export function beginAuthorization(params: {
  userId: string;
  provider: string;
  redirectUri: string;
  now?: Date;
}): PendingAuthorization {
  return {
    // 32 random bytes. `state` is a CSRF token, so it has to be unguessable rather than
    // merely unique — a counter or a timestamp would defeat the point.
    state: randomBytes(32).toString("base64url"),
    codeVerifier: randomBytes(64).toString("base64url"),
    userId: params.userId,
    provider: params.provider,
    redirectUri: params.redirectUri,
    createdAt: params.now ?? new Date(),
  };
}

/** S256 challenge. The plain method exists in the spec and should never be used. */
export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function buildAuthorizationUrl(params: {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
  pending: PendingAuthorization;
  extra?: Record<string, string>;
}): string {
  const url = new URL(params.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", params.scopes.join(" "));
  url.searchParams.set("state", params.pending.state);
  url.searchParams.set("code_challenge", codeChallenge(params.pending.codeVerifier));
  url.searchParams.set("code_challenge_method", "S256");

  for (const [key, value] of Object.entries(params.extra ?? {})) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

/**
 * Check a callback against the authorization that started it.
 *
 * Throws on anything that does not line up. The caller must delete the pending record
 * whether this succeeds or fails — a replayed callback should find nothing waiting.
 */
export function verifyCallback(params: {
  pending: PendingAuthorization | null;
  state: string;
  redirectUri: string;
  now?: Date;
}): void {
  const { pending, state, redirectUri } = params;
  const now = params.now ?? new Date();

  if (!pending) {
    throw new OAuthRejected("unknown_state", "No pending authorization for this state");
  }

  // Constant-time, because a `state` compared with `===` leaks its prefix to anyone
  // willing to measure.
  const a = Buffer.from(pending.state);
  const b = Buffer.from(state);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new OAuthRejected("state_mismatch", "Callback state does not match");
  }

  const ageSeconds = (now.getTime() - pending.createdAt.getTime()) / 1000;
  if (ageSeconds > AUTHORIZATION_TTL_SECONDS) {
    throw new OAuthRejected("expired", "Authorization took too long to complete");
  }
  if (ageSeconds < 0) {
    throw new OAuthRejected("expired", "Authorization is dated in the future");
  }

  // Exact string equality. A prefix or startsWith check is how an open redirect becomes
  // a token leak.
  if (pending.redirectUri !== redirectUri) {
    throw new OAuthRejected("redirect_mismatch", "Redirect URI does not match");
  }
}

// ---------------------------------------------------------------- tokens

export interface TokenResponse {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scopes: string[];
}

export async function exchangeCode(params: {
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    code_verifier: params.codeVerifier,
    redirect_uri: params.redirectUri,
  });

  const response = await (params.fetchImpl ?? fetch)(params.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    // The provider's error body can contain the code we just sent, so it is summarised
    // rather than logged whole.
    throw new OAuthRejected("exchange_failed", `Token exchange returned ${response.status}`);
  }

  return parseTokenResponse(await response.json(), params.now ?? new Date());
}

export function parseTokenResponse(raw: unknown, now: Date): TokenResponse {
  const data = raw as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };

  if (!data.access_token) {
    throw new OAuthRejected("no_access_token", "Token response carried no access token");
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: data.expires_in ? new Date(now.getTime() + data.expires_in * 1000) : null,
    scopes: data.scope ? data.scope.split(" ").filter(Boolean) : [],
  };
}

/**
 * Whether the provider actually granted what we asked for.
 *
 * Google lets a user untick individual scopes on the consent screen, so a successful
 * callback does not mean full access. Checking here turns that into an honest "this
 * connection cannot do what you expected" instead of a feature that silently returns
 * nothing.
 */
export function grantedAll(granted: readonly string[], required: readonly string[]): boolean {
  const set = new Set(granted);
  return required.every((scope) => set.has(scope));
}
