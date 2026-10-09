import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { materialise, type ConfirmedRecord } from "../src/ingest/pipeline.ts";
import { relocatePlaces } from "../scripts/relocate-places.ts";

/**
 * Repairing records filed before their airport was in the gazetteer.
 *
 * This reconstructs the exact state the first Edinburgh flight was left in — a place with
 * no coordinates and no zone, and an arrival instant computed as if the wall time were
 * UTC — and checks that the repair puts both right. The bug it covers was not visible as
 * an error anywhere: the archive showed a plausible time that happened to be three hours
 * wrong, which is the kind of thing only a test goes looking for.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

let userId: string;

before(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'relocate-test@treyn.app'`);
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, display_name, import_address)
     VALUES ('relocate-test@treyn.app', 'Relocate Test', $1) RETURNING id`,
    [generateImportAddress()],
  );
  userId = row!.id;
});

after(async () => {
  if (!hasDatabase) return;
  // The user cascades to its journeys and segments. The places are left as the repair
  // found them, which is the state they should be in anyway.
  await query(`DELETE FROM users WHERE email = 'relocate-test@treyn.app'`);
  // Places outlive the user that referenced them, so without this every run leaves another
  // Edinburgh behind — and one of those rows eventually holds the code a later run expects
  // to be free.
  await query(
    `DELETE FROM places p
      WHERE p.city IN ('Edinburgh', 'Edinburg', 'Inverness', 'Invernes')
        AND NOT EXISTS (SELECT 1 FROM segments s WHERE s.origin_id = p.id OR s.destination_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM stays st WHERE st.place_id = p.id)`,
  );
  await closePool();
});

/**
 * Force a place into a given state, keeping its identity.
 *
 * Upserted rather than deleted and recreated: places are shared by every segment that
 * ever touched them, and a test that deletes IST takes somebody else's flight with it.
 * `places_code_idx` is a partial unique index, so the conflict target has to carry its
 * predicate.
 */
async function place(
  code: string, city: string,
  coords: { lat: number; lon: number; tz: string; country: string } | null,
): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO places (city, code, country, latitude, longitude, timezone)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE
       SET city = EXCLUDED.city, country = EXCLUDED.country,
           latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
           timezone = EXCLUDED.timezone
     RETURNING id`,
    [city, code, coords?.country ?? null, coords?.lat ?? null, coords?.lon ?? null, coords?.tz ?? null],
  );
  return row!.id;
}

/** A place stored before the gazetteer knew it: named, but nowhere. */
const strandedPlace = (code: string, city: string) => place(code, city, null);

test("a place filed before the gazetteer knew it is located later", options, async () => {
  const edi = await strandedPlace("EDI", "Edinburg");

  const result = await relocatePlaces();
  assert.ok(result.places >= 1, "the stranded place was repaired");

  const place = await queryOne<{
    city: string; country: string | null;
    latitude: number | null; longitude: number | null; timezone: string | null;
  }>(`SELECT city, country, latitude, longitude, timezone FROM places WHERE id = $1`, [edi]);

  assert.equal(place!.timezone, "Europe/London");
  assert.equal(place!.country, "United Kingdom");
  assert.ok(place!.latitude !== null && place!.longitude !== null, "now has coordinates");
  // Without coordinates the atlas cannot draw the leg at all; this is the fix for the
  // missing line as much as for the missing zone.
  assert.ok(Math.abs(place!.latitude! - 55.95) < 0.5, "coordinates are Edinburgh's");
  // The ticket said "Edinburg". Now that we know the place, we know the spelling.
  assert.equal(place!.city, "Edinburgh");
});

test("an arrival computed under the wrong zone is recomputed", options, async () => {
  const ist = await place("IST", "Istanbul", {
    lat: 41.2749, lon: 28.7321, tz: "Europe/Istanbul", country: "Türkiye",
  });
  const edi = await strandedPlace("EDI", "Edinburg");

  const journey = await queryOne<{ id: string }>(
    `INSERT INTO journeys (owner_id, title) VALUES ($1, 'Edinburgh') RETURNING id`,
    [userId],
  );

  // Exactly what the importer wrote when the destination had no zone: the wall time
  // 09:45 stored as an instant of 09:45Z, three hours adrift from the 08:45Z it should be.
  const segment = await queryOne<{ id: string }>(
    `INSERT INTO segments (
       owner_id, journey_id, mode, origin_id, destination_id,
       scheduled_departure, scheduled_departure_local, departure_timezone,
       scheduled_arrival,   scheduled_arrival_local,   arrival_timezone,
       carrier, service_code)
     VALUES ($1, $2, 'flight', $3, $4,
             '2026-09-27T04:15:00Z', '2026-09-27T07:15', 'Europe/Istanbul',
             '2026-09-27T09:45:00Z', '2026-09-27T09:45', 'UTC',
             'Turkish Airlines', 'TK1343')
     RETURNING id`,
    [userId, journey!.id, ist, edi],
  );

  const result = await relocatePlaces();
  assert.ok(result.segments >= 1, "the leg was recomputed");

  const row = await queryOne<{ arrival: string; zone: string; local: string }>(
    `SELECT to_char(scheduled_arrival AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS arrival,
            arrival_timezone AS zone,
            to_char(scheduled_arrival_local, 'YYYY-MM-DD"T"HH24:MI') AS local
       FROM segments WHERE id = $1`,
    [segment!.id],
  );

  assert.equal(row!.zone, "Europe/London");
  // 09:45 British Summer Time is 08:45 UTC. Rendered anywhere in the world, the arrival
  // now reads as the ticket printed it.
  assert.equal(row!.arrival, "2026-09-27T08:45");
  // The wall time the document printed is untouched. It is the evidence the repair was
  // computed from, and overwriting it would make the next repair impossible.
  assert.equal(row!.local, "2026-09-27T09:45");

  // The departure was already correct and must be left exactly as it was: a repair that
  // touches rows it did not need to is a repair that can introduce the next bug.
  const departure = await queryOne<{ departure: string; zone: string }>(
    `SELECT to_char(scheduled_departure AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS departure,
            departure_timezone AS zone
       FROM segments WHERE id = $1`,
    [segment!.id],
  );
  assert.equal(departure!.departure, "2026-09-27T04:15");
  assert.equal(departure!.zone, "Europe/Istanbul");
});

test("a place with no code is identified from the draft that created it", options, async () => {
  // The state every record imported before the confirm path kept IATA codes is in: the
  // place carries only the name the document printed, and the document printed a typo.
  // "Edinburg" matches no city in any gazetteer, so without the draft this row is
  // unrepairable — and it is the row the first real flight in this archive left behind.
  const ist = await place("IST", "Istanbul", {
    lat: 41.2749, lon: 28.7321, tz: "Europe/Istanbul", country: "Türkiye",
  });
  // Inverness rather than Edinburgh, and freshly cleaned: the code write-back is skipped
  // when another row already holds that code, so a test that reuses an airport earlier
  // tests have left behind would assert the wrong branch.
  await query(`DELETE FROM places WHERE code = 'INV' OR city IN ('Invernes', 'Inverness')`);
  const nameless = await queryOne<{ id: string }>(
    `INSERT INTO places (city, code, country, latitude, longitude, timezone)
     VALUES ('Invernes', NULL, NULL, NULL, NULL, NULL) RETURNING id`,
  );

  const job = await queryOne<{ id: string }>(
    `INSERT INTO import_jobs (user_id, source, state, idempotency_key, draft)
     VALUES ($1, 'forwarded_email', 'confirmed', $2, $3) RETURNING id`,
    [
      userId,
      `relocate-${crypto.randomUUID()}`,
      JSON.stringify({
        records: [{
          kind: "segment", originCity: "Istanbul", originCode: "IST",
          destinationCity: "Invernes", destinationCode: "INV",
        }],
      }),
    ],
  );

  const journey = await queryOne<{ id: string }>(
    `INSERT INTO journeys (owner_id, title) VALUES ($1, 'Inverness') RETURNING id`,
    [userId],
  );
  await query(
    `INSERT INTO segments (
       owner_id, journey_id, import_job_id, mode, origin_id, destination_id,
       scheduled_departure, scheduled_departure_local, departure_timezone,
       scheduled_arrival,   scheduled_arrival_local,   arrival_timezone)
     VALUES ($1, $2, $3, 'flight', $4, $5,
             '2026-09-27T04:15:00Z', '2026-09-27T07:15', 'Europe/Istanbul',
             '2026-09-27T09:45:00Z', '2026-09-27T09:45', 'UTC')`,
    [userId, journey!.id, job!.id, ist, nameless!.id],
  );

  await relocatePlaces();
  // Asserted on this row, not on the global counter: other tests leave genuinely
  // unidentifiable places behind, and counting those as a failure here would make this
  // test depend on what ran before it.
  const repaired = await queryOne<{ city: string; code: string | null; timezone: string | null }>(
    `SELECT city, code, timezone FROM places WHERE id = $1`,
    [nameless!.id],
  );
  assert.equal(repaired!.timezone, "Europe/London");
  assert.equal(repaired!.city, "Inverness", "the typo is corrected too");
  assert.equal(repaired!.code, "INV", "the code recovered from the draft is kept");
});

async function file(records: ConfirmedRecord[]): Promise<string> {
  const filed = await transaction((tx) =>
    materialise(tx, { userId, importJobId: null, source: "forwarded_email", records }),
  );
  assert.deepEqual(filed.skipped, []);
  return filed.journeyId!;
}

async function titleOf(journeyId: string): Promise<string> {
  const row = await queryOne<{ title: string }>(`SELECT title FROM journeys WHERE id = $1`, [journeyId]);
  return row!.title;
}

test("a round trip keeps the name of where it went", options, async () => {
  // Istanbul to Rome, the train to Florence and back, then home. The repair once took the
  // alphabetically first departure city, Florence, for home, and every boot renamed this
  // "Istanbul and Rome": Istanbul as a destination, Florence gone.
  const trip = await file([
    {
      kind: "segment", mode: "flight",
      originCity: "Istanbul", originCode: "IST", destinationCity: "Rome", destinationCode: "FCO",
      departureLocal: "2025-08-07T09:00", arrivalLocal: "2025-08-07T10:35",
    },
    {
      kind: "segment", mode: "train", originCity: "Rome", destinationCity: "Florence",
      departureLocal: "2025-08-10T10:15", arrivalLocal: "2025-08-10T11:51",
    },
    {
      kind: "stay", mode: "stay", property: "Hotel Lungarno", destinationCity: "Florence",
      checkIn: "2025-08-10", checkOut: "2025-08-13",
    },
    {
      kind: "segment", mode: "train", originCity: "Florence", destinationCity: "Rome",
      departureLocal: "2025-08-13T09:10", arrivalLocal: "2025-08-13T10:46",
    },
    {
      kind: "segment", mode: "flight",
      originCity: "Rome", originCode: "FCO", destinationCity: "Istanbul", destinationCode: "IST",
      departureLocal: "2025-08-13T13:35", arrivalLocal: "2025-08-13T17:05",
    },
  ]);
  assert.equal(await titleOf(trip), "Istanbul – Rome and Florence");

  await relocatePlaces();
  assert.equal(await titleOf(trip), "Istanbul – Rome and Florence");
});

test("a trip of only a hotel keeps the hotel's city", options, async () => {
  // No leg to set out from, so nowhere is home: the city is where it went.
  const trip = await file([
    {
      kind: "stay", mode: "stay", property: "Hotel Avenida Palace", destinationCity: "Lisbon",
      checkIn: "2025-03-01", checkOut: "2025-03-04",
    },
  ]);

  await relocatePlaces();
  assert.equal(await titleOf(trip), "Lisbon");
});

test("running the repair again changes nothing", options, async () => {
  // It runs on every boot, so being a no-op once the work is done is not a nicety.
  const again = await relocatePlaces();
  assert.equal(again.places, 0);
  assert.equal(again.segments, 0);
  assert.equal(again.titles, 0);
});
