import { Hono, type Context } from "hono";
import type { BodyData } from "hono/utils/body";
import { createHash } from "node:crypto";
import { resolvePlan } from "../auth.ts";
import { emit, queryOne, transaction } from "../db.ts";
import { hasAiConsent } from "../domain/ai-consent.ts";
import { chargeOne, quotaPeriodFor, type QuotaPeriod } from "../domain/quota-service.ts";
import { env } from "../env.ts";
import {
  bookingsIn,
  InboundRejected,
  isParseable,
  MAX_ATTACHMENTS,
  MAX_FORWARDED_MESSAGES,
  normaliseMailgun,
  normalisePostmark,
  stripForwardPreamble,
  verifyMailgunSignature,
  verifySignature,
  type InboundAttachment,
  type InboundMessage,
} from "../ingest/email.ts";
import { contentHash, objectKey, storage } from "../lib/storage.ts";

/**
 * Inbound email.
 *
 * The one endpoint an unauthenticated stranger can reach that ends in a write to
 * somebody's archive, so the order of operations is the security model:
 *
 *   raw body -> verify signature -> parse -> resolve user -> rate limit -> store
 *
 * Nothing before the signature check touches the payload, because parsing unauthenticated
 * bytes is the attack surface this whole file exists to close.
 */

/** Mailgun's signing keys are 32 hex characters; anything near this short is a paste error. */
const MIN_SIGNING_KEY_LENGTH = 16;

/**
 * How much higher 777's hourly limit is. Bulk history import is a stack of forwards in
 * one sitting — several messages of a hundred bookings each — and the ordinary limit is
 * set for a leaked address, not for somebody bringing in ten years at once.
 */
const BULK_HOURLY_FACTOR = 10;

export const inbound = new Hono();

inbound.post("/email", async (c) => {
  const secret = env().INBOUND_WEBHOOK_SECRET;
  if (!secret) {
    // Refusing is the correct default. An endpoint that accepts unsigned requests because
    // nobody configured a secret is worse than one that is switched off.
    console.error("[inbound] INBOUND_WEBHOOK_SECRET is not set; refusing");
    return c.json({ error: "not_configured" }, 503);
  }

  const raw = await c.req.text();
  const signature = c.req.header("x-treyn-signature") ?? "";
  const timestamp = c.req.header("x-treyn-timestamp") ?? "";

  try {
    verifySignature({ rawBody: raw, signature, timestamp, secret });
  } catch (error) {
    const code = error instanceof InboundRejected ? error.code : "bad_signature";
    console.warn(`[inbound] rejected: ${code}`);
    return c.json({ error: code }, 401);
  }

  let message: InboundMessage;
  try {
    message = normalisePostmark(JSON.parse(raw));
  } catch (error) {
    const code = error instanceof InboundRejected ? error.code : "unparseable_payload";
    // 400, not 500: the provider should not retry a message that will never parse.
    return c.json({ error: code }, 400);
  }

  return accept(c, message);
});

/**
 * Mailgun.
 *
 * A route posts multipart/form-data with the fields below and a signature over
 * `timestamp + token`. Because that signature does not cover the body, the token is
 * claimed exactly once before anything is parsed: authenticity says the request came from
 * Mailgun, single-use is what stops the same proof being reused for a different message.
 */
inbound.post("/mailgun", async (c) => {
  const signingKey = env().MAILGUN_SIGNING_KEY;
  if (!signingKey) {
    console.error("[inbound] MAILGUN_SIGNING_KEY is not set; refusing");
    return c.json({ error: "not_configured" }, 503);
  }
  // A key this short is a truncated paste, not a key. Refusing here rather than at boot
  // keeps one mistyped variable from taking the whole API down, and saying so in the log
  // is what stops it from looking like a Mailgun problem for the next hour.
  if (signingKey.length < MIN_SIGNING_KEY_LENGTH) {
    console.error(
      `[inbound] MAILGUN_SIGNING_KEY is ${signingKey.length} characters; expected at least ` +
        `${MIN_SIGNING_KEY_LENGTH}. Inbound email is refused until it is corrected.`,
    );
    return c.json({ error: "not_configured" }, 503);
  }

  let form: BodyData<{ all: true }>;
  try {
    form = await c.req.parseBody({ all: true });
  } catch {
    return c.json({ error: "unparseable_payload" }, 400);
  }

  const field = (name: string): string => {
    const value = form[name];
    const one = Array.isArray(value) ? value[0] : value;
    return typeof one === "string" ? one : "";
  };

  try {
    verifyMailgunSignature({
      timestamp: field("timestamp"),
      token: field("token"),
      signature: field("signature"),
      signingKey,
    });
  } catch (error) {
    const code = error instanceof InboundRejected ? error.code : "bad_signature";
    console.warn(`[inbound] mailgun rejected: ${code}`);
    return c.json({ error: code }, 401);
  }

  if (!(await claimToken(field("token"), "mailgun"))) {
    // Authentic, fresh, and already used. That combination is a replay, not a retry:
    // Mailgun issues a new token for every delivery attempt.
    console.warn("[inbound] mailgun token replayed");
    return c.json({ error: "replayed_token" }, 401);
  }

  let message: InboundMessage;
  try {
    message = normaliseMailgun({
      recipient: field("recipient"),
      sender: field("sender"),
      from: field("from"),
      subject: field("subject"),
      bodyPlain: field("body-plain"),
      bodyHtml: field("body-html"),
      strippedText: field("stripped-text"),
      messageHeaders: field("message-headers"),
      attachments: await readMailgunAttachments(form),
    });
  } catch (error) {
    const code = error instanceof InboundRejected ? error.code : "unparseable_payload";
    return c.json({ error: code }, 400);
  }

  return accept(c, message);
});

/**
 * Record a provider nonce, returning false if it has been seen before.
 *
 * The insert is the check: the primary key makes a duplicate a no-op, so two replicas
 * racing on the same replay cannot both win.
 */
async function claimToken(token: string, provider: string): Promise<boolean> {
  if (!token) return false;
  const row = await queryOne<{ token: string }>(
    `INSERT INTO webhook_tokens (token, provider) VALUES ($1, $2)
     ON CONFLICT (token) DO NOTHING
     RETURNING token`,
    [token, provider],
  );
  return row !== null;
}

/** Mailgun sends attachments as file parts; the rest of the pipeline wants base64. */
async function readMailgunAttachments(form: BodyData<{ all: true }>): Promise<InboundAttachment[]> {
  const out: InboundAttachment[] = [];
  for (const [key, value] of Object.entries(form)) {
    if (!key.startsWith("attachment-")) continue;
    for (const part of Array.isArray(value) ? value : [value]) {
      if (!(part instanceof File)) continue;
      // Room for a bulk forward's hundred emails as well as the ordinary files; the exact
      // split between the two is `capAttachments`'s, when the message is normalised.
      if (out.length >= MAX_ATTACHMENTS + MAX_FORWARDED_MESSAGES) return out;
      const bytes = Buffer.from(await part.arrayBuffer());
      out.push({
        name: part.name || "attachment",
        contentType: part.type || "application/octet-stream",
        content: bytes.toString("base64"),
        byteSize: bytes.byteLength,
      });
    }
  }
  return out;
}

/**
 * Everything after a message has been authenticated and parsed, shared by every provider
 * adapter. Keeping it in one place is what stops a second provider quietly arriving
 * without the rate limit.
 */
async function accept(c: Context, message: InboundMessage) {
  const user = await queryOne<{ id: string }>(
    `SELECT id FROM users WHERE import_address = $1 AND deleted_at IS NULL`,
    [message.recipient],
  );

  if (!user) {
    // 200 on purpose. A 404 here would turn the endpoint into an oracle for guessing live
    // import addresses, and it would make the provider retry a message with nowhere to go.
    console.warn(`[inbound] no account for delivery address`);
    return c.json({ ok: true, accepted: false });
  }

  const holder = await resolvePlan(user.id);
  const limit = env().INBOUND_HOURLY_LIMIT * (holder.plan === "tier777" ? BULK_HOURLY_FACTOR : 1);
  const recent = await queryOne<{ count: number }>(
    `SELECT count(*)::int AS count
       FROM import_jobs
      WHERE user_id = $1 AND source = 'forwarded_email' AND created_at > now() - interval '1 hour'`,
    [user.id],
  );

  if ((recent?.count ?? 0) >= limit) {
    // A leaked import address shows up exactly like this. Refusing protects the user's
    // archive and our extraction bill at the same time.
    console.warn(`[inbound] hourly limit reached for user ${user.id}`);
    return c.json({ ok: true, accepted: false, reason: "rate_limited" }, 429);
  }

  // The plan's monthly allowance, counted under the same period the account screen shows
  // — a family's pool on a family's 777. This path used to charge the calendar month and
  // never check the allowance at all, so forwarding — the way nearly everyone imports —
  // was unlimited on every plan.
  const quota = await quotaPeriodFor(holder);
  // Read only with the person's permission to send it to our AI provider. Without it the
  // bookings are kept, unread and uncharged, until they give it.
  const permitted = await hasAiConsent(user.id);

  const imports: Array<{ id: string; held: boolean }> = [];
  for (const booking of bookingsIn(message)) {
    imports.push(await ingest(user.id, booking, quota, permitted));
  }
  // Accepted either way: a held booking is kept, just not read yet. Anything other than a
  // 2xx would have the provider redeliver a message we already have.
  return c.json({
    ok: true,
    accepted: true,
    importJobId: imports[0]!.id,
    held: imports[0]!.held,
    imports,
  });
}

/**
 * One booking into one import.
 *
 * A message is one booking even when it carries several attachments: the person forwarded
 * one booking, and splitting it would charge several units for it. A bulk forward is
 * several bookings because it is several whole emails — `bookingsIn` has already taken it
 * apart — and each is charged as the one it is.
 */
async function ingest(
  userId: string,
  message: InboundMessage,
  quota: QuotaPeriod,
  permitted: boolean,
): Promise<{ id: string; held: boolean }> {
  const body = stripForwardPreamble(message.text);
  const parseable = message.attachments.filter((a) => isParseable(a.contentType));

  const documentId = parseable[0] ? await storeAttachment(userId, parseable[0]) : null;

  // Idempotency comes from the content itself. A provider that retries a delivery — which
  // they all do — must not produce a second job. The document is part of it, so two
  // e-tickets under the same subject line with nothing else written are two bookings.
  const document = parseable[0] ? `\n${contentHash(Buffer.from(parseable[0].content, "base64"))}` : "";
  const fingerprint = createHash("sha256")
    .update(`${userId}\n${message.recipient}\n${message.subject ?? ""}\n${body}${document}`)
    .digest("hex");

  const existing = await queryOne<{ id: string; state: string }>(
    `SELECT id, state FROM import_jobs WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, `inbound-${fingerprint}`],
  );
  if (existing) {
    console.log(`[inbound] duplicate delivery, reusing job ${existing.id}`);
    return { id: existing.id, held: existing.state === "held" };
  }

  return transaction(async (tx) => {
    const charged = permitted && (await chargeOne(tx, quota));
    const state = !permitted ? "awaiting_consent" : charged ? "received" : "held";

    const job = await tx.queryOne<{ id: string }>(
      `INSERT INTO import_jobs
         (user_id, source, state, raw_text, sender_address, document_id, idempotency_key,
          quota_charged, quota_period, quota_account_id)
       VALUES ($1, 'forwarded_email', $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        userId,
        state,
        body || null,
        message.sender,
        documentId,
        `inbound-${fingerprint}`,
        charged,
        charged ? quota.period : null,
        charged ? quota.accountId : null,
      ],
    );
    if (!job) throw new Error("import job insert returned no row");

    if (!charged) {
      // Kept, not read: see `setAiConsent` and `releaseHeldImports` for when it is.
      console.log(
        permitted
          ? `[inbound] allowance used for ${quota.period}; holding job ${job.id}`
          : `[inbound] no permission to read yet; keeping job ${job.id}`,
      );
      return { id: job.id, held: true };
    }

    await emit(tx, {
      aggregateId: job.id,
      type: "import.received",
      payload: { userId, source: "forwarded_email", hasAttachment: documentId !== null },
    });

    return { id: job.id, held: false };
  });
}

async function storeAttachment(userId: string, attachment: InboundAttachment): Promise<string | null> {
  const bytes = Buffer.from(attachment.content, "base64");

  if (bytes.byteLength > env().MAX_UPLOAD_BYTES) {
    console.warn(`[inbound] attachment too large (${bytes.byteLength} bytes), skipped`);
    return null;
  }

  const hash = contentHash(bytes);
  const key = objectKey(userId, hash);

  // The same file forwarded twice is one document, so it cannot cost two quota units.
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM documents WHERE owner_id = $1 AND content_hash = $2 AND deleted_at IS NULL`,
    [userId, hash],
  );
  if (existing) return existing.id;

  await storage().put(key, bytes, attachment.contentType);

  const row = await queryOne<{ id: string }>(
    `INSERT INTO documents
       (owner_id, object_key, content_hash, media_type, byte_size, original_name, retention_until)
     VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 || ' days')::interval)
     RETURNING id`,
    [
      userId,
      key,
      hash,
      attachment.contentType.split(";")[0]!.trim(),
      bytes.byteLength,
      attachment.name,
      env().DOCUMENT_RETENTION_DAYS,
    ],
  );
  return row?.id ?? null;
}

