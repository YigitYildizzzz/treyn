/**
 * What each domain event actually does.
 *
 * Every handler is wrapped in `runOnce`, so the contract is: do the work inside the
 * transaction you are handed, and let it throw if it cannot. A throw rolls the work back
 * with the once-only marker, which makes the event genuinely retryable rather than
 * half-applied.
 */

import { hasAiConsent } from "../domain/ai-consent.ts";
import type { Tx } from "../db.ts";
import { query, queryOne, transaction } from "../db.ts";
import { runOnce, type OutboxEvent } from "./outbox.ts";
import { extractEscalating, PARSER_VERSION, type ExtractedRecord } from "../ingest/extract.ts";
import { settleReferral } from "../domain/referral-service.ts";
import { materialise, missingRequiredFields, type ConfirmedRecord } from "../ingest/pipeline.ts";
import { storage } from "../lib/storage.ts";
import type { ImportSource } from "../domain/model.ts";

export type Handler = (event: OutboxEvent) => Promise<void>;

export const handlers: Record<string, Handler> = {
  "import.received": onImportReceived,
  "import.confirmed": onImportConfirmed,
  "journey.created": onJourneyCreated,
};

// ---------------------------------------------------------------- import.received

/**
 * Read the document, produce a draft, and stop.
 *
 * Nothing enters the archive here. The draft waits for the user, because a record they
 * never looked at is a record they cannot trust — and the whole product rests on the
 * archive being trustworthy.
 */
async function onImportReceived(event: OutboxEvent): Promise<void> {
  const jobId = event.aggregateId;

  const job = await queryOne<{
    id: string;
    user_id: string;
    source: ImportSource;
    state: string;
    raw_text: string | null;
    object_key: string | null;
    media_type: string | null;
  }>(
    `SELECT j.id, j.user_id, j.source, j.state, j.raw_text,
            d.object_key, d.media_type
       FROM import_jobs j
       LEFT JOIN documents d ON d.id = j.document_id
      WHERE j.id = $1`,
    [jobId],
  );

  if (!job) return; // The job was deleted; there is nothing left to do.
  if (job.state !== "received") return; // Already moved on.

  // The last check before anything leaves for the model: permission may have been
  // withdrawn since this was queued, or some path may have queued it without asking.
  if (!(await hasAiConsent(job.user_id))) {
    await parkForConsent(jobId);
    return;
  }

  await query(`UPDATE import_jobs SET state = 'extracting', updated_at = now() WHERE id = $1`, [jobId]);

  try {
    const input = await loadExtractionInput(job);
    const outcome = await extractEscalating(input);

    const draft = {
      records: outcome.result.records.map(toDraftRecord),
      documentLanguage: outcome.result.document_language,
      // Surfaced for monitoring: a spike means somebody is probing the pipeline with
      // documents that talk to the parser.
      containsInstructionLikeText: outcome.result.contains_instruction_like_text,
      // One total for the whole booking. Shown on the review screen and confirmed like
      // everything else — a price nobody looked at is a price nobody can trust.
      total: outcome.result.total_amount
        ? {
            amount: outcome.result.total_amount,
            currency: outcome.result.total_currency,
            purchaseDate: outcome.result.purchase_date,
          }
        : null,
      model: outcome.model,
      usage: outcome.usage,
      // Recorded so the cost of a hard document is visible in the data rather than only
      // on an invoice at the end of the month.
      escalated: outcome.escalated,
    };

    await query(
      `UPDATE import_jobs
          SET state = 'draft_ready', draft = $2, parser_version = $3,
              error_code = NULL, error_detail = NULL, updated_at = now()
        WHERE id = $1`,
      [jobId, JSON.stringify(draft), outcome.parserVersion],
    );

    if (outcome.result.contains_instruction_like_text) {
      console.warn(`[security] import ${jobId} contained instruction-like text`);
    }
  } catch (error) {
    // The job is parked in a state the user can act on — "we could not read this, add it
    // by hand" — rather than left spinning. The event still throws so the worker can
    // retry transient failures.
    //
    // The quota unit goes back at the same time. It was taken when the document was
    // accepted, and this failure is ours: a missing key, a provider outage, a parser that
    // fell over. Keeping the charge would spend the allowance the user pays for on our own
    // mistakes, which is what the rule in domain/quota.ts exists to prevent.
    await failAndRefund(jobId, (error as Error).message.slice(0, 1000));
    throw error;
  }
}

/**
 * Put an import back to wait for permission, unread, and give back the unit it charged:
 * reading it was never allowed, so it was never a document read.
 */
async function parkForConsent(jobId: string): Promise<void> {
  await transaction(async (tx) => {
    const job = await tx.queryOne<{ account_id: string; quota_period: string | null; charged: boolean }>(
      `UPDATE import_jobs j
          SET state = 'awaiting_consent', quota_charged = false, updated_at = now()
         FROM (SELECT quota_charged AS charged FROM import_jobs WHERE id = $1) before
        WHERE j.id = $1
        RETURNING COALESCE(j.quota_account_id, j.user_id) AS account_id, j.quota_period, before.charged`,
      [jobId],
    );
    if (!job?.charged || !job.quota_period) return;
    await tx.query(
      `UPDATE quota_usage SET used = greatest(used - 1, 0)
        WHERE user_id = $1 AND period_start = $2`,
      [job.account_id, job.quota_period],
    );
  });
  console.log(`[handler] import ${jobId} waits for permission to be read`);
}

/**
 * Mark an import failed and give back the unit it charged.
 *
 * Both halves run in one transaction, so a crash between them cannot leave a job failed
 * with the charge still standing. Clearing `quota_charged` is part of the same statement,
 * which makes the refund idempotent: a retry that fails again finds nothing to give back.
 */
async function failAndRefund(jobId: string, detail: string): Promise<void> {
  await transaction(async (tx) => {
    const job = await tx.queryOne<{ account_id: string; quota_period: string | null }>(
      `UPDATE import_jobs
          SET state = 'failed', error_code = 'extraction_failed', error_detail = $2,
              quota_charged = false, updated_at = now()
        WHERE id = $1 AND quota_charged
        RETURNING COALESCE(quota_account_id, user_id) AS account_id, quota_period`,
      [jobId, detail],
    );

    // No row means it was already failed and already refunded. Still record the detail,
    // because the second failure may say something the first did not.
    if (!job) {
      await tx.query(
        `UPDATE import_jobs
            SET state = 'failed', error_code = 'extraction_failed', error_detail = $2,
                updated_at = now()
          WHERE id = $1`,
        [jobId, detail],
      );
      return;
    }

    if (!job.quota_period) return;

    // Back to the allowance it came out of — a family's pool, when it was a family's.
    await tx.query(
      `UPDATE quota_usage
          SET used = greatest(used - 1, 0)
        WHERE user_id = $1 AND period_start = $2`,
      [job.account_id, job.quota_period],
    );
  });
}

async function loadExtractionInput(job: {
  raw_text: string | null;
  object_key: string | null;
  media_type: string | null;
}): Promise<{ text?: string; pdfBase64?: string }> {
  if (job.raw_text) return { text: job.raw_text };

  if (job.object_key) {
    const bytes = await storage().get(job.object_key);
    if (job.media_type === "application/pdf") {
      return { pdfBase64: bytes.toString("base64") };
    }
    return { text: bytes.toString("utf8") };
  }

  throw new Error("import job has neither text nor a stored document");
}

/** The parser's snake_case output, in the camelCase shape the API and the app speak. */
function toDraftRecord(
  record: ExtractedRecord,
): ConfirmedRecord & {
  lowConfidenceFields: string[];
  missingRequiredFields: string[];
  bookingReference: string | null;
  travellerName: string | null;
} {
  const draft: ConfirmedRecord & { lowConfidenceFields: string[] } = {
    kind: record.kind,
    mode: record.mode,
    originCity: record.origin_city,
    originCode: record.origin_code,
    destinationCity: record.destination_city,
    destinationCode: record.destination_code,
    departureLocal: record.departure_local,
    arrivalLocal: record.arrival_local,
    property: record.property,
    checkIn: record.check_in,
    checkOut: record.check_out,
    carrier: record.carrier,
    serviceCode: record.service_code,
    cabinClass: record.cabin_class,
    fareBrand: record.fare_brand,
    aircraftRegistration: record.aircraft_registration,
    roomType: record.room_type,
    seat: record.seat,
    coach: record.coach,
    seatPosition: record.seat_position === "unknown" ? null : record.seat_position,
    lowConfidenceFields: record.low_confidence_fields,
  };

  // Surfaced on the draft so the review screen can ask for what is missing, rather than
  // letting the user confirm something the importer will then reject.
  return {
    ...draft,
    missingRequiredFields: missingRequiredFields(draft),
    // Kept on the server's own copy of the draft, because referral rewards turn on them.
    // Deliberately read from here and never from the confirm request: the client is the
    // one party with a reason to invent a booking reference.
    bookingReference: record.booking_reference,
    travellerName: record.traveller_name,
  };
}

// ---------------------------------------------------------------- import.confirmed

async function onImportConfirmed(event: OutboxEvent): Promise<void> {
  const payload = event.payload as {
    userId?: string;
    records?: ConfirmedRecord[];
    journeyTitle?: string | null;
    total?: { amountMinor: number; currency: string; paidOn: string } | null;
  };

  if (!payload.userId || !Array.isArray(payload.records) || payload.records.length === 0) {
    // A malformed event will never become well-formed; retrying it forever would just
    // fill the log. Dead-letter it immediately by succeeding with a loud warning.
    console.error(`[handler] import.confirmed ${event.id} has no usable payload`);
    return;
  }

  const job = await queryOne<{ source: ImportSource; draft: { records?: unknown[] } | null }>(
    `SELECT source, draft FROM import_jobs WHERE id = $1`,
    [event.aggregateId],
  );

  await runOnce(event.id, "materialise", async (tx: Tx) => {
    const result = await materialise(tx, {
      userId: payload.userId!,
      importJobId: event.aggregateId,
      source: job?.source ?? "manual",
      records: payload.records!,
      journeyTitle: payload.journeyTitle ?? null,
    });

    if (result.skipped.length > 0) {
      await tx.query(
        `UPDATE import_jobs
            SET error_code = 'partial_import', error_detail = $2, updated_at = now()
          WHERE id = $1`,
        [
          event.aggregateId,
          `${result.skipped.length} record(s) could not be stored: ${result.skipped
            .map((s) => `#${s.index} ${s.reason}`)
            .join("; ")}`.slice(0, 1000),
        ],
      );
    }

    console.log(
      `[handler] journey ${result.journeyId}: ${result.segmentIds.length} segment(s), ` +
        `${result.stayIds.length} stay(s), ${result.upgraded.length} upgraded, ` +
        `${result.duplicates.length} already held, ${result.skipped.length} skipped`,
    );

    // One charge, spread across everything it bought. A return ticket is a single
    // payment covering two flights, and writing it onto each would say the trip cost
    // twice what it did.
    if (payload.total && result.segmentIds.length + result.stayIds.length > 0) {
      await recordBookingTotal(tx, payload.userId!, payload.total, result);
    }

    // A referral is settled here, in the same transaction as the trip that earned it, and
    // against the server's own parse of the document rather than the payload the client
    // sent: the booking reference is the whole anti-fraud rule, and the one party with a
    // motive to invent one is the client. Nothing was stored means nothing was earned.
    if (result.segmentIds.length + result.stayIds.length > 0) {
      const draftRecords = Array.isArray(job?.draft?.records)
        ? (job!.draft!.records as Array<{
            bookingReference?: string | null;
            travellerName?: string | null;
          }>)
        : [];
      const outcome = await settleReferral(tx, payload.userId!, draftRecords);
      if (outcome.settled) {
        console.log(
          `[referral] ${payload.userId} qualified their inviter: ` +
            `${outcome.pointsAwarded} points` +
            (outcome.monthGranted ? ", month of Plus granted" : ""),
        );
      } else if (outcome.reason && outcome.reason !== "no_pending_referral") {
        console.log(`[referral] ${payload.userId} did not qualify: ${outcome.reason}`);
      }
    }
  });
}

// ---------------------------------------------------------------- journey.created

/**
 * Travel status is awarded from journeys, never from purchases.
 *
 * Deliberately not implemented yet: the rule version, the eligibility window and the
 * reversal path on a cancelled booking all have to be decided before any points are
 * written, and points written under a rule nobody agreed to are very hard to take back.
 */
async function onJourneyCreated(event: OutboxEvent): Promise<void> {
  console.log(`[handler] journey.created ${event.aggregateId} — status rules not yet enabled`);
}

export { PARSER_VERSION };

/** Exposed for the integration tests; the handler path uses `failAndRefund` directly. */
export const failAndRefundForTest = failAndRefund;

/**
 * Store what a booking cost, allocated across every record it produced.
 *
 * Written here rather than in the route so it lands in the same transaction as the
 * records: a price attached to a journey that failed to materialise is a price for
 * nothing.
 */
async function recordBookingTotal(
  tx: Tx,
  ownerId: string,
  total: { amountMinor: number; currency: string; paidOn: string },
  result: { segmentIds: string[]; stayIds: string[] },
): Promise<void> {
  // Only records that do not already carry a price. A leg typed in by hand may have had
  // one entered before its booking arrived, and the person's own figure stands; a total
  // written onto it as well would count that leg twice in every sum.
  const unpriced = await tx.query<{ entity_type: "segment" | "stay"; entity_id: string }>(
    `SELECT t.entity_type, t.entity_id
       FROM unnest($1::text[], $2::uuid[]) AS t(entity_type, entity_id)
      WHERE NOT EXISTS (
        SELECT 1 FROM payment_allocations a
         WHERE a.entity_type = t.entity_type AND a.entity_id = t.entity_id
      )`,
    [
      [...result.segmentIds.map(() => "segment"), ...result.stayIds.map(() => "stay")],
      [...result.segmentIds, ...result.stayIds],
    ],
  );
  if (unpriced.length === 0) return;

  const payment = await tx.queryOne<{ id: string }>(
    `INSERT INTO payments (owner_id, amount_minor, currency, paid_on)
     VALUES ($1, $2, $3, $4::date) RETURNING id`,
    [ownerId, total.amountMinor, total.currency.toUpperCase(), total.paidOn],
  );
  if (!payment) return;

  for (const { entity_type, entity_id } of unpriced) {
    await tx.query(
      `INSERT INTO payment_allocations (payment_id, entity_type, entity_id)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [payment.id, entity_type, entity_id],
    );
  }
}
