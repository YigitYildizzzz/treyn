import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { resolveSession } from "../src/auth.ts";
import {
  ENTITLEMENT_STATES,
  isLive,
  liveEntitlementSql,
  SANDBOX_STORE,
  type EntitlementState,
} from "../src/billing/entitlements.ts";
import { billingAnchorDay } from "../src/domain/billing-anchor.ts";
import { REFERRAL_STORE } from "../src/domain/referrals.ts";
import { account } from "../src/routes/account.ts";

/**
 * Whether somebody's plan is still paid for, as the database answers it.
 *
 * `isLive` was right and tested, and nothing in production called it: plan resolution
 * ran its own copy of the rule in SQL, and that copy never looked at the date. A store
 * subscription whose EXPIRED notification went missing stayed a paid plan for ever. These
 * run the SQL itself against the TypeScript rule, row by row, so the two cannot come apart
 * again without a test saying so.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const ids: string[] = [];
const DAY = 86_400;

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]);
  await closePool();
});

async function newUser(): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`liveness-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );
  ids.push(row!.id);
  return row!.id;
}

/** `offsetSeconds` from now, or no end date at all. Returns the transaction id. */
async function entitle(
  userId: string,
  entry: { store: string; productId: string; state: EntitlementState; offsetSeconds: number | null },
): Promise<string> {
  const transactionId = `liveness-${crypto.randomUUID()}`;
  await query(
    `INSERT INTO entitlements
       (user_id, store, product_id, state, valid_until, transaction_id, original_transaction_id)
     VALUES ($1, $2, $3, $4,
             CASE WHEN $5::int IS NULL THEN NULL ELSE now() + make_interval(secs => $5::int) END,
             $6, $6)`,
    [userId, entry.store, entry.productId, entry.state, entry.offsetSeconds, transactionId],
  );
  return transactionId;
}

async function signedIn(userId: string): Promise<string> {
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [userId, hash],
  );
  return token;
}

// ---------------------------------------------------------------- SQL and TypeScript agree

test("the SQL rule and isLive agree on every store, state and date", options, async () => {
  const userId = await newUser();

  // Each allowance is straddled: a day inside it and a day past it, plus the edges that
  // matter for a month we granted ourselves (an hour past is already over).
  const offsets = [null, 10 * DAY, -3_600, -6 * DAY, -8 * DAY, -27 * DAY, -29 * DAY, -59 * DAY, -61 * DAY];
  for (const store of ["apple", REFERRAL_STORE, SANDBOX_STORE]) {
    for (const state of ENTITLEMENT_STATES) {
      for (const offsetSeconds of offsets) {
        await entitle(userId, { store, productId: "plus_monthly", state, offsetSeconds });
      }
    }
  }

  const rows = await query<{
    transaction_id: string;
    store: string;
    state: EntitlementState;
    valid_until: Date | null;
  }>(`SELECT transaction_id, store, state, valid_until FROM entitlements WHERE user_id = $1`, [userId]);
  const live = new Set(
    (
      await query<{ transaction_id: string }>(
        `SELECT en.transaction_id FROM entitlements en WHERE en.user_id = $1 AND ${liveEntitlementSql("en")}`,
        [userId],
      )
    ).map((r) => r.transaction_id),
  );
  const { now } = (await queryOne<{ now: Date }>(`SELECT now()`))!;

  assert.equal(rows.length, 3 * ENTITLEMENT_STATES.length * offsets.length);
  for (const row of rows) {
    const expected = isLive({ state: row.state, validUntil: row.valid_until, store: row.store }, now);
    const until = row.valid_until ? `${Math.round((row.valid_until.getTime() - now.getTime()) / 3_600_000)}h` : "none";
    assert.equal(live.has(row.transaction_id), expected, `${row.store} / ${row.state} / ${until}`);
  }
  // And the rule is not vacuous: some of each.
  assert.ok(live.size > 0 && live.size < rows.length);
});

// ---------------------------------------------------------------- what the person gets

test("a subscription whose expiry notification never arrived stops being a paid plan", options, async () => {
  const userId = await newUser();
  await entitle(userId, { store: "apple", productId: "plus_monthly", state: "active", offsetSeconds: -10 * DAY });
  const token = await signedIn(userId);

  assert.equal((await resolveSession(token))?.plan, "member", "ten days past, still marked active");

  const body = (await (await account.request("/", { headers: { authorization: `Bearer ${token}` } })).json()) as {
    plan: string;
    planSource: string;
    planRenewsAt: string | null;
  };
  assert.equal(body.plan, "member");
  assert.equal(body.planSource, "free");
});

test("a renewal we heard about late keeps the plan, without claiming a date in the past", options, async () => {
  const userId = await newUser();
  await entitle(userId, { store: "apple", productId: "plus_monthly", state: "active", offsetSeconds: -2 * DAY });
  const token = await signedIn(userId);

  assert.equal((await resolveSession(token))?.plan, "plus");
  const body = (await (await account.request("/", { headers: { authorization: `Bearer ${token}` } })).json()) as {
    planSource: string;
    planRenewsAt: string | null;
  };
  assert.equal(body.planSource, "store");
  assert.equal(body.planRenewsAt, null, "'Renews' two days ago is not a thing to show");
});

test("a payment Apple is still retrying keeps the plan", options, async () => {
  const userId = await newUser();
  await entitle(userId, { store: "apple", productId: "plus_yearly", state: "billing_retry", offsetSeconds: -20 * DAY });
  const token = await signedIn(userId);
  assert.equal((await resolveSession(token))?.plan, "plus");
});

test("a 777 member who earned a month of Plus is still on 777", options, async () => {
  const userId = await newUser();
  const tier777 = await entitle(userId, {
    store: "apple",
    productId: "tier777_yearly",
    state: "active",
    offsetSeconds: 14 * DAY,
  });
  await entitle(userId, {
    store: REFERRAL_STORE,
    productId: "plus_referral",
    state: "active",
    offsetSeconds: 30 * DAY,
  });
  const token = await signedIn(userId);

  assert.equal((await resolveSession(token))?.plan, "tier777", "the better plan, not the longer one");

  const body = (await (await account.request("/", { headers: { authorization: `Bearer ${token}` } })).json()) as {
    plan: string;
    planSource: string;
    planRenewsAt: string | null;
  };
  const stored = await queryOne<{ valid_until: Date; day: number }>(
    `SELECT valid_until, EXTRACT(DAY FROM valid_until)::int AS day FROM entitlements WHERE transaction_id = $1`,
    [tier777],
  );
  assert.equal(body.plan, "tier777");
  assert.equal(body.planSource, "store", "paid for by the subscription, not the referral");
  assert.equal(body.planRenewsAt, stored!.valid_until.toISOString(), "and renews when 777 does");
  assert.equal(await billingAnchorDay(userId), stored!.day, "the allowance resets on the 777 renewal day");
});
