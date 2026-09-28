import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { quotaPeriodFor } from "../src/domain/quota-service.ts";
import { handlers } from "../src/queue/handlers.ts";
import { inbound } from "../src/routes/inbound.ts";
import { imports } from "../src/routes/imports.ts";
import { account } from "../src/routes/account.ts";

/**
 * Nothing goes to the AI provider without the person's permission.
 *
 * A forwarded booking is read by sending its text to Anthropic. Without permission it is
 * kept, not charged and not queued; with permission it is read like any other; and if
 * permission is withdrawn while a booking waits in the queue, the worker sends nothing
 * and gives the unit back.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const SECRET = `ai-consent-test-${"s".repeat(32)}`;
process.env.INBOUND_WEBHOOK_SECRET = SECRET;

const users: string[] = [];

after(async () => {
  if (!hasDatabase) return;
  await query(
    `DELETE FROM outbox WHERE aggregate_id IN (SELECT id FROM import_jobs WHERE user_id = ANY($1::uuid[]))`,
    [users],
  );
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
  await closePool();
});

async function person(): Promise<{ id: string; address: string; token: string }> {
  const address = generateImportAddress();
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`consent-${crypto.randomUUID()}@treyn.app`, address],
  );
  users.push(row!.id);
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [row!.id, hash],
  );
  return { id: row!.id, address, token };
}

async function forward(address: string): Promise<string> {
  const raw = JSON.stringify({
    OriginalRecipient: address,
    From: "bookings@example.com",
    Subject: "Your booking",
    TextBody: `Booking confirmation ${crypto.randomUUID()}`,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", SECRET).update(`${timestamp}.${raw}`).digest("hex");
  const response = await inbound.request("/email", {
    method: "POST",
    headers: { "content-type": "application/json", "x-treyn-signature": signature, "x-treyn-timestamp": timestamp },
    body: raw,
  });
  assert.equal(response.status, 200);
  return ((await response.json()) as { importJobId: string }).importJobId;
}

async function job(id: string) {
  return (await queryOne<{ state: string; charged: boolean; woken: number }>(
    `SELECT state, quota_charged AS charged,
            (SELECT count(*)::int FROM outbox WHERE aggregate_id = import_jobs.id
                AND event_type = 'import.received') AS woken
       FROM import_jobs WHERE id = $1`,
    [id],
  ))!;
}

async function used(userId: string): Promise<number> {
  const { period } = await quotaPeriodFor(userId);
  const row = await queryOne<{ used: number }>(
    `SELECT used FROM quota_usage WHERE user_id = $1 AND period_start = $2`,
    [userId, period],
  );
  return row?.used ?? 0;
}

function consent(token: string, granted: boolean) {
  return account.request("/ai-consent", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ granted }),
  });
}

test("without permission a booking is kept, not charged, and never queued for reading", options, async () => {
  const someone = await person();
  const id = await forward(someone.address);
  assert.deepEqual(await job(id), { state: "awaiting_consent", charged: false, woken: 0 });
  assert.equal(await used(someone.id), 0);
});

test("giving permission reads what was waiting", options, async () => {
  const someone = await person();
  const id = await forward(someone.address);

  const response = await consent(someone.token, true);
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { released: number }).released, 1);
  assert.deepEqual(await job(id), { state: "received", charged: true, woken: 1 });
  assert.equal(await used(someone.id), 1);

  // And the next one goes straight in.
  const next = await forward(someone.address);
  assert.equal((await job(next)).state, "received");
});

test("withdrawn while queued, the worker sends nothing and gives the unit back", options, async () => {
  const someone = await person();
  await consent(someone.token, true);
  const id = await forward(someone.address);
  assert.equal((await job(id)).state, "received");
  assert.equal(await used(someone.id), 1);

  await consent(someone.token, false);
  // Reaching the extractor from here would throw: there is no model key in the tests.
  await handlers["import.received"]!({
    id: 0, aggregateId: id, eventType: "import.received", schemaVersion: 1,
    payload: {}, correlationId: null, occurredAt: new Date(), attempts: 0,
  });
  assert.deepEqual(await job(id), { state: "awaiting_consent", charged: false, woken: 1 });
  assert.equal(await used(someone.id), 0, "never read, so never counted");
});

test("the app is told permission is needed, and who would read it", options, async () => {
  const someone = await person();
  const created = await imports.request("/", {
    method: "POST",
    headers: { authorization: `Bearer ${someone.token}`, "content-type": "application/json" },
    body: JSON.stringify({ source: "document", idempotencyKey: `consent-${crypto.randomUUID()}` }),
  });
  assert.equal(created.status, 409);
  assert.deepEqual(await created.json(), { error: "ai_consent_required", provider: "Anthropic" });

  const list = (await (await imports.request("/", { headers: { authorization: `Bearer ${someone.token}` } })).json()) as {
    aiConsent: { granted: boolean; provider: string };
  };
  assert.deepEqual(list.aiConsent, { granted: false, provider: "Anthropic" });
});
