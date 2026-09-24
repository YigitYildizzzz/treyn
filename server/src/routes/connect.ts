import { Hono } from "hono";
import { emit, query, queryOne, transaction } from "../db.ts";
import { currentUser, requireAuth } from "../auth.ts";
import {
  beginAuthorization,
  buildAuthorizationUrl,
  exchangeCode,
  grantedAll,
  OAuthRejected,
  verifyCallback,
  type PendingAuthorization,
} from "../connectors/oauth.ts";
import {
  GMAIL_SCOPES,
  GOOGLE_AUTH_ENDPOINT,
  GOOGLE_TOKEN_ENDPOINT,
  revokeToken,
} from "../connectors/gmail.ts";
import { decryptSecret, encryptionAvailable, encryptSecret } from "../lib/secrets.ts";

/**
 * Connecting a provider account.
 *
 * The flow is deliberately boring: start, consent at the provider, come back, exchange.
 * What is not boring is what it refuses to do — see `verifyCallback` in
 * `connectors/oauth.ts` for the four checks that stand between this and somebody else's
 * mailbox ending up attached to the wrong account.
 */

export const connect = new Hono();

function googleConfig() {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID ?? "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    redirectUri:
      process.env.GOOGLE_REDIRECT_URI ?? "http://localhost:4000/v1/connect/google/callback",
  };
}

// ---------------------------------------------------------------- status

connect.get("/", requireAuth, async (c) => {
  const user = currentUser(c);

  const rows = await query<{
    provider: string;
    state: string;
    account_label: string | null;
    granted_scopes: string[];
    connected_at: Date | null;
    last_synced_at: Date | null;
    last_error: string | null;
  }>(
    `SELECT provider, state, account_label, granted_scopes, connected_at, last_synced_at, last_error
       FROM source_connections
      WHERE user_id = $1 AND revoked_at IS NULL`,
    [user.id],
  );

  const connected = new Map(rows.map((r) => [r.provider, r]));
  const google = googleConfig();

  // Every provider reports its real state. A provider listed as connectable when there is
  // no working integration behind it is the fastest way to lose the trust this product
  // is built on.
  return c.json({
    providers: [
      {
        id: "google",
        name: "Gmail",
        state: connected.get("google")?.state ?? (google.clientId ? "available" : "unavailable"),
        detail: connected.get("google")
          ? {
              account: connected.get("google")!.account_label,
              connectedAt: connected.get("google")!.connected_at,
              lastSyncedAt: connected.get("google")!.last_synced_at,
              scopes: connected.get("google")!.granted_scopes,
              lastError: connected.get("google")!.last_error,
            }
          : null,
        // Said plainly because the permission model genuinely works this way, and a user
        // who discovers it later is right to feel misled.
        notice:
          "Gmail grants read access to your whole mailbox. We search only for travel " +
          "confirmations, but that search narrows what we look at, not what Google grants.",
      },
      {
        id: "booking",
        name: "Booking.com",
        state: "awaiting_partner_access",
        detail: null,
        notice: "No authorised way to read a traveller's own booking history exists yet.",
      },
      {
        id: "tripcom",
        name: "Trip.com",
        state: "awaiting_partner_access",
        detail: null,
        notice: "No authorised way to read a traveller's own booking history exists yet.",
      },
    ],
  });
});

// ---------------------------------------------------------------- start

connect.post("/google/start", requireAuth, async (c) => {
  const user = currentUser(c);
  const google = googleConfig();

  if (!google.clientId || !google.clientSecret) {
    return c.json({ error: "not_configured", detail: "GOOGLE_CLIENT_ID is not set" }, 503);
  }
  if (!encryptionAvailable()) {
    // Refusing rather than storing a mailbox grant in plaintext.
    return c.json({ error: "not_configured", detail: "TOKEN_ENCRYPTION_KEYS is not set" }, 503);
  }

  const pending = beginAuthorization({
    userId: user.id,
    provider: "google",
    redirectUri: google.redirectUri,
  });

  await query(
    `INSERT INTO pending_authorizations (state, user_id, provider, code_verifier, redirect_uri)
     VALUES ($1, $2, $3, $4, $5)`,
    [pending.state, user.id, "google", pending.codeVerifier, pending.redirectUri],
  );

  const url = buildAuthorizationUrl({
    authorizationEndpoint: GOOGLE_AUTH_ENDPOINT,
    clientId: google.clientId,
    redirectUri: google.redirectUri,
    scopes: GMAIL_SCOPES,
    pending,
    extra: {
      // `offline` is what yields a refresh token; `consent` forces the screen even on a
      // reconnect, which is the only way to get a new refresh token after the first grant.
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "false",
    },
  });

  return c.json({ authorizationUrl: url });
});

// ---------------------------------------------------------------- callback

connect.get("/google/callback", async (c) => {
  const state = c.req.query("state") ?? "";
  const code = c.req.query("code");
  const error = c.req.query("error");

  // The pending row is consumed whatever happens, so a replayed callback finds nothing.
  const pending = await takePending(state);

  if (error) {
    // The user pressed cancel. Not an error worth a stack trace.
    return c.redirect(`${appReturnUrl()}?connect=cancelled`);
  }
  if (!code) {
    return c.redirect(`${appReturnUrl()}?connect=failed&reason=no_code`);
  }

  const google = googleConfig();

  try {
    verifyCallback({ pending, state, redirectUri: google.redirectUri });
  } catch (e) {
    const reason = e instanceof OAuthRejected ? e.code : "invalid_callback";
    console.warn(`[connect] callback rejected: ${reason}`);
    return c.redirect(`${appReturnUrl()}?connect=failed&reason=${reason}`);
  }

  try {
    const token = await exchangeCode({
      tokenEndpoint: GOOGLE_TOKEN_ENDPOINT,
      clientId: google.clientId,
      clientSecret: google.clientSecret,
      code,
      codeVerifier: pending!.codeVerifier,
      redirectUri: google.redirectUri,
    });

    // A successful callback does not mean we got what we asked for: Google's consent
    // screen lets a user untick individual scopes.
    if (!grantedAll(token.scopes, GMAIL_SCOPES)) {
      console.warn(`[connect] partial consent: granted ${token.scopes.join(", ")}`);
      return c.redirect(`${appReturnUrl()}?connect=failed&reason=partial_consent`);
    }

    await storeConnection(pending!, token);
    return c.redirect(`${appReturnUrl()}?connect=ok`);
  } catch (e) {
    const reason = e instanceof OAuthRejected ? e.code : "exchange_failed";
    console.error(`[connect] token exchange failed: ${reason}`);
    return c.redirect(`${appReturnUrl()}?connect=failed&reason=${reason}`);
  }
});

function appReturnUrl(): string {
  return process.env.APP_RETURN_URL ?? "treyn://connect";
}

async function takePending(state: string): Promise<PendingAuthorization | null> {
  if (!state) return null;

  const row = await queryOne<{
    state: string;
    user_id: string;
    provider: string;
    code_verifier: string;
    redirect_uri: string;
    created_at: Date;
  }>(`DELETE FROM pending_authorizations WHERE state = $1 RETURNING *`, [state]);

  if (!row) return null;
  return {
    state: row.state,
    userId: row.user_id,
    provider: row.provider,
    codeVerifier: row.code_verifier,
    redirectUri: row.redirect_uri,
    createdAt: new Date(row.created_at),
  };
}

async function storeConnection(
  pending: PendingAuthorization,
  token: { accessToken: string; refreshToken: string | null; expiresAt: Date | null; scopes: string[] },
): Promise<void> {
  await transaction(async (tx) => {
    await tx.query(
      `INSERT INTO source_connections
         (user_id, provider, state, scopes, granted_scopes,
          access_token_encrypted, refresh_token_encrypted, access_token_expires_at,
          connected_at, revoked_at, last_error)
       VALUES ($1, $2, 'connected', $3, $3, $4, $5, $6, now(), NULL, NULL)
       ON CONFLICT (user_id, provider) DO UPDATE
          SET state = 'connected',
              scopes = EXCLUDED.scopes,
              granted_scopes = EXCLUDED.granted_scopes,
              access_token_encrypted = EXCLUDED.access_token_encrypted,
              -- Google only returns a refresh token on first consent. Keep the one we
              -- have when a reconnect does not supply a new one.
              refresh_token_encrypted = COALESCE(
                EXCLUDED.refresh_token_encrypted, source_connections.refresh_token_encrypted),
              access_token_expires_at = EXCLUDED.access_token_expires_at,
              connected_at = now(),
              revoked_at = NULL,
              last_error = NULL`,
      [
        pending.userId,
        pending.provider,
        token.scopes,
        encryptSecret(token.accessToken),
        token.refreshToken ? encryptSecret(token.refreshToken) : null,
        token.expiresAt,
      ],
    );

    await emit(tx, {
      aggregateId: pending.userId,
      type: "connection.established",
      payload: { userId: pending.userId, provider: pending.provider, scopes: token.scopes },
    });
  });
}

// ---------------------------------------------------------------- disconnect

connect.delete("/google", requireAuth, async (c) => {
  const user = currentUser(c);

  const row = await queryOne<{ id: string; refresh_token_encrypted: string | null }>(
    `SELECT id, refresh_token_encrypted FROM source_connections
      WHERE user_id = $1 AND provider = 'google' AND revoked_at IS NULL`,
    [user.id],
  );
  if (!row) return c.json({ ok: true, alreadyDisconnected: true });

  // Tell Google too. Deleting our copy would leave the grant alive on their side and the
  // user's account page still listing us — which is not what "disconnect" means.
  if (row.refresh_token_encrypted) {
    try {
      await revokeToken(decryptSecret(row.refresh_token_encrypted));
    } catch (error) {
      console.warn(`[connect] revoke at Google failed: ${(error as Error).message}`);
    }
  }

  await transaction(async (tx) => {
    await tx.query(
      `UPDATE source_connections
          SET state = 'revoked', revoked_at = now(),
              access_token_encrypted = NULL, refresh_token_encrypted = NULL
        WHERE id = $1`,
      [row.id],
    );
    await emit(tx, {
      aggregateId: user.id,
      type: "connection.revoked",
      payload: { userId: user.id, provider: "google" },
    });
  });

  // Records already imported stay: they are the user's archive, not the connection's.
  // Deleting them is a separate, explicit choice.
  return c.json({ ok: true, importedRecordsKept: true });
});
