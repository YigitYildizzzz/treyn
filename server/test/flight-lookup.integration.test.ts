import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { materialise, type ConfirmedRecord } from "../src/ingest/pipeline.ts";
import { flightNumber, lookUpAircraft, lookUpFlight } from "../src/domain/flight-lookup.ts";

/**
 * A flight filled in from its number: the person's own flights first, then what at least
 * two other people's bookings agree on, and never anything that says who flew.
 *
 * No AeroDataBox key here, so nothing leaves the archive. Flight numbers are made up and
 * the trips are in 2032, so nothing else in the database answers for them.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };
const users: string[] = [];

async function traveller(leftOut = false): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address, left_out_of_counts) VALUES ($1, $2, $3) RETURNING id`,
    [`lookup-${crypto.randomUUID()}@treyn.app`, generateImportAddress(), leftOut],
  );
  users.push(row!.id);
  return row!.id;
}

const leg = (number: string, day: string, extra: Partial<ConfirmedRecord> = {}): ConfirmedRecord => ({
  kind: "segment", mode: "flight", originCity: "Istanbul", originCode: "IST",
  destinationCity: "Edinburgh", destinationCode: "EDI",
  departureLocal: `${day}T07:15`, arrivalLocal: `${day}T09:45`, carrier: "Turkish Airlines",
  serviceCode: number, ...extra,
});

async function files(userId: string, record: ConfirmedRecord, source: "manual" | "forwarded_email" = "forwarded_email") {
  await transaction((tx) => materialise(tx, { userId, importJobId: null, source, records: [record] }));
}

before(() => { delete process.env.AERODATABOX_KEY; });
after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1)`, [users]);
  await closePool();
});

test("a flight number is read however it was typed", () => {
  assert.equal(flightNumber("tk 1343"), "TK1343");
  assert.equal(flightNumber("U2-8231"), "U28231");
  assert.equal(flightNumber("Istanbul"), null);
});

test("somebody's own flight on that number fills the next one in", options, async () => {
  const me = await traveller();
  await files(me, leg("ZZ1901", "2032-03-02", { departureLocal: "2032-03-02T23:40", arrivalLocal: "2032-03-03T02:10" }), "manual");
  const answer = await lookUpFlight(me, "ZZ1901", "2032-04-20");
  assert.ok("flight" in answer);
  assert.equal(answer.flight.source, "yours");
  assert.equal(answer.flight.origin.code, "IST");
  assert.equal(answer.flight.departureLocal, "2032-04-20T23:40");
  assert.equal(answer.flight.arrivalLocal, "2032-04-21T02:10", "past midnight, the next day");
});

test("other people's bookings answer only when two of them agree", options, async () => {
  const first = await traveller();
  const asking = await traveller();
  await files(first, leg("ZZ1902", "2032-05-01"));
  assert.deepEqual(await lookUpFlight(asking, "ZZ1902", "2032-05-10"), { error: "not_found" });

  // Somebody who objected to being counted is not a second witness.
  await files(await traveller(true), leg("ZZ1902", "2032-05-03"));
  assert.deepEqual(await lookUpFlight(asking, "ZZ1902", "2032-05-10"), { error: "not_found" });

  // Nor is a leg somebody only typed in.
  await files(await traveller(), leg("ZZ1902", "2032-05-04"), "manual");
  assert.deepEqual(await lookUpFlight(asking, "ZZ1902", "2032-05-10"), { error: "not_found" });

  await files(await traveller(), leg("ZZ1902", "2032-05-05"));
  const answer = await lookUpFlight(asking, "ZZ1902", "2032-05-10");
  assert.ok("flight" in answer);
  assert.equal(answer.flight.source, "bookings");
  assert.deepEqual(answer.flight.destination, { city: "Edinburgh", code: "EDI", country: "United Kingdom" });
  assert.equal(answer.flight.departureLocal, "2032-05-10T07:15");
  assert.doesNotMatch(JSON.stringify(answer), /lookup-|@/, "nothing about who flew it");
});

test("an aircraft lists the person's own flights on it, and no one else's", options, async () => {
  const me = await traveller();
  const other = await traveller();
  await files(me, leg("ZZ1903", "2032-06-01", { aircraftRegistration: "TC-LTA" }));
  await files(other, leg("ZZ1904", "2032-06-02", { aircraftRegistration: "TC-LTA" }));
  const answer = await lookUpAircraft(me, "tc lta");
  assert.deepEqual(answer.yours.map((f) => [f.day, f.number, f.from, f.to]), [["2032-06-01", "ZZ1903", "Istanbul", "Edinburgh"]]);
  assert.equal(answer.details, null, "no AeroDataBox key, nothing asked of it");
});

test("AeroDataBox is asked once per flight and day, and not past the day's limit", options, async () => {
  const me = await traveller();
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    calls++;
    assert.match(String(url), /\/flights\/number\/ZZ1999\/2032-07-01\?dateLocalRole=Departure$/);
    return new Response(JSON.stringify([{
      number: "ZZ 1999", isCargo: false,
      departure: { airport: { iata: "LHR", municipalityName: "London" }, scheduledTime: { local: "2032-07-01 08:05+01:00" } },
      arrival: { airport: { iata: "IST", municipalityName: "Istanbul" }, scheduledTime: { local: "2032-07-01 14:10+03:00" } },
      airline: { name: "Test Air" }, aircraft: { reg: "TC-JJA", model: "Boeing 777" },
    }]), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  process.env.AERODATABOX_KEY = "test-key";
  try {
    const first = await lookUpFlight(me, "ZZ1999", "2032-07-01");
    assert.ok("flight" in first);
    assert.equal(first.flight.source, "aerodatabox");
    assert.deepEqual([first.flight.origin.city, first.flight.destination.city], ["London", "Istanbul"]);
    assert.equal(first.flight.departureLocal, "2032-07-01T08:05");
    assert.equal(first.flight.aircraft?.registration, "TC-JJA");
    await lookUpFlight(me, "ZZ1999", "2032-07-01");
    assert.equal(calls, 1, "the second answer is the kept one");

    await query(`INSERT INTO flight_lookups (user_id) SELECT $1 FROM generate_series(1, 25)`, [me]);
    assert.deepEqual(await lookUpFlight(me, "ZZ1998", "2032-07-01"), { error: "limit" });
    assert.equal(calls, 1, "past the limit, nothing is asked");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.AERODATABOX_KEY;
    await query(`DELETE FROM flight_data_cache WHERE key LIKE 'number:ZZ19%'`);
  }
});
