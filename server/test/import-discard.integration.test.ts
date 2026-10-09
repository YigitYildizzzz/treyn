import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { imports } from "../src/routes/imports.ts";

/**
 * "Don't add this": a waiting booking taken off the list, and the month's unit given back
 * when the draft was one we could not finish reading.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const users: string[] = [];
const PERIOD = "2026-10-01";

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
  await closePool();
});

async function traveller(): Promise<{ id: string; token: string }> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`discard-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );
  users.push(row!.id);
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [row!.id, hash],
  );
  await query(`INSERT INTO quota_usage (user_id, period_start, used) VALUES ($1, $2, 3)`, [row!.id, PERIOD]);
  return { id: row!.id, token };
}

/** A job in the given state, charged to this month when `charged`. */
async function job(
  userId: string,
  state: string,
  { charged, missing }: { charged: boolean; missing: string[] },
): Promise<string> {
  const draft = {
    records: [{
      kind: "segment", mode: "flight", originCity: "ISTANBUL", destinationCity: "MILAS/BODRUM",
      departureLocal: "2024-04-09T13:40", arrivalLocal: missing.includes("arrival_local") ? null : "2024-04-09T14:50",
      lowConfidenceFields: [], missingRequiredFields: missing,
    }],
  };
  const row = await queryOne<{ id: string }>(
    `INSERT INTO import_jobs (user_id, source, state, idempotency_key, draft, quota_charged, quota_period)
     VALUES ($1, 'forwarded_email', $2, $3, $4, $5, $6) RETURNING id`,
    [userId, state, `discard-${crypto.randomUUID()}`, JSON.stringify(draft), charged, charged ? PERIOD : null],
  );
  return row!.id;
}

function discard(token: string, id: string) {
  return imports.request(`/${id}/discard`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
}

async function used(userId: string): Promise<number> {
  const row = await queryOne<{ used: number }>(
    `SELECT used FROM quota_usage WHERE user_id = $1 AND period_start = $2`, [userId, PERIOD],
  );
  return row!.used;
}

test("a draft we could not finish reading goes, and its unit comes back", options, async () => {
  const someone = await traveller();
  const id = await job(someone.id, "draft_ready", { charged: true, missing: ["arrival_local"] });

  const res = await discard(someone.token, id);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { state: string; refunded: boolean };
  assert.equal(body.state, "rejected");
  assert.equal(body.refunded, true);
  assert.equal(await used(someone.id), 2);

  // Gone from the list the app shows as waiting.
  const state = await queryOne<{ state: string; quota_charged: boolean }>(
    `SELECT state, quota_charged FROM import_jobs WHERE id = $1`, [id],
  );
  assert.deepEqual(state, { state: "rejected", quota_charged: false });

  // Twice is once: no second unit back.
  const again = (await (await discard(someone.token, id)).json()) as { refunded: boolean; replayed: boolean };
  assert.equal(again.replayed, true);
  assert.equal(again.refunded, false);
  assert.equal(await used(someone.id), 2);
});

test("a complete draft turned down keeps its unit spent", options, async () => {
  const someone = await traveller();
  const id = await job(someone.id, "draft_ready", { charged: true, missing: [] });

  const body = (await (await discard(someone.token, id)).json()) as { refunded: boolean };
  assert.equal(body.refunded, false);
  assert.equal(await used(someone.id), 3);
});

test("a held booking, never read, can be taken off the list too", options, async () => {
  const someone = await traveller();
  const id = await job(someone.id, "held", { charged: false, missing: [] });

  const res = await discard(someone.token, id);
  assert.equal(res.status, 200);
  assert.equal(await used(someone.id), 3);
});

test("a confirmed booking is not discarded from here, and nobody else's is reachable", options, async () => {
  const someone = await traveller();
  const confirmed = await job(someone.id, "confirmed", { charged: true, missing: [] });
  assert.equal((await discard(someone.token, confirmed)).status, 409);

  const stranger = await traveller();
  const theirs = await job(stranger.id, "draft_ready", { charged: true, missing: ["arrival_local"] });
  assert.equal((await discard(someone.token, theirs)).status, 404);
  assert.equal(await used(stranger.id), 3);
});

test("an arrival the person did not know is filed as the estimate it is", options, async () => {
  const { runBatch } = await import("../src/queue/worker.ts");
  const someone = await traveller();
  const id = await job(someone.id, "draft_ready", { charged: true, missing: ["arrival_local"] });

  const res = await imports.request(`/${id}/confirm`, {
    method: "POST",
    headers: { authorization: `Bearer ${someone.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      records: [{
        kind: "segment", mode: "flight",
        originCity: "Istanbul", originCode: "IST", destinationCity: "Bodrum", destinationCode: "BJV",
        departureLocal: "2024-04-09T13:40", arrivalLocal: "2024-04-09T15:40",
        lowConfidenceFields: ["arrival_local"],
      }],
    }),
  });
  assert.equal(res.status, 200);
  while ((await runBatch()) > 0) { /* drain */ }

  const evidence = await query<{ field: string; confidence: number }>(
    `SELECT fe.field, round(fe.confidence::numeric, 2)::float8 AS confidence
       FROM field_evidence fe
       JOIN segments s ON s.id = fe.entity_id
       JOIN journeys j ON j.id = s.journey_id
      WHERE j.owner_id = $1 AND fe.field IN ('departure_local', 'arrival_local')
      ORDER BY fe.field`,
    [someone.id],
  );
  assert.deepEqual(evidence, [
    { field: "arrival_local", confidence: 0.4 },
    { field: "departure_local", confidence: 0.95 },
  ]);
});
