import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { deleteRecord, editSegment, editStay } from "../src/domain/record-edits.ts";

/**
 * Correcting a filed record.
 *
 * The rule worth testing hardest is not that an edit saves — it is what an edit does to a
 * record's provenance. An archive that keeps calling a record document-supported after
 * somebody changed where the flight landed is lying in the one place the product cannot
 * afford to.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

let userId: string;

before(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'edit-test@treyn.app'`);
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ('edit-test@treyn.app', $1) RETURNING id`,
    [generateImportAddress()],
  );
  userId = row!.id;
});

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'edit-test@treyn.app'`);
  await closePool();
});

async function place(code: string, city: string, tz: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO places (city, code, country, latitude, longitude, timezone)
     VALUES ($1, $2, 'Test', 0, 0, $3)
     ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE SET city = EXCLUDED.city
     RETURNING id`,
    [city, code, tz],
  );
  return row!.id;
}

async function journey(): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO journeys (owner_id, title) VALUES ($1, 'Test trip') RETURNING id`,
    [userId],
  );
  return row!.id;
}

/** A flight as the importer would have filed it from a forwarded confirmation. */
async function segment(journeyId: string): Promise<string> {
  const ist = await place("IST", "Istanbul", "Europe/Istanbul");
  const edi = await place("EDI", "Edinburgh", "Europe/London");
  const row = await queryOne<{ id: string }>(
    `INSERT INTO segments (
       owner_id, journey_id, mode, origin_id, destination_id,
       scheduled_departure, scheduled_departure_local, departure_timezone,
       scheduled_arrival,   scheduled_arrival_local,   arrival_timezone,
       carrier, service_code, evidence, source)
     VALUES ($1, $2, 'flight', $3, $4,
             '2026-09-27T04:15:00Z', '2026-09-27T07:15', 'Europe/Istanbul',
             '2026-09-27T08:45:00Z', '2026-09-27T09:45', 'Europe/London',
             'Turkish Airlnes', 'TK1343', 'document_supported', 'forwarded_email')
     RETURNING id`,
    [userId, journeyId, ist, edi],
  );
  return row!.id;
}

// ---------------------------------------------------------------- provenance

test("correcting a carrier's spelling keeps the record document-supported", options, async () => {
  const id = await segment(await journey());

  const result = await transaction((tx) =>
    editSegment(tx, userId, id, { carrier: "Turkish Airlines" }),
  );
  assert.equal(result.ok, true);

  const row = await queryOne<{ carrier: string; evidence: string }>(
    `SELECT carrier, evidence::text AS evidence FROM segments WHERE id = $1`, [id],
  );
  assert.equal(row!.carrier, "Turkish Airlines");
  // The boarding pass still says what it said. Fixing a typo in the airline's name does
  // not make the document stop supporting the flight.
  assert.equal(row!.evidence, "document_supported");
});

test("changing where the flight landed makes it self-reported", options, async () => {
  const id = await segment(await journey());

  const result = await transaction((tx) =>
    editSegment(tx, userId, id, { destinationCity: "London", destinationCode: "LHR" }),
  );
  assert.equal(result.ok, true);

  const row = await queryOne<{ evidence: string; city: string; zone: string }>(
    `SELECT s.evidence::text AS evidence, d.city, s.arrival_timezone AS zone
       FROM segments s JOIN places d ON d.id = s.destination_id WHERE s.id = $1`,
    [id],
  );
  assert.equal(row!.city, "London");
  // We can no longer show anybody where this came from, so we stop claiming we can.
  assert.equal(row!.evidence, "self_reported");
});

test("an edited field stops being one we were unsure about", options, async () => {
  const id = await segment(await journey());
  await query(
    `INSERT INTO field_evidence (entity_type, entity_id, field, source, confidence)
     VALUES ('segment', $1, 'arrival_local', 'forwarded_email', 0.4)`,
    [id],
  );

  await transaction((tx) => editSegment(tx, userId, id, { arrivalLocal: "2026-09-27T10:15" }));

  const row = await queryOne<{ confidence: number; source: string }>(
    `SELECT confidence, source::text AS source FROM field_evidence
      WHERE entity_type = 'segment' AND entity_id = $1 AND field = 'arrival_local'`,
    [id],
  );
  // The traveller is the authority on their own trip. A time they typed must never be
  // shown back to them in amber as something we doubted.
  assert.equal(Number(row!.confidence), 1);
  assert.equal(row!.source, "manual");
});

test("correcting the cabin class keeps the record document-supported", options, async () => {
  const id = await segment(await journey());

  const result = await transaction((tx) =>
    editSegment(tx, userId, id, {
      cabinClass: "business", fareBrand: "Business Flex", aircraftRegistration: "tc-lta",
    }),
  );
  assert.equal(result.ok, true);

  const row = await queryOne<{ cabin: string; brand: string; reg: string; evidence: string }>(
    `SELECT cabin_class::text AS cabin, fare_brand AS brand,
            aircraft_registration AS reg, evidence::text AS evidence
       FROM segments WHERE id = $1`, [id],
  );
  assert.equal(row!.cabin, "business");
  assert.equal(row!.brand, "Business Flex");
  // Airlines print TC-LTA, tc-lta and TCLTA for one aircraft. Stored one way so two
  // records of the same machine actually match.
  assert.equal(row!.reg, "TC-LTA");
  // The class describes the ticket, not the journey. Correcting it does not stop the
  // boarding pass supporting the flight.
  assert.equal(row!.evidence, "document_supported");
});

// ---------------------------------------------------------------- the audit trail

test("what the booking said is kept when a place is changed", options, async () => {
  const id = await segment(await journey());

  // The arrival moves with the destination: 09:45 in Tokyo would land five hours before
  // the flight left Istanbul, and the server refuses that — correctly. Somebody inventing
  // a trip would pick plausible times too, so the test does the same.
  const result = await transaction((tx) =>
    editSegment(tx, userId, id, {
      destinationCity: "Tokyo",
      destinationCode: "HND",
      arrivalLocal: "2026-09-27T23:45",
    }),
  );
  assert.equal(result.ok, true);

  const rows = await query<{ field: string; previous_value: string; new_value: string }>(
    `SELECT field, previous_value, new_value FROM record_amendments
      WHERE entity_type = 'segment' AND entity_id = $1 ORDER BY field`,
    [id],
  );

  const city = rows.find((r) => r.field === "destination_city");
  // Somebody can change where a flight went. They cannot make it look like the booking
  // said so — which is the difference between correcting a record and forging one.
  assert.equal(city?.previous_value, "Edinburgh");
  assert.equal(city?.new_value, "Tokyo");

  // Every changed field, not just the interesting one.
  const arrival = rows.find((r) => r.field === "arrival_local");
  assert.equal(arrival?.previous_value, "2026-09-27T09:45");
});

test("a flight cannot be moved somewhere it could not have reached", options, async () => {
  const id = await segment(await journey());

  // The same fake, without moving the clock: Tokyo is nine hours ahead, so the ticket's
  // 09:45 arrival would precede its own departure. The physics check catches it before
  // any question of evidence arises.
  const result = await transaction((tx) =>
    editSegment(tx, userId, id, { destinationCity: "Tokyo", destinationCode: "HND" }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "arrives_before_departure");
});

test("a record edited twice keeps both versions", options, async () => {
  const id = await segment(await journey());

  await transaction((tx) => editSegment(tx, userId, id, { carrier: "THY" }));
  await transaction((tx) => editSegment(tx, userId, id, { carrier: "Turkish Airlines" }));

  const rows = await query<{ previous_value: string; new_value: string }>(
    `SELECT previous_value, new_value FROM record_amendments
      WHERE entity_type = 'segment' AND entity_id = $1 AND field = 'carrier'
      ORDER BY changed_at`,
    [id],
  );
  // Appended, never replaced: the first thing the document said survives however many
  // times the record is corrected afterwards.
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.previous_value, "Turkish Airlnes");
  assert.equal(rows[1]!.new_value, "Turkish Airlines");
});

test("a refused edit leaves no trace", options, async () => {
  const id = await segment(await journey());

  await transaction((tx) => editSegment(tx, userId, id, { arrivalLocal: "2026-09-26T01:00" }));

  const rows = await query(
    `SELECT 1 FROM record_amendments WHERE entity_type = 'segment' AND entity_id = $1`,
    [id],
  );
  assert.equal(rows.length, 0, "an edit that did not happen is not an amendment");
});

// ---------------------------------------------------------------- times and zones

test("moving a flight to another city recomputes the arrival instant", options, async () => {
  const id = await segment(await journey());

  await transaction((tx) =>
    editSegment(tx, userId, id, { destinationCity: "Istanbul", destinationCode: "IST" }),
  );

  const row = await queryOne<{ arrival: string; zone: string }>(
    `SELECT to_char(scheduled_arrival AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS arrival,
            arrival_timezone AS zone
       FROM segments WHERE id = $1`,
    [id],
  );
  assert.equal(row!.zone, "Europe/Istanbul");
  // 09:45 was British time and is now Istanbul time: same wall clock on the ticket, three
  // hours earlier as an instant. Leaving the old instant would be the timezone bug again.
  assert.equal(row!.arrival, "2026-09-27T06:45");
});

test("a flight cannot be made to arrive before it departs", options, async () => {
  const id = await segment(await journey());

  const result = await transaction((tx) =>
    editSegment(tx, userId, id, { arrivalLocal: "2026-09-26T01:00" }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "arrives_before_departure");

  const row = await queryOne<{ arrival: string }>(
    `SELECT to_char(scheduled_arrival_local, 'YYYY-MM-DD"T"HH24:MI') AS arrival
       FROM segments WHERE id = $1`, [id],
  );
  assert.equal(row!.arrival, "2026-09-27T09:45", "the refused edit changed nothing");
});

test("an unchanged edit is a no-op rather than a downgrade", options, async () => {
  const id = await segment(await journey());

  const result = await transaction((tx) =>
    editSegment(tx, userId, id, { carrier: "Turkish Airlnes", serviceCode: "TK1343" }),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.ok === true && result.changed, []);

  const row = await queryOne<{ evidence: string }>(
    `SELECT evidence::text AS evidence FROM segments WHERE id = $1`, [id],
  );
  assert.equal(row!.evidence, "document_supported");
});

// ---------------------------------------------------------------- ownership

test("one account cannot edit another's records", options, async () => {
  const id = await segment(await journey());
  const other = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`intruder-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );

  const result = await transaction((tx) =>
    editSegment(tx, other!.id, id, { destinationCity: "Nowhere" }),
  );
  // Indistinguishable from a record that does not exist, on purpose: a different answer
  // would confirm that somebody else's record id is real.
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "not_found");

  await query(`DELETE FROM users WHERE id = $1`, [other!.id]);
});

// ---------------------------------------------------------------- deleting

test("a deleted record is hidden, not destroyed", options, async () => {
  const id = await segment(await journey());

  const result = await transaction((tx) => deleteRecord(tx, userId, "segment", id));
  assert.equal(result.ok, true);

  const visible = await queryOne(
    `SELECT 1 FROM segments WHERE id = $1 AND deleted_at IS NULL`, [id],
  );
  assert.equal(visible, null, "gone from the archive");

  const stored = await queryOne(`SELECT 1 FROM segments WHERE id = $1`, [id]);
  assert.notEqual(stored, null, "still recoverable");
});

test("removing the last record removes the journey with it", options, async () => {
  const journeyId = await journey();
  const id = await segment(journeyId);

  const result = await transaction((tx) => deleteRecord(tx, userId, "segment", id));
  assert.equal(result.journeyEmptied, true);

  const visible = await queryOne(
    `SELECT 1 FROM journeys WHERE id = $1 AND deleted_at IS NULL`, [journeyId],
  );
  assert.equal(visible, null, "an empty journey is not a trip");
});

test("removing one leg of a trip leaves the trip standing", options, async () => {
  const journeyId = await journey();
  const first = await segment(journeyId);
  const second = await segment(journeyId);

  const result = await transaction((tx) => deleteRecord(tx, userId, "segment", first));
  assert.equal(result.journeyEmptied, false);

  const visible = await queryOne(
    `SELECT 1 FROM journeys WHERE id = $1 AND deleted_at IS NULL`, [journeyId],
  );
  assert.notEqual(visible, null);
  assert.notEqual(await queryOne(`SELECT 1 FROM segments WHERE id = $1 AND deleted_at IS NULL`, [second]), null);
});

test("deleting twice is not an error", options, async () => {
  const id = await segment(await journey());
  await transaction((tx) => deleteRecord(tx, userId, "segment", id));
  const again = await transaction((tx) => deleteRecord(tx, userId, "segment", id));
  // The client may be retrying, and the outcome it asked for already holds.
  assert.equal(again.ok, false, "reported as nothing to do");
});

// ---------------------------------------------------------------- stays

test("a stay's dates can be corrected", options, async () => {
  const journeyId = await journey();
  const edi = await place("EDI", "Edinburgh", "Europe/London");
  const row = await queryOne<{ id: string }>(
    `INSERT INTO stays (owner_id, journey_id, property, place_id, check_in, check_out, evidence, source)
     VALUES ($1, $2, 'Hotel Test', $3, '2026-09-27', '2026-09-29', 'document_supported', 'forwarded_email')
     RETURNING id`,
    [userId, journeyId, edi],
  );

  const result = await transaction((tx) =>
    editStay(tx, userId, row!.id, { checkOut: "2026-09-30" }),
  );
  assert.equal(result.ok, true);

  const stay = await queryOne<{ check_out: string; evidence: string }>(
    `SELECT to_char(check_out, 'YYYY-MM-DD') AS check_out, evidence::text AS evidence
       FROM stays WHERE id = $1`, [row!.id],
  );
  assert.equal(stay!.check_out, "2026-09-30");
  assert.equal(stay!.evidence, "self_reported", "the booking no longer says this");
});

test("a stay cannot check out before it checks in", options, async () => {
  const journeyId = await journey();
  const edi = await place("EDI", "Edinburgh", "Europe/London");
  const row = await queryOne<{ id: string }>(
    `INSERT INTO stays (owner_id, journey_id, property, place_id, check_in, check_out, evidence, source)
     VALUES ($1, $2, 'Hotel Test', $3, '2026-09-27', '2026-09-29', 'self_reported', 'manual')
     RETURNING id`,
    [userId, journeyId, edi],
  );

  const result = await transaction((tx) =>
    editStay(tx, userId, row!.id, { checkOut: "2026-09-20" }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "checks_out_before_checking_in");
});
