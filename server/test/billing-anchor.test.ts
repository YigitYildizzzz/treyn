import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { billingAnchorDay } from "../src/domain/billing-anchor.ts";
import { periodStart } from "../src/domain/quota.ts";

/**
 * The day an allowance resets on.
 *
 * This was the constant 14 for everybody, which quietly gave a subscriber who paid on the
 * 20th six free days a month and took four from one who paid on the 10th. The anchor is
 * not stored, so these check it is recovered correctly from what is.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const ids: string[] = [];

async function userCreatedOn(day: number): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address, created_at)
     VALUES ($1, $2, make_timestamptz(2026, 3, $3, 10, 0, 0))
     RETURNING id`,
    [`anchor-${crypto.randomUUID()}@treyn.app`, generateImportAddress(), day],
  );
  ids.push(row!.id);
  return row!.id;
}

before(() => {
  if (!hasDatabase) return;
});

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]);
  await closePool();
});

test("an account with no subscription resets on the day it was made", options, async () => {
  const id = await userCreatedOn(7);
  assert.equal(await billingAnchorDay(id), 7);
});

test("a subscription's renewal day wins over the signup day", options, async () => {
  const id = await userCreatedOn(7);
  await query(
    `INSERT INTO entitlements
       (user_id, store, product_id, state, valid_until, transaction_id, original_transaction_id)
     VALUES ($1, 'apple', 'plus_yearly', 'active', make_timestamptz(2027, 1, 22, 9, 0, 0), $2, $2)`,
    [id, `anchor-test-${crypto.randomUUID()}`],
  );
  // What they bought, not when they signed up: the renewal date is the anchor.
  assert.equal(await billingAnchorDay(id), 22);
});

test("an expired referral month does not set the anchor", options, async () => {
  const id = await userCreatedOn(3);
  await query(
    `INSERT INTO entitlements
       (user_id, store, product_id, state, valid_until, transaction_id, original_transaction_id)
     VALUES ($1, 'treyn', 'plus_referral', 'active', now() - interval '2 days', $2, $2)`,
    [id, `anchor-test-${crypto.randomUUID()}`],
  );
  // The row is still 'active' — nothing sweeps it — so the anchor query has to exclude it
  // by date, exactly as plan resolution does. Otherwise a month that ended in March keeps
  // deciding when somebody's allowance resets for ever.
  assert.equal(await billingAnchorDay(id), 3, "a lapsed grant is not a renewal date");
});

test("a month-end anchor does not skip February", options, () => {
  // Not a database question, but the reason the anchor is allowed to be 31 at all: the
  // period has to land somewhere in a 28-day month rather than rolling into March.
  assert.equal(periodStart(new Date("2026-02-15T00:00:00Z"), 31), "2026-01-31");
  assert.equal(periodStart(new Date("2026-03-01T00:00:00Z"), 31), "2026-02-28");
});
