import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  AUTHORIZATION_TTL_SECONDS,
  beginAuthorization,
  buildAuthorizationUrl,
  codeChallenge,
  grantedAll,
  OAuthRejected,
  parseTokenResponse,
  verifyCallback,
} from "../src/connectors/oauth.ts";

const pending = (over: Partial<ReturnType<typeof beginAuthorization>> = {}) => ({
  ...beginAuthorization({
    userId: "user-1",
    provider: "google",
    redirectUri: "https://api.treyn.app/v1/connect/google/callback",
  }),
  ...over,
});

// ---------------------------------------------------------------- PKCE

test("the challenge is the S256 hash of the verifier, never the verifier itself", () => {
  const p = pending();
  const expected = createHash("sha256").update(p.codeVerifier).digest("base64url");
  assert.equal(codeChallenge(p.codeVerifier), expected);
  assert.notEqual(codeChallenge(p.codeVerifier), p.codeVerifier);
});

test("every authorization gets fresh, unguessable values", () => {
  const states = new Set<string>();
  const verifiers = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const p = pending();
    states.add(p.state);
    verifiers.add(p.codeVerifier);
  }
  assert.equal(states.size, 100);
  assert.equal(verifiers.size, 100);
  // 32 random bytes, base64url — long enough that guessing is not a strategy.
  assert.ok([...states][0]!.length >= 40);
});

test("the authorization URL asks for S256, not plain", () => {
  const p = pending();
  const url = new URL(
    buildAuthorizationUrl({
      authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      clientId: "client-123",
      redirectUri: p.redirectUri,
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      pending: p,
      extra: { access_type: "offline", prompt: "consent" },
    }),
  );

  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), codeChallenge(p.codeVerifier));
  assert.equal(url.searchParams.get("state"), p.state);
  assert.equal(url.searchParams.get("access_type"), "offline");
  // The verifier must never leave the server.
  assert.ok(!url.toString().includes(p.codeVerifier));
});

// ---------------------------------------------------------------- callback checks

test("a valid callback passes", () => {
  const p = pending();
  assert.doesNotThrow(() =>
    verifyCallback({ pending: p, state: p.state, redirectUri: p.redirectUri }),
  );
});

test("a callback with somebody else's state is rejected", () => {
  // The attack this stops: an attacker hands the victim a callback URL carrying the
  // attacker's own authorization code, and the victim's account silently ends up
  // connected to the attacker's mailbox.
  const p = pending();
  assert.throws(
    () => verifyCallback({ pending: p, state: "attacker-supplied-state", redirectUri: p.redirectUri }),
    (e: OAuthRejected) => e.code === "state_mismatch",
  );
});

test("a callback with no pending authorization is rejected", () => {
  assert.throws(
    () => verifyCallback({ pending: null, state: "whatever", redirectUri: "https://x" }),
    (e: OAuthRejected) => e.code === "unknown_state",
  );
});

test("an authorization that sat too long is rejected", () => {
  const p = pending();
  assert.throws(
    () =>
      verifyCallback({
        pending: p,
        state: p.state,
        redirectUri: p.redirectUri,
        now: new Date(p.createdAt.getTime() + (AUTHORIZATION_TTL_SECONDS + 60) * 1000),
      }),
    (e: OAuthRejected) => e.code === "expired",
  );
});

test("a redirect URI that merely starts the same is rejected", () => {
  // startsWith() here is the classic open-redirect-to-token-theft bug.
  const p = pending();
  assert.throws(
    () =>
      verifyCallback({
        pending: p,
        state: p.state,
        redirectUri: `${p.redirectUri}.attacker.example`,
      }),
    (e: OAuthRejected) => e.code === "redirect_mismatch",
  );
});

test("a state of the wrong length does not crash the comparison", () => {
  const p = pending();
  assert.throws(
    () => verifyCallback({ pending: p, state: "x", redirectUri: p.redirectUri }),
    (e: OAuthRejected) => e.code === "state_mismatch",
  );
});

// ---------------------------------------------------------------- token parsing

test("a token response is parsed with its expiry resolved to an instant", () => {
  const now = new Date("2026-09-19T10:00:00Z");
  const token = parseTokenResponse(
    { access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "a b" },
    now,
  );

  assert.equal(token.accessToken, "at");
  assert.equal(token.refreshToken, "rt");
  assert.equal(token.expiresAt?.toISOString(), "2026-09-19T11:00:00.000Z");
  assert.deepEqual(token.scopes, ["a", "b"]);
});

test("a response without an access token is rejected rather than half-stored", () => {
  assert.throws(
    () => parseTokenResponse({ refresh_token: "rt" }, new Date()),
    (e: OAuthRejected) => e.code === "no_access_token",
  );
});

test("a response with no refresh token is handled, not assumed", () => {
  // Google only returns a refresh token on first consent unless prompted, so this is the
  // normal case on a reconnect, not an error.
  const token = parseTokenResponse({ access_token: "at" }, new Date());
  assert.equal(token.refreshToken, null);
  assert.equal(token.expiresAt, null);
});

// ---------------------------------------------------------------- partial consent

test("a user who unticks a scope is detected", () => {
  // Google's consent screen lets people grant some scopes and refuse others. A successful
  // callback is not the same as the access we asked for.
  const required = ["gmail.readonly", "userinfo.email"];
  assert.ok(grantedAll(["gmail.readonly", "userinfo.email"], required));
  assert.ok(!grantedAll(["userinfo.email"], required), "a missing scope must be noticed");
  assert.ok(grantedAll(["gmail.readonly", "userinfo.email", "extra"], required));
});
