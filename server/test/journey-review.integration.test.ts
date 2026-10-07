import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { journeys } from "../src/routes/journeys.ts";

/**
 * How a trip was: three ratings and a note, kept on the journey, changeable, and taken back
 * by sending nothing at all.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const users: string[] = [];

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
  await closePool();
});

async function traveller(): Promise<{ id: string; token: string; journeyId: string }> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`review-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );
  users.push(row!.id);
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [row!.id, hash],
  );
  const journey = await queryOne<{ id: string }>(
    `INSERT INTO journeys (owner_id, title) VALUES ($1, 'Lisbon') RETURNING id`,
    [row!.id],
  );
  return { id: row!.id, token, journeyId: journey!.id };
}

function review(token: string, journeyId: string, body: unknown) {
  return journeys.request(`/${journeyId}/review`, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("a review is kept on the journey and comes back with it", options, async () => {
  const someone = await traveller();
  const res = await review(someone.token, someone.journeyId, {
    trip: 5, stay: 4, travel: null, note: "  The tram to Belém at dusk.  ",
  });
  assert.equal(res.status, 200);
  const saved = (await res.json()) as Record<string, unknown>;
  assert.equal(saved.rating_trip, 5);
  assert.equal(saved.rating_stay, 4);
  assert.equal(saved.rating_travel, null);
  assert.equal(saved.note, "The tram to Belém at dusk.");
  assert.ok(saved.reviewed_at, "dated");

  const detail = await journeys.request(`/${someone.journeyId}`, {
    headers: { authorization: `Bearer ${someone.token}` },
  });
  const body = (await detail.json()) as Record<string, unknown>;
  assert.equal(body.rating_trip, 5);
  assert.equal(body.note, "The tram to Belém at dusk.");
});

test("sending nothing takes the review back", options, async () => {
  const someone = await traveller();
  await review(someone.token, someone.journeyId, { trip: 3, stay: null, travel: null, note: null });
  const res = await review(someone.token, someone.journeyId, { trip: null, stay: null, travel: null, note: "  " });
  const saved = (await res.json()) as Record<string, unknown>;
  assert.equal(saved.rating_trip, null);
  assert.equal(saved.note, null);
  assert.equal(saved.reviewed_at, null);
});

test("ratings outside one to five are refused", options, async () => {
  const someone = await traveller();
  for (const trip of [0, 6, 2.5]) {
    const res = await review(someone.token, someone.journeyId, { trip, stay: null, travel: null, note: null });
    assert.equal(res.status, 400, String(trip));
  }
});

test("nobody reviews another person's trip", options, async () => {
  const owner = await traveller();
  const stranger = await traveller();
  const res = await review(stranger.token, owner.journeyId, { trip: 1, stay: null, travel: null, note: null });
  assert.equal(res.status, 404);
  const untouched = await queryOne<{ rating_trip: number | null }>(
    `SELECT rating_trip FROM journeys WHERE id = $1`,
    [owner.journeyId],
  );
  assert.equal(untouched?.rating_trip, null);
  assert.equal((await review(owner.token, "not-a-uuid", { trip: 1, stay: null, travel: null, note: null })).status, 404);
});
