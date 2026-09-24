import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import {
  clearPayment, loadPayments, rateOn, setPayment, valuePayment,
} from "../src/domain/payments.ts";
import { fromMinor, toMinor } from "../src/domain/money.ts";

/**
 * What a trip cost, priced against real rates.
 *
 * Runs the scenario the feature was asked for, end to end: a lira fare bought in January
 * for a flight in September, shown in euro as it was then and as it is now.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

let userId: string;
let segmentId: string;

before(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'pay-test@treyn.app'`);
  const user = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ('pay-test@treyn.app', $1) RETURNING id`,
    [generateImportAddress()],
  );
  userId = user!.id;

  const mk = async (code: string, city: string, tz: string) =>
    (await queryOne<{ id: string }>(
      `INSERT INTO places (city, code, country, latitude, longitude, timezone)
       VALUES ($1, $2, 'Test', 0, 0, $3)
       ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE SET city = EXCLUDED.city
       RETURNING id`, [city, code, tz]))!.id;

  const ist = await mk("IST", "Istanbul", "Europe/Istanbul");
  const edi = await mk("EDI", "Edinburgh", "Europe/London");
  const journey = await queryOne<{ id: string }>(
    `INSERT INTO journeys (owner_id, title) VALUES ($1, 'Test') RETURNING id`, [userId],
  );
  const segment = await queryOne<{ id: string }>(
    `INSERT INTO segments (
       owner_id, journey_id, mode, origin_id, destination_id,
       scheduled_departure, scheduled_departure_local, departure_timezone,
       scheduled_arrival,   scheduled_arrival_local,   arrival_timezone, evidence, source)
     VALUES ($1, $2, 'flight', $3, $4,
             '2025-09-05T04:15:00Z', '2025-09-05T07:15', 'Europe/Istanbul',
             '2025-09-05T08:45:00Z', '2025-09-05T09:45', 'Europe/London',
             'document_supported', 'forwarded_email')
     RETURNING id`,
    [userId, journey!.id, ist, edi],
  );
  segmentId = segment!.id;
});

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'pay-test@treyn.app'`);
  await closePool();
});

// ---------------------------------------------------------------- rates

test("a rate is found for the day it was published", options, async () => {
  const rate = await rateOn("TRY", "2025-01-02");
  assert.ok(rate, "the ECB published on 2 January 2025");
  assert.equal(rate!.approximate, false);
  assert.ok(rate!.rate > 30 && rate!.rate < 50, `implausible lira rate: ${rate!.rate}`);
});

test("a weekend purchase uses the last rate before it, and says so", options, async () => {
  // 4 January 2025 was a Saturday. The ECB does not fix at weekends, so the honest answer
  // is Friday's rate labelled as Friday's — not a Saturday fixing that never happened.
  const rate = await rateOn("TRY", "2025-01-04");
  assert.ok(rate);
  assert.equal(rate!.day, "2025-01-03");
  assert.equal(rate!.approximate, true);
});

test("the euro needs no table", options, async () => {
  const rate = await rateOn("EUR", "2025-01-02");
  assert.equal(rate!.rate, 1);
});

test("a currency the ECB does not publish has no rate rather than a wrong one", options, async () => {
  assert.equal(await rateOn("XYZ", "2025-01-02"), null);
});

// ---------------------------------------------------------------- the scenario

test("a lira fare is priced as it was then and as it is now", options, async () => {
  const saved = await transaction((tx) =>
    setPayment(tx, userId, "segment", segmentId, {
      amountMinor: toMinor(10000, "TRY"),
      currency: "TRY",
      paidOn: "2025-01-02",
    }),
  );
  assert.equal(saved.ok, true);

  const payment = (await loadPayments(userId)).get(segmentId);
  assert.ok(payment);
  const valued = await valuePayment(payment!, ["EUR", "USD", "JPY"]);

  const thenEur = valued.then.find((c) => c.currency === "EUR");
  const nowEur = valued.now.find((c) => c.currency === "EUR");
  assert.ok(thenEur && nowEur);

  // The exact figures move with the data; what must hold is the shape of the answer.
  assert.equal(thenEur!.asOf, "2025-01-02", "priced on the day it was paid");
  assert.ok(fromMinor(thenEur!.amountMinor, "EUR") > 200);

  // The whole reason both halves exist: a lira amount is worth less euro now than it was
  // in January 2025. If this ever stops holding, the feature still works — but the test
  // says plainly which way round the world was when it was written.
  assert.ok(
    nowEur!.amountMinor < thenEur!.amountMinor,
    `then ${thenEur!.amountMinor}, now ${nowEur!.amountMinor}`,
  );

  // Yen has no subunit, so a conversion into it must be whole yen.
  const yen = valued.then.find((c) => c.currency === "JPY");
  assert.ok(yen && Number.isInteger(yen.amountMinor));
});

test("the currency it was paid in is not offered as a conversion of itself", options, async () => {
  const payment = (await loadPayments(userId)).get(segmentId);
  const valued = await valuePayment(payment!, ["TRY", "EUR"]);
  assert.equal(valued.then.find((c) => c.currency === "TRY"), undefined);
});

// ---------------------------------------------------------------- miles

test("an award ticket records miles and is never valued in money", options, async () => {
  const saved = await transaction((tx) =>
    setPayment(tx, userId, "segment", segmentId, {
      miles: 45000,
      milesProgram: "Miles&Smiles",
    }),
  );
  assert.equal(saved.ok, true);

  const payment = (await loadPayments(userId)).get(segmentId);
  assert.equal(payment!.miles, 45000);
  assert.equal(payment!.amountMinor, null);

  const valued = await valuePayment(payment!, ["EUR"]);
  // There is no true answer to "what is a mile worth". Inventing one would be exactly the
  // plausible fiction this product refuses everywhere else.
  assert.deepEqual(valued.then, []);
  assert.deepEqual(valued.now, []);
});

test("today is accepted from any timezone", options, async () => {
  // At one in the morning in Istanbul it is still yesterday in UTC; in Auckland it has
  // been tomorrow for hours. A traveller's own "today" must not be refused because the
  // server's clock is somewhere else — this failed in the simulator at 00:56 local.
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const result = await transaction((tx) =>
    setPayment(tx, userId, "segment", segmentId, {
      amountMinor: 100_00, currency: "TRY", paidOn: tomorrow,
    }),
  );
  assert.equal(result.ok, true);
});

test("nobody paid for anything next week", options, async () => {
  const tomorrow = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const result = await transaction((tx) =>
    setPayment(tx, userId, "segment", segmentId, {
      amountMinor: 100_00, currency: "TRY", paidOn: tomorrow,
    }),
  );
  // A future date has no published rate, so the conversion would quietly use today's and
  // present it as what the purchase was worth — the exact error this feature exists to
  // avoid. Refused rather than approximated.
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "paid_in_the_future");
});

test("a payment of nothing is refused", options, async () => {
  const result = await transaction((tx) =>
    setPayment(tx, userId, "segment", segmentId, { note: "no idea what this cost" }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "nothing_to_record");
});

test("setting a price twice replaces it rather than charging twice", options, async () => {
  await transaction((tx) =>
    setPayment(tx, userId, "segment", segmentId, {
      amountMinor: toMinor(10000, "TRY"), currency: "TRY", paidOn: "2025-01-02",
    }),
  );
  await transaction((tx) =>
    setPayment(tx, userId, "segment", segmentId, {
      amountMinor: toMinor(12000, "TRY"), currency: "TRY", paidOn: "2025-01-02",
    }),
  );

  const rows = await query(
    `SELECT 1 FROM payment_allocations WHERE entity_type = 'segment' AND entity_id = $1`,
    [segmentId],
  );
  assert.equal(rows.length, 1, "one record, one price");
  assert.equal((await loadPayments(userId)).get(segmentId)!.amountMinor, 1_200_000);
});

test("one account cannot price another's record", options, async () => {
  const other = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`pay-intruder-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );
  const result = await transaction((tx) =>
    setPayment(tx, other!.id, "segment", segmentId, {
      amountMinor: 100, currency: "EUR", paidOn: "2025-01-02",
    }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "not_found");
  await query(`DELETE FROM users WHERE id = $1`, [other!.id]);
});

test("a price can be removed", options, async () => {
  await transaction((tx) => clearPayment(tx, userId, "segment", segmentId));
  assert.equal((await loadPayments(userId)).get(segmentId), undefined);
});
