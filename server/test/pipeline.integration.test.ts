import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, emit, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { runBatch } from "../src/queue/worker.ts";
import { deriveTitle } from "../src/ingest/pipeline.ts";

/**
 * Integration coverage for the worker, against a real Postgres.
 *
 * Skipped unless DATABASE_URL is set, so `pnpm test` stays runnable with no database.
 * Everything here exercises the paths that do not call a model — the confirmed-import
 * pipeline is pure database work, and that is where the bugs that corrupt an archive live.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

let userId: string;

before(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'pipeline-test@treyn.app'`);
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, display_name, import_address)
     VALUES ('pipeline-test@treyn.app', 'Pipeline Test', $1) RETURNING id`,
    [generateImportAddress()],
  );
  userId = row!.id;
});

after(async () => {
  if (hasDatabase) {
    await query(`DELETE FROM users WHERE email = 'pipeline-test@treyn.app'`);
    await closePool();
  }
});

async function confirmImport(records: unknown[], title?: string): Promise<string> {
  const job = await queryOne<{ id: string }>(
    `INSERT INTO import_jobs (user_id, source, state, idempotency_key)
     VALUES ($1, 'forwarded_email', 'draft_ready', $2) RETURNING id`,
    [userId, `test-${crypto.randomUUID()}`],
  );
  const jobId = job!.id;

  await transaction(async (tx) => {
    await tx.query(`UPDATE import_jobs SET state = 'confirmed' WHERE id = $1`, [jobId]);
    await emit(tx, {
      aggregateId: jobId,
      type: "import.confirmed",
      payload: { userId, records, journeyTitle: title ?? null },
    });
  });

  await runBatch();
  return jobId;
}

test("a confirmed import becomes a journey with correct UTC instants", options, async () => {
  const jobId = await confirmImport([
    {
      kind: "segment",
      mode: "flight",
      originCity: "Istanbul",
      originCode: "IST",
      destinationCity: "Paris",
      destinationCode: "CDG",
      // Local wall times as printed on the ticket.
      departureLocal: "2026-10-18T09:15",
      arrivalLocal: "2026-10-18T12:05",
      carrier: "Turkish Airlines",
      serviceCode: "TK 1827",
      lowConfidenceFields: [],
    },
    {
      kind: "stay",
      mode: "stay",
      originCity: "Paris",
      originCode: "PNO",
      property: "Hôtel des Grands Boulevards",
      checkIn: "2026-10-18",
      checkOut: "2026-10-21",
      lowConfidenceFields: ["property"],
    },
  ]);

  const segment = await queryOne<{
    scheduled_departure: Date;
    scheduled_arrival: Date;
    departure_timezone: string;
    arrival_timezone: string;
    evidence: string;
  }>(
    `SELECT scheduled_departure, scheduled_arrival, departure_timezone, arrival_timezone, evidence
       FROM segments WHERE import_job_id = $1`,
    [jobId],
  );

  assert.ok(segment, "the segment was stored");
  // 09:15 in Istanbul (UTC+3) is 06:15Z; 12:05 in Paris (UTC+2 in October) is 10:05Z.
  assert.equal(segment.scheduled_departure.toISOString(), "2026-10-18T06:15:00.000Z");
  assert.equal(segment.scheduled_arrival.toISOString(), "2026-10-18T10:05:00.000Z");
  assert.equal(segment.departure_timezone, "Europe/Istanbul");
  assert.equal(segment.arrival_timezone, "Europe/Paris");
  // A parsed email can support a record; it cannot confirm it on the provider's behalf.
  assert.equal(segment.evidence, "document_supported");

  const stay = await queryOne<{ check_in: string; check_out: string; property: string }>(
    `SELECT check_in, check_out, property FROM stays WHERE import_job_id = $1`,
    [jobId],
  );
  assert.ok(stay);
  // Dates stay dates — no timezone was applied and none should have been.
  assert.equal(stay.check_in, "2026-10-18");
  assert.equal(stay.check_out, "2026-10-21");
});

test("field-level doubt survives into the archive", options, async () => {
  const jobId = await confirmImport([
    {
      kind: "segment",
      mode: "train",
      originCity: "Milan",
      originCode: "MXP",
      destinationCity: "Zurich",
      destinationCode: "ZRH",
      departureLocal: "2026-11-03T08:23",
      arrivalLocal: "2026-11-03T11:40",
      carrier: "Trenitalia / SBB",
      lowConfidenceFields: ["carrier", "arrival_local"],
    },
  ]);

  const segment = await queryOne<{ id: string }>(
    `SELECT id FROM segments WHERE import_job_id = $1`,
    [jobId],
  );
  const evidence = await query<{ field: string; confidence: number }>(
    `SELECT field, confidence FROM field_evidence
      WHERE entity_type = 'segment' AND entity_id = $1 ORDER BY field`,
    [segment!.id],
  );

  const byField = new Map(evidence.map((e) => [e.field, e.confidence]));
  assert.ok(byField.get("carrier")! < 0.5, "the flagged field stays flagged");
  assert.ok(byField.get("arrival_local")! < 0.5);
  assert.ok(byField.get("departure_local")! > 0.9, "an unflagged field stays confident");
});

test("redelivering a confirmed import does not create a second journey", options, async () => {
  const jobId = await confirmImport([
    {
      kind: "segment",
      mode: "flight",
      originCity: "Istanbul",
      originCode: "IST",
      destinationCity: "Barcelona",
      destinationCode: "BCN",
      departureLocal: "2026-11-14T10:20",
      arrivalLocal: "2026-11-14T13:55",
      lowConfidenceFields: [],
    },
  ]);

  // Put the same event back on the queue, exactly as an at-least-once delivery would.
  await query(
    `UPDATE outbox SET processed_at = NULL, next_attempt_at = now(), locked_until = NULL
      WHERE aggregate_id = $1 AND event_type = 'import.confirmed'`,
    [jobId],
  );
  await runBatch();

  const rows = await query<{ count: number }>(
    `SELECT count(*)::int AS count FROM segments WHERE import_job_id = $1`,
    [jobId],
  );
  assert.equal(rows[0]!.count, 1, "the once-only guard held");
});

test("one unusable record does not discard the rest of the itinerary", options, async () => {
  const jobId = await confirmImport([
    {
      kind: "segment",
      mode: "flight",
      originCity: "Istanbul",
      originCode: "IST",
      destinationCity: "Rome",
      destinationCode: "FCO",
      departureLocal: "2026-04-18T11:30",
      arrivalLocal: "2026-04-18T13:20",
      lowConfidenceFields: [],
    },
    {
      // No arrival time — unusable on its own, but the flight above is fine.
      kind: "segment",
      mode: "train",
      originCity: "Rome",
      destinationCity: "Milan",
      departureLocal: "2026-04-20T09:00",
      arrivalLocal: null,
      lowConfidenceFields: [],
    },
  ]);

  const stored = await query(`SELECT id FROM segments WHERE import_job_id = $1`, [jobId]);
  assert.equal(stored.length, 1, "the readable leg was kept");

  const job = await queryOne<{ error_code: string | null; error_detail: string | null }>(
    `SELECT error_code, error_detail FROM import_jobs WHERE id = $1`,
    [jobId],
  );
  assert.equal(job!.error_code, "partial_import", "and the user is told what was dropped");
  assert.match(job!.error_detail!, /arrival/i);
});

test("a city outside the gazetteer is stored unlocated, never at 0,0", options, async () => {
  const jobId = await confirmImport([
    {
      kind: "stay",
      mode: "stay",
      // Deliberately not a real place. The fixture used to be Sarajevo, which stopped
      // testing anything the day the gazetteer became a real dataset and started
      // resolving it — an invented name keeps the test honest however far the data grows.
      originCity: "Nowhere-on-Sea",
      property: "Hotel Central",
      checkIn: "2026-05-02",
      checkOut: "2026-05-05",
      lowConfidenceFields: [],
    },
  ]);

  const place = await queryOne<{ latitude: number | null; longitude: number | null; city: string }>(
    `SELECT p.latitude, p.longitude, p.city
       FROM stays s JOIN places p ON p.id = s.place_id
      WHERE s.import_job_id = $1`,
    [jobId],
  );
  assert.equal(place!.city, "Nowhere-on-Sea");
  assert.equal(place!.latitude, null, "unknown stays unknown");
  assert.equal(place!.longitude, null);
});

test("deriveTitle names the trip from where it set out to where it went", () => {
  assert.equal(
    deriveTitle([
      { kind: "segment", mode: "flight", originCity: "Istanbul", destinationCity: "Paris" },
      { kind: "segment", mode: "train", originCity: "Paris", destinationCity: "Amsterdam" },
      { kind: "segment", mode: "flight", originCity: "Amsterdam", destinationCity: "Istanbul" },
    ] as never),
    "Istanbul – Paris and Amsterdam",
    "the leg home is not a destination",
  );

  assert.equal(
    deriveTitle([
      { kind: "segment", mode: "flight", originCity: "Istanbul", destinationCity: "Lisbon" },
    ] as never),
    "Istanbul – Lisbon",
  );
  assert.equal(
    deriveTitle([{ kind: "stay", mode: "stay", destinationCity: "Lisbon" }] as never),
    "Lisbon",
    "a hotel on its own has no start",
  );
  assert.equal(deriveTitle([]), "Untitled journey");
});

// ---------------------------------------------------------------- quota refunds

/**
 * The rule in domain/quota.ts is that a unit is never spent on a system failure. It was
 * written as a comment and nothing enforced it: a real forwarded email failed extraction
 * because a key was missing, and the charge stood. These tests are the enforcement.
 */
test("a failed extraction gives the quota unit back", options, async () => {
  const period = "2026-09-01";
  await query(
    `INSERT INTO quota_usage (user_id, period_start, used) VALUES ($1, $2, 1)
     ON CONFLICT (user_id, period_start) DO UPDATE SET used = 1`,
    [userId, period],
  );
  const job = await queryOne<{ id: string }>(
    `INSERT INTO import_jobs (user_id, source, state, raw_text, idempotency_key,
                              quota_charged, quota_period)
     VALUES ($1, 'forwarded_email', 'received', 'anything', $2, true, $3)
     RETURNING id`,
    [userId, `refund-${Date.now()}`, period],
  );

  const { failAndRefundForTest } = await import("../src/queue/handlers.ts");
  await failAndRefundForTest(job!.id, "extraction blew up");

  const after = await queryOne<{ used: number }>(
    `SELECT used FROM quota_usage WHERE user_id = $1 AND period_start = $2`,
    [userId, period],
  );
  assert.equal(after!.used, 0, "the unit was not returned");

  const row = await queryOne<{ state: string; quota_charged: boolean; error_detail: string }>(
    `SELECT state, quota_charged, error_detail FROM import_jobs WHERE id = $1`,
    [job!.id],
  );
  assert.equal(row!.state, "failed");
  assert.equal(row!.quota_charged, false);
  assert.match(row!.error_detail, /blew up/);
});

test("a second failure does not refund twice", options, async () => {
  const period = "2026-08-01";
  await query(
    `INSERT INTO quota_usage (user_id, period_start, used) VALUES ($1, $2, 3)
     ON CONFLICT (user_id, period_start) DO UPDATE SET used = 3`,
    [userId, period],
  );
  const job = await queryOne<{ id: string }>(
    `INSERT INTO import_jobs (user_id, source, state, raw_text, idempotency_key,
                              quota_charged, quota_period)
     VALUES ($1, 'forwarded_email', 'received', 'anything', $2, true, $3)
     RETURNING id`,
    [userId, `refund-twice-${Date.now()}`, period],
  );

  const { failAndRefundForTest } = await import("../src/queue/handlers.ts");
  await failAndRefundForTest(job!.id, "first failure");
  await failAndRefundForTest(job!.id, "second failure");

  const after = await queryOne<{ used: number }>(
    `SELECT used FROM quota_usage WHERE user_id = $1 AND period_start = $2`,
    [userId, period],
  );
  assert.equal(after!.used, 2, "the retry refunded a second time");

  // The later message still lands, because it may say something the first did not.
  const row = await queryOne<{ error_detail: string }>(
    `SELECT error_detail FROM import_jobs WHERE id = $1`,
    [job!.id],
  );
  assert.match(row!.error_detail, /second failure/);
});

test("a job that was never charged is failed without touching the counter", options, async () => {
  const period = "2026-07-01";
  await query(
    `INSERT INTO quota_usage (user_id, period_start, used) VALUES ($1, $2, 5)
     ON CONFLICT (user_id, period_start) DO UPDATE SET used = 5`,
    [userId, period],
  );
  // Manual entry is free, so nothing was taken and nothing may be returned.
  const job = await queryOne<{ id: string }>(
    `INSERT INTO import_jobs (user_id, source, state, raw_text, idempotency_key,
                              quota_charged, quota_period)
     VALUES ($1, 'manual', 'received', 'anything', $2, false, NULL)
     RETURNING id`,
    [userId, `refund-free-${Date.now()}`],
  );

  const { failAndRefundForTest } = await import("../src/queue/handlers.ts");
  await failAndRefundForTest(job!.id, "failed anyway");

  const after = await queryOne<{ used: number }>(
    `SELECT used FROM quota_usage WHERE user_id = $1 AND period_start = $2`,
    [userId, period],
  );
  assert.equal(after!.used, 5, "a free import moved the counter");
});

// ---------------------------------------------------------------- one trip, many emails

test("a connecting leg joins the trip instead of starting a new one", options, async () => {
  // Exactly the shape this was asked for: fly Istanbul to Edinburgh, then take a bus on
  // to Glasgow. Two emails, two imports — one trip.
  await confirmImport([
    {
      kind: "segment", mode: "flight",
      originCity: "Istanbul", originCode: "IST",
      destinationCity: "Edinburgh", destinationCode: "EDI",
      departureLocal: "2026-09-27T07:15", arrivalLocal: "2026-09-27T09:45",
      lowConfidenceFields: [],
    },
  ]);

  const before = await query(
    `SELECT id FROM journeys WHERE owner_id = $1 AND deleted_at IS NULL`, [userId],
  );

  await confirmImport([
    {
      kind: "segment", mode: "bus",
      // deliberately the same day as the flight above
      originCity: "Edinburgh", originCode: "EDI",
      destinationCity: "Glasgow",
      departureLocal: "2026-09-27T14:00", arrivalLocal: "2026-09-27T15:20",
      lowConfidenceFields: [],
    },
  ]);

  const after = await query<{ id: string; title: string }>(
    `SELECT id, title FROM journeys WHERE owner_id = $1 AND deleted_at IS NULL`, [userId],
  );
  assert.equal(after.length, before.length, "no second trip was created");

  // Found by what it contains, not by set arithmetic: earlier tests leave their own
  // journeys behind, and "any journey present before and after" matches those too.
  const [trip] = await query<{ id: string; title: string }>(
    `SELECT DISTINCT j.id, j.title
       FROM journeys j
       JOIN segments s ON s.journey_id = j.id AND s.deleted_at IS NULL
       JOIN places d ON d.id = s.destination_id
      WHERE j.owner_id = $1 AND j.deleted_at IS NULL AND d.city = 'Glasgow'`,
    [userId],
  );
  assert.ok(trip, "the Glasgow leg landed somewhere");
  // The trip grew, so its name grew with it. "Edinburgh" no longer describes it.
  assert.ok(trip!.title.includes("Glasgow"), `title was "${trip!.title}"`);

  const legs = await query(
    `SELECT 1 FROM segments WHERE journey_id = $1 AND deleted_at IS NULL`, [trip!.id],
  );
  assert.equal(legs.length, 2, "both legs are on the one trip");
});

test("a separate trip to the same place stays separate", options, async () => {
  await confirmImport([
    {
      kind: "segment", mode: "flight",
      originCity: "Istanbul", originCode: "IST",
      destinationCity: "Edinburgh", destinationCode: "EDI",
      departureLocal: "2027-03-01T07:15", arrivalLocal: "2027-03-01T09:45",
      lowConfidenceFields: [],
    },
  ]);
  const before = await query(
    `SELECT id FROM journeys WHERE owner_id = $1 AND deleted_at IS NULL`, [userId],
  );

  // Two months later. Same route, different trip — merging these would be worse than
  // leaving them apart.
  await confirmImport([
    {
      kind: "segment", mode: "flight",
      originCity: "Istanbul", originCode: "IST",
      destinationCity: "Edinburgh", destinationCode: "EDI",
      departureLocal: "2027-05-01T07:15", arrivalLocal: "2027-05-01T09:45",
      lowConfidenceFields: [],
    },
  ]);

  const after = await query(
    `SELECT id FROM journeys WHERE owner_id = $1 AND deleted_at IS NULL`, [userId],
  );
  assert.equal(after.length, before.length + 1, "a trip two months later is its own trip");
});

test("a trip somebody named keeps its name when a leg joins it", options, async () => {
  // The bus to Glasgow renames "Edinburgh". It must not overwrite "Dad's 60th".
  await confirmImport([
    {
      kind: "segment", mode: "flight",
      originCity: "Istanbul", originCode: "IST",
      destinationCity: "Edinburgh", destinationCode: "EDI",
      departureLocal: "2027-08-14T07:15", arrivalLocal: "2027-08-14T09:45",
      lowConfidenceFields: [],
    },
  ], "Dad's 60th");
  await confirmImport([
    {
      kind: "segment", mode: "bus",
      originCity: "Edinburgh", originCode: "EDI",
      destinationCity: "Glasgow",
      departureLocal: "2027-08-14T14:00", arrivalLocal: "2027-08-14T15:20",
      lowConfidenceFields: [],
    },
  ]);

  const trips = await query<{ title: string; legs: number }>(
    `SELECT j.title, count(s.id)::int AS legs
       FROM journeys j
       JOIN segments s ON s.journey_id = j.id AND s.deleted_at IS NULL
      WHERE j.owner_id = $1 AND j.deleted_at IS NULL
        AND s.scheduled_departure >= '2027-08-14' AND s.scheduled_departure < '2027-08-15'
      GROUP BY j.id, j.title`,
    [userId],
  );
  assert.deepEqual(trips, [{ title: "Dad's 60th", legs: 2 }]);
});
