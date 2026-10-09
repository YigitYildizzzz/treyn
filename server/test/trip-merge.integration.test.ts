import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { materialise, type ConfirmedRecord } from "../src/ingest/pipeline.ts";
import { journeys } from "../src/routes/journeys.ts";

/**
 * The way out and the way home, forwarded a week apart, filed as two trips — and put
 * together when the person says they are one.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const users: string[] = [];

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
  await closePool();
});

async function traveller(): Promise<{ id: string; token: string }> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`merge-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );
  users.push(row!.id);
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [row!.id, hash],
  );
  return { id: row!.id, token };
}

function flight(from: string, to: string, departs: string, arrives: string): ConfirmedRecord {
  return {
    kind: "segment", mode: "flight", originCode: from, destinationCode: to,
    departureLocal: departs, arrivalLocal: arrives,
  };
}

async function file(userId: string, records: ConfirmedRecord[]): Promise<string> {
  const filed = await transaction((tx) =>
    materialise(tx, { userId, importJobId: null, source: "forwarded_email", records }),
  );
  return filed.journeyId!;
}

function call(token: string, path: string, body?: unknown) {
  return journeys.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function suggestions(token: string) {
  return ((await (await call(token, "/merges")).json()) as {
    items: Array<{ first: { id: string }; second: { id: string }; place: string }>;
  }).items;
}

test("the way out and the way home are offered as one trip, and become one", options, async () => {
  const someone = await traveller();
  const out = await file(someone.id, [flight("IST", "BJV", "2024-04-09T13:40", "2024-04-09T14:50")]);
  const back = await file(someone.id, [flight("BJV", "IST", "2024-04-15T18:10", "2024-04-15T19:20")]);
  assert.notEqual(out, back, "a week apart, they file as two trips");

  const offered = await suggestions(someone.token);
  assert.equal(offered.length, 1);
  assert.equal(offered[0]!.first.id, out);
  assert.equal(offered[0]!.second.id, back);
  assert.equal(offered[0]!.place, "Bodrum");

  const res = await call(someone.token, `/${out}/merge`, { other: back });
  assert.equal(res.status, 200);

  const kept = await queryOne<{ title: string; legs: number }>(
    `SELECT j.title, (SELECT count(*)::int FROM segments s WHERE s.journey_id = j.id AND s.deleted_at IS NULL) AS legs
       FROM journeys j WHERE j.id = $1`,
    [out],
  );
  assert.deepEqual(kept, { title: "Istanbul – Bodrum", legs: 2 });
  const gone = await queryOne<{ deleted: boolean }>(
    `SELECT deleted_at IS NOT NULL AS deleted FROM journeys WHERE id = $1`, [back],
  );
  assert.equal(gone!.deleted, true);
  assert.deepEqual(await suggestions(someone.token), [], "nothing left to ask");
});

test("keep apart is remembered", options, async () => {
  const someone = await traveller();
  const out = await file(someone.id, [flight("IST", "AYT", "2024-08-20T08:00", "2024-08-20T09:20")]);
  const back = await file(someone.id, [flight("AYT", "IST", "2024-08-26T21:00", "2024-08-26T22:20")]);
  assert.equal((await suggestions(someone.token)).length, 1);

  const res = await call(someone.token, "/merges/dismiss", { first: out, second: back });
  assert.equal(res.status, 200);
  assert.deepEqual(await suggestions(someone.token), []);
});

test("trips that are not a way out and a way back are left alone", options, async () => {
  const someone = await traveller();
  // On to somewhere else, not home: two legs of a longer story, not a return.
  await file(someone.id, [flight("IST", "LIS", "2025-03-01T08:00", "2025-03-01T11:00")]);
  await file(someone.id, [flight("LIS", "MAD", "2025-03-08T12:00", "2025-03-08T14:10")]);
  // Home two months later: too far apart to be the same trip.
  await file(someone.id, [flight("IST", "ATH", "2025-05-01T08:00", "2025-05-01T09:30")]);
  await file(someone.id, [flight("ATH", "IST", "2025-07-15T18:00", "2025-07-15T19:30")]);
  assert.deepEqual(await suggestions(someone.token), []);

  // Somebody else's trip cannot be pulled into this one.
  const stranger = await traveller();
  const theirs = await file(stranger.id, [flight("IST", "BCN", "2025-09-01T08:00", "2025-09-01T11:00")]);
  const mine = await file(someone.id, [flight("IST", "BCN", "2025-09-01T08:00", "2025-09-01T11:00")]);
  assert.equal((await call(someone.token, `/${mine}/merge`, { other: theirs })).status, 404);
});
