import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { reconcileTravelAwards, travelStanding } from "../src/domain/travel-awards.ts";

/**
 * Status, earned by travelling.
 *
 * Every test here is a way somebody could otherwise get status they did not earn, or lose
 * status they did. The card is eventually what a lounge partner is asked to honour, so
 * each rule has to hold not just when points are first given but after the archive
 * changes underneath them.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

/** A fixed "now", so the tests do not depend on the day they are run. */
const NOW = new Date("2026-06-01T12:00:00Z");

let userId: string;
let ist: string;
let edi: string;
let gla: string;

before(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'award-test@treyn.app'`);
  userId = (await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ('award-test@treyn.app', $1) RETURNING id`,
    [generateImportAddress()],
  ))!.id;

  const place = async (code: string, city: string) =>
    (await queryOne<{ id: string }>(
      `INSERT INTO places (city, code, country, latitude, longitude, timezone)
       VALUES ($1, $2, 'Test', 50, 0, 'UTC')
       ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE SET city = EXCLUDED.city
       RETURNING id`, [city, code]))!.id;
  ist = await place("IST", "Istanbul");
  edi = await place("EDI", "Edinburgh");
  gla = await place("GLA", "Glasgow");
});

beforeEach(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM membership_events WHERE user_id = $1`, [userId]);
  await query(`DELETE FROM journeys WHERE owner_id = $1`, [userId]);
});

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE email = 'award-test@treyn.app'`);
  await closePool();
});

async function journey(): Promise<string> {
  return (await queryOne<{ id: string }>(
    `INSERT INTO journeys (owner_id, title) VALUES ($1, 'Test') RETURNING id`, [userId],
  ))!.id;
}

async function leg(
  journeyId: string,
  opts: { mode?: string; evidence?: string; from?: string; to?: string; arrives: string },
): Promise<string> {
  return (await queryOne<{ id: string }>(
    `INSERT INTO segments (
       owner_id, journey_id, mode, origin_id, destination_id,
       scheduled_departure, scheduled_departure_local, departure_timezone,
       scheduled_arrival,   scheduled_arrival_local,   arrival_timezone, evidence, source)
     VALUES ($1, $2, $3::transport_mode, $4, $5,
             $6::timestamptz - interval '3 hours', '2026-01-01T00:00', 'UTC',
             $6::timestamptz, '2026-01-01T03:00', 'UTC',
             $7::evidence_level, 'forwarded_email')
     RETURNING id`,
    [
      userId, journeyId, opts.mode ?? "flight",
      opts.from ?? ist, opts.to ?? edi, opts.arrives,
      opts.evidence ?? "document_supported",
    ],
  ))!.id;
}

async function points(): Promise<number> {
  return (await travelStanding(userId, NOW)).points;
}

// ---------------------------------------------------------------- earning

test("a booked trip earns nothing until it has happened", options, async () => {
  const j = await journey();
  await leg(j, { arrives: "2026-07-01T10:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 0, "status is for travel, not for bookings");
});

test("a finished trip backed by its booking earns", options, async () => {
  const j = await journey();
  await leg(j, { arrives: "2026-05-01T10:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 25);
});

test("a trip nobody can vouch for earns nothing", options, async () => {
  const j = await journey();
  await leg(j, { evidence: "self_reported", arrives: "2026-05-01T10:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 0);
});

test("two verified modes earn the bonus", options, async () => {
  const j = await journey();
  await leg(j, { mode: "flight", arrives: "2026-05-01T10:00:00Z" });
  await leg(j, { mode: "bus", from: edi, to: gla, arrives: "2026-05-01T15:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 40, "25 for the trip, 15 for mixing modes");
});

test("a typed-in leg does not buy the multi-mode bonus", options, async () => {
  const j = await journey();
  await leg(j, { mode: "flight", arrives: "2026-05-01T10:00:00Z" });
  // The cheapest fifteen points there would otherwise be: invent a bus on every trip.
  await leg(j, {
    mode: "bus", from: edi, to: gla, evidence: "self_reported",
    arrives: "2026-05-01T15:00:00Z",
  });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 25, "the real flight earns; the invented bus adds nothing");
});

// ---------------------------------------------------------------- after the fact

test("deleting a trip gives its points back", options, async () => {
  const j = await journey();
  await leg(j, { arrives: "2026-05-01T10:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 25);

  await query(`UPDATE journeys SET deleted_at = now() WHERE id = $1`, [j]);
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 0);
});

test("editing a trip into something unverifiable gives its points back", options, async () => {
  const j = await journey();
  const s = await leg(j, { arrives: "2026-05-01T10:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 25);

  // What changing the destination by hand does to a record. It earned while the booking
  // stood behind it; it cannot keep earning once nothing does.
  await query(`UPDATE segments SET evidence = 'self_reported' WHERE id = $1`, [s]);
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 0);
});

test("a ticket that arrives later earns then", options, async () => {
  const j = await journey();
  const s = await leg(j, { evidence: "self_reported", arrives: "2026-05-01T10:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 0);

  // The gap-fill promise: type it now, forward the booking later, and it counts.
  await query(`UPDATE segments SET evidence = 'document_supported' WHERE id = $1`, [s]);
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 25);
});

test("running it twice changes nothing", options, async () => {
  const j = await journey();
  await leg(j, { arrives: "2026-05-01T10:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  const again = await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(again, 0, "no second award for the same trip");
  assert.equal(await points(), 25);
});

// ---------------------------------------------------------------- the ways to game it

test("upgrading the plan later does not multiply trips already taken", options, async () => {
  const j = await journey();
  await leg(j, { arrives: "2026-05-01T10:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 25);

  // Buy 777 for a month. Every past trip must not suddenly double.
  await reconcileTravelAwards(userId, "tier777", NOW);
  assert.equal(await points(), 25, "the trip keeps the multiplier it was travelled on");
});

test("an old trip imported today does not count towards this year's status", options, async () => {
  const j = await journey();
  // A 2019 flight forwarded today. It is real, it is in the archive — and it is seven years
  // outside the window. Dating it today would let anybody backfill a decade of tickets.
  await leg(j, { arrives: "2019-05-01T10:00:00Z" });
  await reconcileTravelAwards(userId, "member", NOW);
  assert.equal(await points(), 0);
});

test("enough real travel reaches the next rung", options, async () => {
  for (let i = 0; i < 6; i++) {
    const j = await journey();
    await leg(j, { arrives: `2026-0${(i % 5) + 1}-1${i}T10:00:00Z` });
  }
  await reconcileTravelAwards(userId, "member", NOW);
  const standing = await travelStanding(userId, NOW);
  assert.equal(standing.points, 150);
  assert.equal(standing.tier, "explorer", "six verified trips in a year is the second rung");
});
