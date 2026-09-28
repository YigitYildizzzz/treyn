import { Hono } from "hono";
import { z } from "zod";
import { emit, query, queryOne, transaction } from "../db.ts";
import { currentUser, requireAuth } from "../auth.ts";
import { evaluate, shouldCharge } from "../domain/quota.ts";
import { chargeOne, quotaPeriodFor, releaseHeldImports, usedIn } from "../domain/quota-service.ts";
import { PARSER_VERSION } from "../ingest/extract.ts";
import { hasFamily } from "../domain/family.ts";
import { AI_PROVIDER, hasAiConsent } from "../domain/ai-consent.ts";

/**
 * The import pipeline's HTTP surface.
 *
 * Every write here is idempotent by client-supplied key. A phone on a bad connection
 * retries, and a retry must never produce a second journey or charge a second quota unit.
 */

export const imports = new Hono();

imports.use("*", requireAuth);

const CreateImport = z.object({
  source: z.enum(["manual", "document", "forwarded_email", "connected_account"]),
  documentId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(8).max(200),
});

imports.post("/", async (c) => {
  const user = currentUser(c);
  const body = CreateImport.safeParse(await c.req.json().catch(() => null));
  if (!body.success) {
    return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
  }
  const { source, documentId, idempotencyKey } = body.data;

  // A repeat of a key we have already seen returns the original job untouched. This is
  // the whole contract: retrying is always safe.
  const existing = await queryOne<{ id: string; state: string }>(
    `SELECT id, state FROM import_jobs WHERE user_id = $1 AND idempotency_key = $2`,
    [user.id, idempotencyKey],
  );
  if (existing) {
    return c.json({ id: existing.id, state: existing.state, replayed: true }, 200);
  }

  const quota = await quotaPeriodFor(user);

  // Anything that is read goes to our AI provider, which needs the person's permission.
  // Said as its own answer, so the app can ask for it rather than show a failure.
  if (source !== "manual" && !(await hasAiConsent(user.id))) {
    return c.json({ error: "ai_consent_required", provider: AI_PROVIDER }, 409);
  }

  const charging = shouldCharge({
    source,
    alreadyCharged: false,
    isDuplicateDocument: false,
  });

  const job = await transaction(async (tx) => {
    // The charge is the check, as on the email path: reading the count first and charging
    // after let two requests in the same moment both spend the last unit.
    if (charging && !(await chargeOne(tx, quota))) return null;

    const created = await tx.queryOne<{ id: string; state: string }>(
      `INSERT INTO import_jobs
         (user_id, source, document_id, state, parser_version, idempotency_key,
          quota_charged, quota_period, quota_account_id)
       VALUES ($1, $2, $3, 'received', $4, $5, $6, $7, $8)
       RETURNING id, state`,
      [user.id, source, documentId ?? null, PARSER_VERSION, idempotencyKey, charging,
       charging ? quota.period : null, charging ? quota.accountId : null],
    );
    if (!created) throw new Error("insert returned no row");

    // Written in the same transaction as the job, so the worker cannot be woken for a
    // job that rolled back.
    await emit(tx, {
      aggregateId: created.id,
      type: "import.received",
      payload: { userId: user.id, source, documentId: documentId ?? null },
    });

    return created;
  });

  if (!job) {
    const decision = evaluate({
      plan: user.plan,
      used: await usedIn(quota),
      periodStart: quota.period,
      allowance: quota.allowance,
    });
    return c.json({ error: "quota_exhausted", quota: decision.state }, 402);
  }

  return c.json({ id: job.id, state: job.state, replayed: false }, 201);
});

imports.get("/:id", async (c) => {
  const user = currentUser(c);
  // Ownership is part of the WHERE clause, not a check afterwards: an unguessable id is
  // not an access control mechanism.
  const job = await queryOne(
    `SELECT id, state, source, draft, error_code, error_detail, parser_version,
            created_at, updated_at
       FROM import_jobs
      WHERE id = $1 AND user_id = $2`,
    [c.req.param("id"), user.id],
  );
  if (!job) return c.json({ error: "not_found" }, 404);
  return c.json(job);
});

const ConfirmImport = z.object({
  /** The draft as the user corrected it. */
  records: z
    .array(
      z.object({
        kind: z.enum(["segment", "stay"]),
        mode: z.enum(["flight", "train", "bus", "ferry", "stay"]).nullable(),
        originCity: z.string().optional(),
        // The codes are the precise half of a place: a code identifies one airport or
        // station, a city name can mean several. Leaving them out of this schema threw
        // away what the parser had already read correctly, and a confirmed flight came
        // out of the archive with no destination code at all.
        originCode: z.string().max(8).nullable().optional(),
        destinationCity: z.string().optional(),
        destinationCode: z.string().max(8).nullable().optional(),
        departureLocal: z.string().optional(),
        arrivalLocal: z.string().optional(),
        property: z.string().optional(),
        checkIn: z.string().optional(),
        checkOut: z.string().optional(),
        carrier: z.string().nullable().optional(),
        serviceCode: z.string().nullable().optional(),
        // How you travelled. Sent back with the confirmation for the same reason the
        // codes are: the parser already read it, and dropping it here would throw away
        // a fact the document printed.
        cabinClass: z
          .enum(["economy", "premium_economy", "business", "first", "sleeper", "standard"])
          .nullable().optional(),
        fareBrand: z.string().max(80).nullable().optional(),
        aircraftRegistration: z.string().max(16).nullable().optional(),
        roomType: z.string().max(120).nullable().optional(),
      }),
    )
    .min(1),
  journeyTitle: z.string().min(1).max(200).optional(),
  /**
   * What the booking cost, as the person confirmed it.
   *
   * Sent by the client because this is the screen where a parsed price is checked — the
   * parser proposes, the traveller agrees, and only then does it become a fact in the
   * archive. Same rule as every other field on this screen.
   */
  total: z
    .object({
      amountMinor: z.number().int().positive(),
      currency: z.string().regex(/^[A-Za-z]{3}$/),
      paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .nullable()
    .optional(),
});

imports.post("/:id/confirm", async (c) => {
  const user = currentUser(c);
  const id = c.req.param("id");

  const body = ConfirmImport.safeParse(await c.req.json().catch(() => null));
  if (!body.success) {
    return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
  }

  const job = await queryOne<{ id: string; state: string }>(
    `SELECT id, state FROM import_jobs WHERE id = $1 AND user_id = $2`,
    [id, user.id],
  );
  if (!job) return c.json({ error: "not_found" }, 404);

  // Confirming twice is a no-op rather than an error: the client may not have seen the
  // first response.
  if (job.state === "confirmed") {
    return c.json({ id: job.id, state: job.state, replayed: true });
  }
  if (job.state !== "draft_ready") {
    return c.json({ error: "not_confirmable", state: job.state }, 409);
  }

  await transaction(async (tx) => {
    await tx.query(
      `UPDATE import_jobs SET state = 'confirmed', updated_at = now() WHERE id = $1`,
      [id],
    );
    await emit(tx, {
      aggregateId: id,
      type: "import.confirmed",
      payload: {
        userId: user.id,
        records: body.data.records,
        journeyTitle: body.data.journeyTitle ?? null,
        total: body.data.total ?? null,
      },
    });
  });

  return c.json({ id, state: "confirmed", replayed: false });
});

imports.get("/", async (c) => {
  const user = currentUser(c);
  const quota = await quotaPeriodFor(user);

  // Anything held back for want of allowance is read as soon as there is some — a new
  // period began, or a plan was bought on another device. The archive is fetched on every
  // open, which makes this the moment it is noticed.
  await releaseHeldImports(user.id, quota);

  // The pool's count, on a family's 777: what is left is what everybody has left.
  const used = await usedIn(quota);

  // The draft rides along for anything still waiting on the person, so the review screen
  // is one request rather than one per pending import. Finished and failed jobs do not
  // carry theirs: nobody is going to read it, and fifty drafts is a payload.
  const rows = await query(
    `SELECT id, state, source, error_code, created_at, sender_address,
            CASE WHEN state = 'draft_ready' THEN draft ELSE NULL END AS draft
       FROM import_jobs
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT 50`,
    [user.id],
  );
  return c.json({
    items: rows,
    // So a held booking can say when it will be read without a second request.
    quota: {
      plan: quota.plan,
      used,
      allowance: quota.allowance,
      remaining: Math.max(0, quota.allowance - used),
      resetsOn: quota.resetsOn,
      // Said so the app can say whose allowance this is, and why this month is larger.
      sharedWithFamily: quota.accountId !== user.id || (await hasFamily(user.id)),
      firstMonth: quota.firstMonth,
    },
    // Whether bookings may be read, and by whom: the app asks before the first one.
    aiConsent: { granted: await hasAiConsent(user.id), provider: AI_PROVIDER },
  });
});
