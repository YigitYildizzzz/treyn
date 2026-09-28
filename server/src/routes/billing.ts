import { Hono } from "hono";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { emit, queryOne, transaction } from "../db.ts";
import { currentUser, requireAuth } from "../auth.ts";
import { JwsInvalid, unsafeDecodePayload, verifyJws } from "../billing/jws.ts";
import { apply, type EntitlementSnapshot, type StoreEvent, appleStore } from "../billing/entitlements.ts";
import { releaseHeldImports } from "../domain/quota-service.ts";

/**
 * Subscription verification.
 *
 * The rule the whole file exists to enforce: **the client saying it bought something is
 * not evidence.** A signed transaction from the store is. Anything that grants an
 * entitlement here has been through full chain verification first.
 */

export const billing = new Hono();

// ---------------------------------------------------------------- trust anchors

let rootCache: Buffer[] | null = null;

/**
 * Apple's root certificates, loaded from disk.
 *
 * Deliberately not baked into the source: a pinned root has to be rotatable without a
 * code change, and a certificate nobody can swap is a future outage. Download from
 * apple.com/certificateauthority and point APPLE_ROOT_CERTS at it.
 */
function appleRoots(): Buffer[] {
  if (rootCache) return rootCache;
  const configured = process.env.APPLE_ROOT_CERTS;
  if (!configured) return (rootCache = []);

  rootCache = configured
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p) => {
      try {
        return [readFileSync(p)];
      } catch (error) {
        console.error(`[billing] could not read root certificate ${p}: ${(error as Error).message}`);
        return [];
      }
    });
  return rootCache;
}

// ---------------------------------------------------------------- payload shapes

const AppleTransaction = z.object({
  transactionId: z.string(),
  originalTransactionId: z.string(),
  bundleId: z.string(),
  productId: z.string(),
  purchaseDate: z.number(),
  expiresDate: z.number().optional(),
  environment: z.string().optional(),
  revocationDate: z.number().optional(),
});

type AppleTransaction = z.infer<typeof AppleTransaction>;

// ---------------------------------------------------------------- verify

const VerifyBody = z.object({ signedTransaction: z.string().min(1) });

billing.post("/verify", requireAuth, async (c) => {
  const user = currentUser(c);

  const body = VerifyBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request" }, 400);

  const roots = appleRoots();
  if (roots.length === 0) {
    // Failing closed. Granting an entitlement because the trust anchor is missing is the
    // one outcome worse than an outage.
    console.error("[billing] APPLE_ROOT_CERTS is not configured; refusing to verify");
    return c.json({ error: "not_configured" }, 503);
  }

  let payload: AppleTransaction;
  try {
    const verified = verifyJws(body.data.signedTransaction, { rootCertificates: roots });
    payload = AppleTransaction.parse(verified.payload);
  } catch (error) {
    const code = error instanceof JwsInvalid ? error.code : "invalid_transaction";
    // The rejected token is logged without its payload being trusted for anything.
    const glimpse = unsafeDecodePayload<{ productId?: string }>(body.data.signedTransaction);
    console.warn(`[billing] rejected transaction (${code}) claiming ${glimpse?.productId ?? "?"}`);
    return c.json({ error: code }, 400);
  }

  // A transaction signed for a different app is somebody else's receipt.
  if (payload.bundleId !== (process.env.APPLE_BUNDLE_ID ?? "app.treyn.ios")) {
    return c.json({ error: "wrong_bundle" }, 400);
  }

  const result = await grant(user.id, payload);
  if (!result.ok) return c.json({ error: result.error }, 409);

  // Somebody who just paid because their bookings were waiting should see them read now,
  // not on the next refresh. Not allowed to fail the purchase: the plan is recorded, and
  // the next time the archive is fetched does the same thing.
  await releaseHeldImports(user.id).catch((error: unknown) => {
    console.error(`[billing] releasing held imports failed: ${(error as Error).message}`);
  });

  return c.json({
    ok: true,
    productId: payload.productId,
    validUntil: payload.expiresDate ? new Date(payload.expiresDate).toISOString() : null,
  });
});

async function grant(
  userId: string,
  payload: AppleTransaction,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return transaction(async (tx) => {
    const store = appleStore(payload.environment);
    const existing = await tx.queryOne<{ user_id: string }>(
      `SELECT user_id FROM entitlements
        WHERE store = $2 AND original_transaction_id = $1`,
      [payload.originalTransactionId, store],
    );

    // One subscription belongs to one account. Someone replaying a receipt from another
    // account is the thing this stops.
    if (existing && existing.user_id !== userId) {
      console.warn(`[billing] transaction already bound to another account`);
      return { ok: false as const, error: "transaction_already_claimed" };
    }

    const state = payload.revocationDate ? "revoked" : "active";
    const validUntil = payload.expiresDate ? new Date(payload.expiresDate) : null;
    const occurredAt = new Date(payload.purchaseDate);

    await tx.query(
      `INSERT INTO entitlements
         (user_id, store, product_id, state, valid_until, transaction_id,
          original_transaction_id, last_event_at)
       VALUES ($1, $8, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (store, original_transaction_id) DO UPDATE
          SET product_id    = EXCLUDED.product_id,
              state         = EXCLUDED.state,
              valid_until   = EXCLUDED.valid_until,
              transaction_id = EXCLUDED.transaction_id,
              last_event_at = EXCLUDED.last_event_at,
              updated_at    = now()
        -- An older receipt must not overwrite newer state.
        WHERE entitlements.last_event_at IS NULL
           OR entitlements.last_event_at <= EXCLUDED.last_event_at`,
      [
        userId,
        payload.productId,
        state,
        validUntil,
        payload.transactionId,
        payload.originalTransactionId,
        occurredAt,
        store,
      ],
    );

    await emit(tx, {
      aggregateId: userId,
      type: "entitlement.changed",
      payload: { userId, productId: payload.productId, state, source: "client_verify" },
    });

    return { ok: true as const };
  });
}

// ---------------------------------------------------------------- notifications

const AppleNotification = z.object({ signedPayload: z.string().min(1) });

const NotificationPayload = z.object({
  notificationType: z.string(),
  subtype: z.string().optional(),
  notificationUUID: z.string(),
  signedDate: z.number().optional(),
  data: z
    .object({
      bundleId: z.string().optional(),
      signedTransactionInfo: z.string().optional(),
    })
    .optional(),
});

/**
 * App Store Server Notifications V2.
 *
 * Unauthenticated in the HTTP sense — Apple does not send a shared secret. The signature
 * on the payload *is* the authentication, which is why the endpoint does nothing at all
 * before verifying it.
 */
billing.post("/apple/notifications", async (c) => {
  const body = AppleNotification.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request" }, 400);

  const roots = appleRoots();
  if (roots.length === 0) {
    console.error("[billing] APPLE_ROOT_CERTS is not configured; cannot verify notification");
    return c.json({ error: "not_configured" }, 503);
  }

  let notification: z.infer<typeof NotificationPayload>;
  try {
    const verified = verifyJws(body.data.signedPayload, { rootCertificates: roots });
    notification = NotificationPayload.parse(verified.payload);
  } catch (error) {
    const code = error instanceof JwsInvalid ? error.code : "invalid_notification";
    console.warn(`[billing] rejected notification: ${code}`);
    return c.json({ error: code }, 400);
  }

  // The transaction rides inside the notification as its own JWS, and gets verified in
  // its own right — a valid envelope says nothing about what is in it.
  let payload: AppleTransaction | null = null;
  if (notification.data?.signedTransactionInfo) {
    try {
      const inner = verifyJws(notification.data.signedTransactionInfo, { rootCertificates: roots });
      payload = AppleTransaction.parse(inner.payload);
    } catch (error) {
      const code = error instanceof JwsInvalid ? error.code : "invalid_transaction";
      console.warn(`[billing] notification carried an unverifiable transaction: ${code}`);
      return c.json({ error: code }, 400);
    }
  }

  const occurredAt = new Date(notification.signedDate ?? Date.now());

  const outcome = await recordNotification({
    notificationUuid: notification.notificationUUID,
    type: notification.notificationType,
    subtype: notification.subtype ?? null,
    occurredAt,
    payload,
  });

  // Always 200 once the signature checked out. Apple retries non-2xx for days, and a
  // notification we have deliberately ignored is not a failure.
  return c.json({ ok: true, outcome });
});

async function recordNotification(input: {
  notificationUuid: string;
  type: string;
  subtype: string | null;
  occurredAt: Date;
  payload: AppleTransaction | null;
}): Promise<string> {
  const { notificationUuid, type, subtype, occurredAt, payload } = input;

  return transaction(async (tx) => {
    const inserted = await tx.queryOne<{ id: number }>(
      `INSERT INTO store_notifications
         (store, notification_uuid, notification_type, subtype, original_transaction_id, occurred_at)
       VALUES ('apple', $1, $2, $3, $4, $5)
       ON CONFLICT (store, notification_uuid) DO NOTHING
       RETURNING id`,
      [notificationUuid, type, subtype, payload?.originalTransactionId ?? null, occurredAt],
    );

    // Apple redelivers. The insert conflicting is how we know we have seen this one.
    if (!inserted) return "duplicate";
    if (!payload) return "no_transaction";

    const current = await tx.queryOne<{
      user_id: string;
      state: EntitlementSnapshot["state"];
      product_id: string;
      valid_until: Date | null;
      last_event_at: Date | null;
    }>(
      `SELECT user_id, state, product_id, valid_until, last_event_at
         FROM entitlements
        WHERE store = $2 AND original_transaction_id = $1
          FOR UPDATE`,
      [payload.originalTransactionId, appleStore(payload.environment)],
    );

    if (!current) {
      // A notification for a subscription nobody has claimed yet. Recorded, not applied:
      // there is no user to grant it to until the app verifies the purchase.
      await tx.query(`UPDATE store_notifications SET outcome = 'unknown_subscription' WHERE id = $1`, [
        inserted.id,
      ]);
      return "unknown_subscription";
    }

    const event: StoreEvent = {
      type,
      subtype,
      occurredAt,
      productId: payload.productId,
      transactionId: payload.transactionId,
      originalTransactionId: payload.originalTransactionId,
      expiresAt: payload.expiresDate ? new Date(payload.expiresDate) : null,
    };

    const decision = apply(
      {
        state: current.state,
        productId: current.product_id,
        validUntil: current.valid_until,
        lastEventAt: current.last_event_at,
      },
      event,
    );

    if (!decision.next) {
      await tx.query(`UPDATE store_notifications SET applied = false, outcome = $2 WHERE id = $1`, [
        inserted.id,
        decision.reason.slice(0, 200),
      ]);
      return decision.reason;
    }

    await tx.query(
      `UPDATE entitlements
          SET state = $2, product_id = $3, valid_until = $4,
              transaction_id = $5, last_event_at = $6, updated_at = now()
        WHERE store = $7 AND original_transaction_id = $1`,
      [
        payload.originalTransactionId,
        decision.next.state,
        decision.next.productId,
        decision.next.validUntil,
        payload.transactionId,
        decision.next.lastEventAt,
        appleStore(payload.environment),
      ],
    );

    await tx.query(`UPDATE store_notifications SET applied = true, outcome = $2 WHERE id = $1`, [
      inserted.id,
      decision.reason.slice(0, 200),
    ]);

    await emit(tx, {
      aggregateId: current.user_id,
      type: "entitlement.changed",
      payload: {
        userId: current.user_id,
        productId: decision.next.productId,
        state: decision.next.state,
        source: "store_notification",
      },
    });

    return decision.reason;
  });
}

