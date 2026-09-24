import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { fillGap } from "../src/domain/gap-fill.ts";
import { analyseTimeline } from "../src/domain/gaps.ts";

/**
 * Answering the question the archive asked.
 *
 * The shape of this is the whole point: the two ends are already backed by documents, so
 * the only thing left to say is how you got between them. That is manual entry with the
 * guardrails in its form rather than bolted on afterwards.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

let userId: string;
let journeyId: string;
let edinburgh: string;
let glasgow: string;

before(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'gap-test@treyn.app'`);
  const user = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ('gap-test@treyn.app', $1) RETURNING id`,
    [generateImportAddress()],
  );
  userId = user!.id;

  const place = async (code: string, city: string, lat: number, lon: number) =>
    (await queryOne<{ id: string }>(
      `INSERT INTO places (city, code, country, latitude, longitude, timezone)
       VALUES ($1, $2, 'United Kingdom', $3, $4, 'Europe/London')
       ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE SET city = EXCLUDED.city
       RETURNING id`, [city, code, lat, lon]))!.id;

  const istanbul = await (async () =>
    (await queryOne<{ id: string }>(
      `INSERT INTO places (city, code, country, latitude, longitude, timezone)
       VALUES ('Istanbul', 'IST', 'Türkiye', 41.2749, 28.7321, 'Europe/Istanbul')
       ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE SET city = EXCLUDED.city
       RETURNING id`))!.id)();

  edinburgh = await place("EDI", "Edinburgh", 55.95, -3.37);
  glasgow = await place("GLA", "Glasgow", 55.87, -4.43);

  const journey = await queryOne<{ id: string }>(
    `INSERT INTO journeys (owner_id, title) VALUES ($1, 'Edinburgh') RETURNING id`,
    [userId],
  );
  journeyId = journey!.id;

  // Flew into Edinburgh...
  await query(
    `INSERT INTO segments (
       owner_id, journey_id, mode, origin_id, destination_id,
       scheduled_departure, scheduled_departure_local, departure_timezone,
       scheduled_arrival,   scheduled_arrival_local,   arrival_timezone, evidence, source)
     VALUES ($1, $2, 'flight', $3, $4,
             '2026-09-27T04:15:00Z', '2026-09-27T07:15', 'Europe/Istanbul',
             '2026-09-27T08:45:00Z', '2026-09-27T09:45', 'Europe/London',
             'document_supported', 'forwarded_email')`,
    [userId, journeyId, istanbul, edinburgh],
  );

  // ...and checked into a hotel in Glasgow. Nothing says how.
  await query(
    `INSERT INTO stays (owner_id, journey_id, property, place_id, check_in, check_out, evidence, source)
     VALUES ($1, $2, 'Hotel Glasgow', $3, '2026-09-27', '2026-09-29',
             'document_supported', 'forwarded_email')`,
    [userId, journeyId, glasgow],
  );
});

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'gap-test@treyn.app'`);
  await closePool();
});

/** The timeline as the gap analyser sees it. */
async function gaps() {
  const items = await query<Record<string, unknown>>(
    `SELECT s.id, 'segment' AS kind, s.mode::text AS mode,
            s.scheduled_departure AS starts_at, s.scheduled_arrival AS ends_at,
            o.id AS origin_id, o.city AS origin_city, o.code AS origin_code,
            o.latitude AS origin_lat, o.longitude AS origin_lon,
            d.id AS destination_id, d.city AS destination_city, d.code AS destination_code,
            d.latitude AS destination_lat, d.longitude AS destination_lon
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.journey_id = $1 AND s.deleted_at IS NULL
      UNION ALL
     SELECT st.id, 'stay', 'stay',
            st.check_in::timestamp AT TIME ZONE 'UTC',
            st.check_out::timestamp AT TIME ZONE 'UTC',
            p.id, p.city, p.code, p.latitude, p.longitude,
            p.id, p.city, p.code, p.latitude, p.longitude
       FROM stays st JOIN places p ON p.id = st.place_id
      WHERE st.journey_id = $1 AND st.deleted_at IS NULL`,
    [journeyId],
  );

  return analyseTimeline(
    items.map((row) => ({
      id: String(row.id),
      kind: row.kind as "segment" | "stay",
      mode: row.mode as never,
      origin: {
        id: String(row.origin_id), city: String(row.origin_city),
        code: row.origin_code as string | null,
        latitude: row.origin_lat as number | null, longitude: row.origin_lon as number | null,
      },
      destination: {
        id: String(row.destination_id), city: String(row.destination_city),
        code: row.destination_code as string | null,
        latitude: row.destination_lat as number | null,
        longitude: row.destination_lon as number | null,
      },
      startsAt: new Date(row.starts_at as string),
      endsAt: new Date(row.ends_at as string),
    })),
  ).gaps;
}

test("landing in one city and sleeping in another is a question", options, async () => {
  const found = await gaps();
  assert.equal(found.length, 1);
  assert.equal(found[0]!.from.city, "Edinburgh");
  assert.equal(found[0]!.to.city, "Glasgow");
  // Fifty miles in a few hours. A flight is not among the plausible answers.
  assert.ok(found[0]!.likelyModes.includes("train") || found[0]!.likelyModes.includes("bus"));
});

test("answering it records the leg as the traveller's own word", options, async () => {
  const [gap] = await gaps();
  const id = await transaction((tx) =>
    fillGap(tx, {
      ownerId: userId, journeyId, gap: gap!,
      mode: "bus", departureLocal: null, arrivalLocal: null, carrier: null,
    }),
  );

  const row = await queryOne<{ evidence: string; source: string; mode: string }>(
    `SELECT evidence::text AS evidence, source::text AS source, mode::text AS mode
       FROM segments WHERE id = $1`, [id],
  );
  assert.equal(row!.mode, "bus");
  // It is self-reported because it is. No document says this bus happened, so it earns
  // no status — the same rule as anything else typed in.
  assert.equal(row!.evidence, "self_reported");
  assert.equal(row!.source, "manual");
});

test("times nobody remembers are marked as ours, not theirs", options, async () => {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM segments WHERE journey_id = $1 AND source = 'manual'`, [journeyId],
  );
  const evidence = await query<{ field: string; confidence: string }>(
    `SELECT field, confidence FROM field_evidence
      WHERE entity_type = 'segment' AND entity_id = $1 ORDER BY field`,
    [row!.id],
  );

  const mode = evidence.find((e) => e.field === "mode");
  const departure = evidence.find((e) => e.field === "departure_local");

  // "I took the bus" is something they know. "It left at 10:47" is something we filled in
  // from the window, and it has to be visibly weaker — otherwise a derived timestamp is
  // indistinguishable from one they actually gave us.
  assert.equal(Number(mode!.confidence), 1);
  assert.ok(Number(departure!.confidence) < 0.5, "a derived time is flagged");
});

test("the question closes once it is answered", options, async () => {
  assert.deepEqual(await gaps(), [], "no hole left to fill");
});
