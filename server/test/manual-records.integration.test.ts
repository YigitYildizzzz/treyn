import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, emit, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { runBatch } from "../src/queue/worker.ts";
import { records } from "../src/routes/records.ts";

/**
 * Records typed in by hand, and what happens when their booking turns up.
 *
 * Manual entry makes two promises. It earns nothing — a typed-in trip is the person's
 * word — and it is not a dead end: forward the ticket later and the same record stands on
 * the document, rather than a second copy appearing beside it. The second promise needs
 * the pipeline to recognise a record it already holds, which it did not: the same booking
 * forwarded twice also came out as two legs and two payments.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const users: string[] = [];

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
  await closePool();
});

async function newUser(): Promise<{ id: string; token: string }> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`manual-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );
  users.push(row!.id);
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [row!.id, hash],
  );
  return { id: row!.id, token };
}

async function typeIn(token: string, body: unknown) {
  const response = await records.request("/", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, string> };
}

/** A forwarded booking, confirmed, through the real worker. */
async function forward(userId: string, recordsIn: unknown[], total?: object): Promise<void> {
  const job = await queryOne<{ id: string }>(
    `INSERT INTO import_jobs (user_id, source, state, idempotency_key)
     VALUES ($1, 'forwarded_email', 'confirmed', $2) RETURNING id`,
    [userId, `manual-test-${crypto.randomUUID()}`],
  );
  await transaction((tx) =>
    emit(tx, {
      aggregateId: job!.id,
      type: "import.confirmed",
      payload: { userId, records: recordsIn, journeyTitle: null, total: total ?? null },
    }),
  );
  // Until the queue is empty, not one batch: events other tests left behind can fill a
  // batch and leave this booking unread when the assertions run.
  while ((await runBatch()) > 0) { /* drain */ }
}

const typedFlight = {
  kind: "segment",
  mode: "flight",
  origin: { city: "Istanbul", code: "IST" },
  destination: { city: "Edinburgh", code: "EDI" },
  departureLocal: "2026-11-02T08:00",
  arrivalLocal: "2026-11-02T10:30",
};

const bookedFlight = {
  kind: "segment",
  mode: "flight",
  originCity: "Istanbul",
  originCode: "IST",
  destinationCity: "Edinburgh",
  destinationCode: "EDI",
  departureLocal: "2026-11-02T07:15",
  arrivalLocal: "2026-11-02T09:45",
  carrier: "Turkish Airlines",
  serviceCode: "TK1343",
};

async function legs(userId: string) {
  return query<{ id: string; evidence: string; source: string; service_code: string | null; departure: string }>(
    `SELECT id, evidence, source, service_code, to_char(scheduled_departure_local, 'YYYY-MM-DD"T"HH24:MI') AS departure
       FROM segments WHERE owner_id = $1 AND deleted_at IS NULL ORDER BY scheduled_departure`,
    [userId],
  );
}

// ---------------------------------------------------------------- typing in

test("a leg typed in by hand is filed as the person's word, in a journey", options, async () => {
  const user = await newUser();
  const { status, body } = await typeIn(user.token, typedFlight);

  assert.equal(status, 201);
  assert.equal(body.outcome, "created");
  assert.ok(body.journeyId);
  const [leg] = await legs(user.id);
  assert.equal(leg?.evidence, "self_reported", "earns no status");
  assert.equal(leg?.source, "manual");
});

test("typing in a leg the archive already has says so instead of copying it", options, async () => {
  const user = await newUser();
  const first = await typeIn(user.token, typedFlight);
  const again = await typeIn(user.token, typedFlight);

  assert.equal(again.status, 200);
  assert.equal(again.body.outcome, "already_in_archive");
  assert.equal(again.body.journeyId, first.body.journeyId);
  assert.equal((await legs(user.id)).length, 1);
  const journeys = await query(`SELECT id FROM journeys WHERE owner_id = $1 AND deleted_at IS NULL`, [user.id]);
  assert.equal(journeys.length, 1, "no empty trip left behind");
});

test("a leg at the same hours as another is refused, naming the other, and nothing is filed", options, async () => {
  const user = await newUser();
  assert.equal((await typeIn(user.token, typedFlight)).status, 201);

  const paris = {
    ...typedFlight,
    destination: { city: "Paris", code: "CDG" },
    departureLocal: "2026-11-02T08:30",
    arrivalLocal: "2026-11-02T11:00",
  };
  const response = await records.request("/", {
    method: "POST",
    headers: { authorization: `Bearer ${user.token}`, "content-type": "application/json" },
    body: JSON.stringify(paris),
  });
  assert.equal(response.status, 422);
  const body = (await response.json()) as {
    error: string;
    conflict: { originCity: string; destinationCity: string; departureLocal: string };
  };
  assert.equal(body.error, "overlaps");
  assert.equal(body.conflict.destinationCity, "Edinburgh");
  assert.equal(body.conflict.departureLocal, "2026-11-02T08:00");

  assert.equal((await legs(user.id)).length, 1, "the refused leg is not filed");
  const journeys = await query(`SELECT id FROM journeys WHERE owner_id = $1 AND deleted_at IS NULL`, [user.id]);
  assert.equal(journeys.length, 1, "no empty trip left behind");
});

test("leaving the minute the last leg lands is a connection, not an overlap", options, async () => {
  const user = await newUser();
  assert.equal((await typeIn(user.token, typedFlight)).status, 201);
  // Lands in Edinburgh at 10:30; the train south leaves at 10:30.
  const onward = {
    kind: "segment",
    mode: "train",
    origin: { city: "Edinburgh" },
    destination: { city: "London" },
    departureLocal: "2026-11-02T10:30",
    arrivalLocal: "2026-11-02T15:00",
  };
  assert.equal((await typeIn(user.token, onward)).status, 201);
});

test("moving a leg on top of another is refused", options, async () => {
  const user = await newUser();
  await typeIn(user.token, typedFlight);
  const later = await typeIn(user.token, {
    ...typedFlight,
    origin: { city: "Edinburgh", code: "EDI" },
    destination: { city: "Istanbul", code: "IST" },
    departureLocal: "2026-11-09T11:00",
    arrivalLocal: "2026-11-09T17:30",
  });
  assert.equal(later.status, 201);

  const response = await records.request(`/segments/${later.body.recordId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${user.token}`, "content-type": "application/json" },
    body: JSON.stringify({ departureLocal: "2026-11-02T09:00", arrivalLocal: "2026-11-02T15:30" }),
  });
  assert.equal(response.status, 422);
  assert.equal(((await response.json()) as { error: string }).error, "overlaps");
  const kept = (await legs(user.id)).map((leg) => leg.departure);
  assert.deepEqual(kept, ["2026-11-02T08:00", "2026-11-09T11:00"], "the edit is not kept");
});

test("a stay typed in by hand, and nonsense refused with a reason", options, async () => {
  const user = await newUser();
  const stay = await typeIn(user.token, {
    kind: "stay", property: "Hilton", place: { city: "Edinburgh" }, checkIn: "2026-11-02", checkOut: "2026-11-05",
  });
  assert.equal(stay.status, 201);

  // 08:00 in Istanbul is 05:00 UTC; landing at 04:00 in Edinburgh (UTC in November) is before it.
  const backwards = await typeIn(user.token, { ...typedFlight, arrivalLocal: "2026-11-02T04:00" });
  assert.equal(backwards.status, 422);
  assert.equal(backwards.body.error, "arrives_before_departure");

  const ancient = await typeIn(user.token, { ...typedFlight, departureLocal: "1890-01-01T08:00", arrivalLocal: "1890-01-01T10:00" });
  assert.equal(ancient.body.error, "implausible_date");
});

// ---------------------------------------------------------------- the booking turns up

test("forwarding the booking later upgrades the typed-in leg instead of adding one", options, async () => {
  const user = await newUser();
  await typeIn(user.token, typedFlight);
  await forward(user.id, [bookedFlight]);

  const all = await legs(user.id);
  assert.equal(all.length, 1, "one leg, not two");
  assert.equal(all[0]?.evidence, "document_supported", "it now stands on the document");
  assert.equal(all[0]?.service_code, "TK1343");
  assert.equal(all[0]?.departure, "2026-11-02T07:15", "the booking's time replaces the remembered one");
});

test("the same booking forwarded twice is one leg and one payment", options, async () => {
  const user = await newUser();
  const total = { amountMinor: 1000000, currency: "TRY", paidOn: "2026-09-01" };
  await forward(user.id, [bookedFlight], total);
  await forward(user.id, [bookedFlight], total);

  assert.equal((await legs(user.id)).length, 1);
  const payments = await query(`SELECT id FROM payments WHERE owner_id = $1`, [user.id]);
  assert.equal(payments.length, 1, "counted once in every sum");
});

test("a price typed in by hand stands when its booking arrives with a total", options, async () => {
  const user = await newUser();
  await typeIn(user.token, typedFlight);
  const [leg] = await legs(user.id);
  await query(
    `WITH p AS (INSERT INTO payments (owner_id, amount_minor, currency, paid_on)
                VALUES ($1, 800000, 'TRY', '2026-08-20') RETURNING id)
     INSERT INTO payment_allocations (payment_id, entity_type, entity_id)
     SELECT id, 'segment', $2 FROM p`,
    [user.id, leg!.id],
  );

  await forward(user.id, [bookedFlight], { amountMinor: 1000000, currency: "TRY", paidOn: "2026-09-01" });

  const allocations = await query<{ amount_minor: string }>(
    `SELECT p.amount_minor FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
      WHERE a.entity_type = 'segment' AND a.entity_id = $1`,
    [leg!.id],
  );
  assert.equal(allocations.length, 1, "one price on the leg");
  assert.equal(Number(allocations[0]!.amount_minor), 800000, "the person's own figure");
  assert.equal((await legs(user.id)).length, 1, "and one leg");
  const payments = await query(`SELECT id FROM payments WHERE owner_id = $1`, [user.id]);
  assert.equal(payments.length, 1, "the booking's total is not stored beside it");
});

test("two different flights on one route in one day stay two flights", options, async () => {
  const user = await newUser();
  await forward(user.id, [bookedFlight]);
  await forward(user.id, [{ ...bookedFlight, serviceCode: "TK1345", departureLocal: "2026-11-02T18:00", arrivalLocal: "2026-11-02T20:30" }]);
  assert.equal((await legs(user.id)).length, 2);
});

test("a leg corrected by hand is not undone by forwarding its document again", options, async () => {
  const user = await newUser();
  await forward(user.id, [bookedFlight]);
  const [leg] = await legs(user.id);
  // What an edit to a load-bearing field leaves behind: the person's word, on a parsed record.
  await query(
    `UPDATE segments SET scheduled_departure_local = '2026-11-02T07:45', evidence = 'self_reported' WHERE id = $1`,
    [leg!.id],
  );

  await forward(user.id, [bookedFlight]);

  const all = await legs(user.id);
  assert.equal(all.length, 1);
  assert.equal(all[0]?.departure, "2026-11-02T07:45", "the correction stands");
});

test("a stay typed in by hand is upgraded by its booking", options, async () => {
  const user = await newUser();
  await typeIn(user.token, {
    kind: "stay", property: "the hotel by the station", place: { city: "Edinburgh" }, checkIn: "2026-11-02", checkOut: "2026-11-04",
  });
  await forward(user.id, [{
    kind: "stay", mode: "stay", property: "Hilton Edinburgh Carlton", destinationCity: "Edinburgh",
    checkIn: "2026-11-02", checkOut: "2026-11-05", roomType: "King Room",
  }]);

  const stays = await query<{ property: string; evidence: string; check_out: string }>(
    `SELECT property, evidence, to_char(check_out, 'YYYY-MM-DD') AS check_out FROM stays WHERE owner_id = $1 AND deleted_at IS NULL`,
    [user.id],
  );
  assert.equal(stays.length, 1);
  assert.equal(stays[0]?.property, "Hilton Edinburgh Carlton");
  assert.equal(stays[0]?.evidence, "document_supported");
  assert.equal(stays[0]?.check_out, "2026-11-05");
});

test("where somebody sat is kept: typed in, then the booking's seat where it prints one", options, async () => {
  const someone = await newUser();
  const typed = await typeIn(someone.token, { ...typedFlight, seat: " 14a ", seatPosition: "window" });
  assert.equal(typed.status, 201);
  const seated = async () => queryOne<{ seat: string | null; coach: string | null; seat_position: string | null }>(
    `SELECT seat, coach, seat_position FROM segments WHERE owner_id = $1 AND deleted_at IS NULL`, [someone.id],
  );
  assert.deepEqual(await seated(), { seat: "14A", coach: null, seat_position: "window" });

  // Corrected, then cleared: "" is how the app says "none", since it leaves out what stays.
  const edit = async (body: object) => records.request(`/segments/${typed.body.recordId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${someone.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal((await edit({ seat: "15c", seatPosition: "aisle" })).status, 200);
  assert.deepEqual(await seated(), { seat: "15C", coach: null, seat_position: "aisle" });
  assert.equal((await edit({ seat: "", seatPosition: "" })).status, 200);
  assert.deepEqual(await seated(), { seat: null, coach: null, seat_position: null });
  assert.equal((await edit({ seat: "14A", seatPosition: "window" })).status, 200);

  // The boarding pass arrives: like every detail on it, its seat replaces the one
  // remembered — seats move at check-in — and what it does not print stays as typed.
  await forward(someone.id, [{ ...bookedFlight, departureLocal: "2026-11-02T08:00", seat: "22C", coach: null }]);
  assert.deepEqual(await seated(), { seat: "22C", coach: null, seat_position: "window" });

  // A train's coach and an aisle seat, from a document alone.
  await forward(someone.id, [{
    kind: "segment", mode: "train", originCity: "Paris", destinationCity: "London",
    departureLocal: "2026-12-05T09:01", arrivalLocal: "2026-12-05T10:30",
    carrier: "Eurostar", serviceCode: "9014", seat: "61", coach: "7", seatPosition: "aisle",
  }]);
  const train = await queryOne<{ seat: string; coach: string; seat_position: string }>(
    `SELECT seat, coach, seat_position FROM segments WHERE owner_id = $1 AND service_code = '9014'`, [someone.id],
  );
  assert.deepEqual(train, { seat: "61", coach: "7", seat_position: "aisle" });
});

test("a train typed in from a city is the one its ticket says left a station there", options, async () => {
  const someone = await newUser();
  const typed = await typeIn(someone.token, {
    kind: "segment", mode: "train",
    origin: { city: "Osaka" }, destination: { city: "Tokyo" },
    departureLocal: "2026-12-01T09:00", arrivalLocal: "2026-12-01T11:30",
  });
  assert.equal(typed.status, 201);

  await forward(someone.id, [{
    kind: "segment", mode: "train", originCity: "Shin-Osaka", destinationCity: "Tokyo",
    departureLocal: "2026-12-01T09:03", arrivalLocal: "2026-12-01T11:27",
    carrier: "JR Central", serviceCode: "Nozomi 214",
  }]);
  const kept = await query<{ evidence: string; origin_city: string; origin_station: string | null }>(
    `SELECT s.evidence, o.city AS origin_city, o.station AS origin_station
       FROM segments s JOIN places o ON o.id = s.origin_id
      WHERE s.owner_id = $1 AND s.deleted_at IS NULL`, [someone.id],
  );
  assert.equal(kept.length, 1, "one leg, upgraded, not a second beside it");
  assert.equal(kept[0]!.evidence, "document_supported");
  assert.equal(kept[0]!.origin_city, "Osaka");
  assert.match(kept[0]!.origin_station ?? "", /^Shin-Ōsaka/, "the ticket's station replaces the town");
});

test("a station picked by hand is kept with its town", options, async () => {
  const someone = await newUser();
  const typed = await typeIn(someone.token, {
    kind: "segment", mode: "train",
    origin: { city: "London", station: "St Pancras" }, destination: { city: "Paris", station: "Gare du Nord" },
    departureLocal: "2026-12-05T09:01", arrivalLocal: "2026-12-05T12:20",
  });
  assert.equal(typed.status, 201);
  const ends = await query<{ city: string; station: string | null; timezone: string }>(
    `SELECT p.city, p.station, p.timezone FROM segments s
       JOIN places p ON p.id IN (s.origin_id, s.destination_id)
      WHERE s.owner_id = $1 ORDER BY p.timezone`, [someone.id],
  );
  assert.deepEqual(ends, [
    { city: "London", station: "St Pancras", timezone: "Europe/London" },
    { city: "Paris", station: "Gare du Nord", timezone: "Europe/Paris" },
  ]);
});
