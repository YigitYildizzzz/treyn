import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { quotaPeriodFor, releaseHeldImports } from "../src/domain/quota-service.ts";
import { MONTHLY_ALLOWANCE } from "../src/domain/quota.ts";
import { inbound } from "../src/routes/inbound.ts";
import { imports } from "../src/routes/imports.ts";
import { account } from "../src/routes/account.ts";

/**
 * The monthly allowance, on the path people actually use.
 *
 * Forwarding a booking is how nearly everything gets into TREYN, and that path never
 * checked the allowance: it counted, under a different period from the one the account
 * screen reads, and read everything. Every plan was unlimited, and the number that makes
 * Plus worth buying bounded nothing. These go through the real signed webhook.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

// Installed before the first request reads the config, which is lazy.
const SECRET = `held-imports-test-${"s".repeat(32)}`;
process.env.INBOUND_WEBHOOK_SECRET = SECRET;

const users: string[] = [];

after(async () => {
  if (!hasDatabase) return;
  // The outbox first: a worker started later against this database would otherwise read
  // these test messages with the real extractor, at real cost.
  await query(
    `DELETE FROM outbox WHERE aggregate_id IN (SELECT id FROM import_jobs WHERE user_id = ANY($1::uuid[]))`,
    [users],
  );
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
  await closePool();
});

async function newUser(): Promise<{ id: string; address: string }> {
  const address = generateImportAddress();
  const row = await queryOne<{ id: string }>(
    // With permission to read bookings: what is held here is held for allowance alone.
    `INSERT INTO users (email, import_address, ai_consent_at) VALUES ($1, $2, now()) RETURNING id`,
    [`held-${crypto.randomUUID()}@treyn.app`, address],
  );
  users.push(row!.id);
  return { id: row!.id, address };
}

/** Use `used` of this period's allowance, as if that many had already been read. */
async function alreadyUsed(userId: string, used: number): Promise<string> {
  const { period } = await quotaPeriodFor(userId);
  await query(
    `INSERT INTO quota_usage (user_id, period_start, used) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, period_start) DO UPDATE SET used = EXCLUDED.used`,
    [userId, period, used],
  );
  return period;
}

async function forward(address: string, subject: string) {
  const raw = JSON.stringify({
    OriginalRecipient: address,
    From: "bookings@example.com",
    Subject: subject,
    TextBody: `Booking confirmation ${subject} ${crypto.randomUUID()}`,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", SECRET).update(`${timestamp}.${raw}`).digest("hex");
  const response = await inbound.request("/email", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-treyn-signature": signature,
      "x-treyn-timestamp": timestamp,
    },
    body: raw,
  });
  assert.equal(response.status, 200, "a held booking is still accepted");
  return (await response.json()) as { accepted: boolean; importJobId: string; held: boolean };
}

async function job(id: string) {
  return (await queryOne<{ state: string; quota_charged: boolean; quota_period: string | null; woken: number }>(
    `SELECT state, quota_charged, to_char(quota_period, 'YYYY-MM-DD') AS quota_period,
            (SELECT count(*)::int FROM outbox
              WHERE aggregate_id = import_jobs.id AND event_type = 'import.received') AS woken
       FROM import_jobs WHERE id = $1`,
    [id],
  ))!;
}

async function usedIn(userId: string, period: string): Promise<number> {
  const row = await queryOne<{ used: number }>(
    `SELECT used FROM quota_usage WHERE user_id = $1 AND period_start = $2`,
    [userId, period],
  );
  return row?.used ?? 0;
}

async function session(userId: string): Promise<string> {
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [userId, hash],
  );
  return token;
}

// ---------------------------------------------------------------- the allowance holds

test("the last unit is read, and the one after it is kept but not read", options, async () => {
  const user = await newUser();
  const allowance = MONTHLY_ALLOWANCE.member;
  const period = await alreadyUsed(user.id, allowance - 1);

  const last = await forward(user.address, "last");
  assert.equal(last.held, false);
  assert.deepEqual(await job(last.importJobId), {
    state: "received",
    quota_charged: true,
    quota_period: period,
    woken: 1,
  });

  const over = await forward(user.address, "over");
  assert.equal(over.held, true);
  assert.deepEqual(
    await job(over.importJobId),
    { state: "held", quota_charged: false, quota_period: null, woken: 0 },
    "stored, uncharged, and the worker is never told about it",
  );
  assert.equal(await usedIn(user.id, period), allowance, "never past the allowance");
});

test("bookings arriving together cannot spend the same last unit", options, async () => {
  const user = await newUser();
  const period = await alreadyUsed(user.id, MONTHLY_ALLOWANCE.member - 1);

  const results = await Promise.all(["a", "b", "c", "d"].map((s) => forward(user.address, s)));

  assert.equal(results.filter((r) => !r.held).length, 1, "exactly one is read");
  assert.equal(results.filter((r) => r.held).length, 3);
  assert.equal(await usedIn(user.id, period), MONTHLY_ALLOWANCE.member);
});

test("the count lands where the account screen reads it", options, async () => {
  // The inbound path used to charge the calendar month while the account read the
  // anchored period, so somebody who had forwarded five bookings was shown "0 of 5".
  const user = await newUser();
  await forward(user.address, "one");
  await forward(user.address, "two");

  const token = await session(user.id);
  const body = (await (await account.request("/", { headers: { authorization: `Bearer ${token}` } })).json()) as {
    quota: { used: number; allowance: number };
  };
  assert.equal(body.quota.used, 2);
  assert.equal(body.quota.allowance, MONTHLY_ALLOWANCE.member);
});

test("a held booking delivered twice is still one booking, still held", options, async () => {
  const user = await newUser();
  await alreadyUsed(user.id, MONTHLY_ALLOWANCE.member);

  const raw = JSON.stringify({
    OriginalRecipient: user.address,
    From: "bookings@example.com",
    Subject: "retried",
    TextBody: "Booking confirmation, delivered twice by the provider",
  });
  const send = async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", SECRET).update(`${timestamp}.${raw}`).digest("hex");
    const response = await inbound.request("/email", {
      method: "POST",
      headers: { "content-type": "application/json", "x-treyn-signature": signature, "x-treyn-timestamp": timestamp },
      body: raw,
    });
    return (await response.json()) as { importJobId: string; held: boolean };
  };

  const first = await send();
  const second = await send();
  assert.equal(second.importJobId, first.importJobId);
  assert.equal(second.held, true);
});

// ---------------------------------------------------------------- and is released

test("buying a plan reads what was waiting, oldest first, up to the new allowance", options, async () => {
  const user = await newUser();
  await alreadyUsed(user.id, MONTHLY_ALLOWANCE.member);
  const first = await forward(user.address, "first");
  const second = await forward(user.address, "second");
  assert.ok(first.held && second.held);

  await query(
    `INSERT INTO entitlements
       (user_id, store, product_id, state, valid_until, transaction_id, original_transaction_id)
     VALUES ($1, 'apple', 'plus_monthly', 'active', now() + interval '1 month', $2, $2)`,
    [user.id, `held-test-${crypto.randomUUID()}`],
  );

  assert.equal(await releaseHeldImports(user.id), 2);
  const { period } = await quotaPeriodFor(user.id);
  for (const id of [first.importJobId, second.importJobId]) {
    assert.deepEqual(await job(id), { state: "received", quota_charged: true, quota_period: period, woken: 1 });
  }
  assert.equal(await usedIn(user.id, period), MONTHLY_ALLOWANCE.member + 2, "charged against the Plus allowance");
  assert.equal(await releaseHeldImports(user.id), 0, "and releasing again finds nothing");
});

test("release stops where the allowance does, and keeps the rest in order", options, async () => {
  const user = await newUser();
  await alreadyUsed(user.id, MONTHLY_ALLOWANCE.member);
  const held = [];
  for (const s of ["1", "2", "3"]) held.push(await forward(user.address, s));

  // One unit appears — say a failed read was refunded.
  const { period } = await quotaPeriodFor(user.id);
  await query(`UPDATE quota_usage SET used = used - 1 WHERE user_id = $1 AND period_start = $2`, [user.id, period]);

  assert.equal(await releaseHeldImports(user.id), 1);
  assert.equal((await job(held[0]!.importJobId)).state, "received", "the oldest goes first");
  assert.equal((await job(held[1]!.importJobId)).state, "held");
  assert.equal((await job(held[2]!.importJobId)).state, "held");
});

test("the list releases what it can and says when the rest will be read", options, async () => {
  const user = await newUser();
  await alreadyUsed(user.id, MONTHLY_ALLOWANCE.member);
  await forward(user.address, "waiting");
  const token = await session(user.id);

  const body = (await (await imports.request("/", { headers: { authorization: `Bearer ${token}` } })).json()) as {
    items: Array<{ state: string }>;
    quota: {
      plan: string; used: number; allowance: number; remaining: number; resetsOn: string;
      sharedWithFamily: boolean; firstMonth: boolean;
    };
  };
  const { resetsOn } = await quotaPeriodFor(user.id);

  assert.equal(body.items.filter((i) => i.state === "held").length, 1, "still nothing to spend");
  assert.deepEqual(body.quota, {
    plan: "member",
    used: MONTHLY_ALLOWANCE.member,
    allowance: MONTHLY_ALLOWANCE.member,
    remaining: 0,
    resetsOn,
    sharedWithFamily: false,
    firstMonth: false,
  });
  assert.ok(resetsOn > new Date().toISOString().slice(0, 10), "the reset is in the future");
});
