import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { spendByJourney, spendForYear } from "../src/domain/spending.ts";
import { spending } from "../src/routes/spending.ts";
import { issueSessionToken } from "../src/lib/crypto.ts";
import { fromMinor, toMinor } from "../src/domain/money.ts";

/**
 * Adding travel up.
 *
 * The failures worth testing are the quiet ones: a return ticket counted twice, a year's
 * spend in mixed currencies summed as if they were one, a per-kilometre figure diluted by
 * trips that had no price. Each produces a number that looks entirely reasonable.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

let userId: string;
let journeyId: string;
let outbound: string;
let inbound: string;

before(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'spend-test@treyn.app'`);
  userId = (await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ('spend-test@treyn.app', $1) RETURNING id`,
    [generateImportAddress()],
  ))!.id;

  const place = async (code: string, city: string, country: string, lat: number, lon: number, tz: string) =>
    (await queryOne<{ id: string }>(
      `INSERT INTO places (city, code, country, latitude, longitude, timezone)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE
         SET city = EXCLUDED.city, country = EXCLUDED.country,
             latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
             timezone = EXCLUDED.timezone
       RETURNING id`, [city, code, country, lat, lon, tz]))!.id;

  const ist = await place("IST", "Istanbul", "Türkiye", 41.2749, 28.7321, "Europe/Istanbul");
  const edi = await place("EDI", "Edinburgh", "United Kingdom", 55.9501, -3.3723, "Europe/London");

  journeyId = (await queryOne<{ id: string }>(
    `INSERT INTO journeys (owner_id, title) VALUES ($1, 'Edinburgh') RETURNING id`, [userId],
  ))!.id;

  const leg = async (from: string, to: string, depart: string, arrive: string) =>
    (await queryOne<{ id: string }>(
      `INSERT INTO segments (
         owner_id, journey_id, mode, origin_id, destination_id,
         scheduled_departure, scheduled_departure_local, departure_timezone,
         scheduled_arrival,   scheduled_arrival_local,   arrival_timezone, evidence, source)
       VALUES ($1, $2, 'flight', $3, $4, $5::timestamptz, $6, 'UTC', $7::timestamptz, $8, 'UTC',
               'document_supported', 'forwarded_email')
       RETURNING id`,
      [userId, journeyId, from, to, depart, depart.slice(0, 16), arrive, arrive.slice(0, 16)],
    ))!.id;

  outbound = await leg(ist, edi, "2025-09-05T04:15:00Z", "2025-09-05T08:45:00Z");
  inbound = await leg(edi, ist, "2025-09-12T10:00:00Z", "2025-09-12T16:00:00Z");

  // One charge for the return ticket, covering both flights — exactly how an airline
  // bills it and exactly the case that double-counts if anything sums by record.
  const payment = (await queryOne<{ id: string }>(
    `INSERT INTO payments (owner_id, amount_minor, currency, paid_on)
     VALUES ($1, $2, 'TRY', '2025-01-02') RETURNING id`,
    [userId, toMinor(10000, "TRY")],
  ))!.id;
  await query(
    `INSERT INTO payment_allocations (payment_id, entity_type, entity_id)
     VALUES ($1, 'segment', $2), ($1, 'segment', $3)`,
    [payment, outbound, inbound],
  );
});

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'spend-test@treyn.app'`);
  await closePool();
});

test("a return ticket is counted once, not once per flight", options, async () => {
  const trips = await spendByJourney(userId, "TRY");
  const trip = trips.get(journeyId);
  assert.ok(trip);
  // 10.000 ₺, not 20.000 ₺. Two records, one charge.
  assert.equal(fromMinor(trip!.then!.amountMinor, "TRY"), 10000);
});

test("a trip total converts at the day it was paid", options, async () => {
  const trip = (await spendByJourney(userId, "EUR")).get(journeyId);
  const euros = fromMinor(trip!.then!.amountMinor, "EUR");
  // 2 January 2025, when the lira was around 36.5 to the euro.
  assert.ok(euros > 250 && euros < 300, `implausible: €${euros}`);
  // And it is worth less now, which is the whole reason both halves exist.
  assert.ok(trip!.now!.amountMinor < trip!.then!.amountMinor);
});

test("a year adds up its trips", options, async () => {
  const year = await spendForYear(userId, 2025, "TRY");
  assert.equal(fromMinor(year.then.amountMinor, "TRY"), 10000);
  assert.equal(year.trips.length, 1);
});

test("spend is attributed to where the trip went, not where it started", options, async () => {
  const year = await spendForYear(userId, 2025, "TRY");
  // A return trip out of Istanbul was a trip to the United Kingdom.
  assert.equal(year.byCountry.length, 1);
  assert.equal(year.byCountry[0]!.country, "United Kingdom");
});

test("per kilometre is over priced distance, and the distance is real", options, async () => {
  const year = await spendForYear(userId, 2025, "EUR");
  // Istanbul to Edinburgh is about 2,900 km great-circle; there and back is twice that.
  assert.ok(year.pricedKm > 5000 && year.pricedKm < 6500, `${year.pricedKm} km`);
  assert.ok(year.perKm, "priced distance produces a rate");
});

test("a year with no travel is empty rather than an error", options, async () => {
  const year = await spendForYear(userId, 2019, "EUR");
  assert.equal(year.then.amountMinor, 0);
  assert.equal(year.trips.length, 0);
  assert.equal(year.perKm, null, "no distance, no rate — never a division by zero");
});

test("miles are summed apart from money", options, async () => {
  const payment = (await queryOne<{ id: string }>(
    `INSERT INTO payments (owner_id, miles, miles_program) VALUES ($1, 45000, 'Miles&Smiles')
     RETURNING id`,
    [userId],
  ))!.id;
  await query(
    `INSERT INTO payment_allocations (payment_id, entity_type, entity_id) VALUES ($1, 'segment', $2)`,
    [payment, inbound],
  );

  const year = await spendForYear(userId, 2025, "TRY");
  assert.deepEqual(year.miles, [{ program: "Miles&Smiles", miles: 45000 }]);
  // The money total did not move. A mile has no honest exchange rate.
  assert.equal(fromMinor(year.then.amountMinor, "TRY"), 10000);
});

// ---------------------------------------------------------------- the plan boundary

/** A signed-in request, through the real route and the real auth middleware. */
async function ask(path: string, plan: "member" | "plus"): Promise<Response> {
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + interval '1 hour')`,
    [userId, hash],
  );
  await query(`DELETE FROM entitlements WHERE user_id = $1`, [userId]);
  if (plan === "plus") {
    const id = `spend-test-${crypto.randomUUID()}`;
    await query(
      `INSERT INTO entitlements
         (user_id, store, product_id, state, valid_until, transaction_id, original_transaction_id)
       VALUES ($1, 'apple', 'plus_yearly', 'active', now() + interval '1 year', $2, $2)`,
      [userId, id],
    );
  }
  return spending.request(path, { headers: { authorization: `Bearer ${token}` } });
}

test("a free account is offered the plan, not shown an error", options, async () => {
  const response = await ask("/2025?currency=TRY", "member");
  // 402 with a name the app recognises. This is the revenue boundary: it has to hold,
  // and it has to fail in a way the app turns into an offer rather than a broken screen.
  assert.equal(response.status, 402);
  assert.deepEqual(await response.json(), { error: "plus_required" });
});

test("a Plus account sees its year", options, async () => {
  const response = await ask("/2025?currency=TRY", "plus");
  assert.equal(response.status, 200);
  const body = await response.json() as { then: { amountMinor: number } };
  assert.ok(body.then.amountMinor > 0);
});

test("a nonsense year or currency is refused before anything is added up", options, async () => {
  assert.equal((await ask("/1066?currency=TRY", "plus")).status, 400);
  assert.equal((await ask("/2025?currency=LIRA", "plus")).status, 400);
});
