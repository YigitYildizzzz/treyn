import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";

/**
 * App Review's demo account, and coming back after deleting an account.
 *
 * The reviewer signs in with a code from configuration rather than from a mailbox. That
 * must not become a way round the limits that make six digits safe, and it must not work
 * for any other address. And reviewers test deletion, then sign in again: that has to
 * make a new account, not an internal error.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

// Installed before anything reads the config, which is lazy and cached.
const REVIEW_EMAIL = `review-test-${crypto.randomUUID().slice(0, 8)}@treyn.app`;
const REVIEW_CODE = "482913";
process.env.REVIEW_EMAIL = REVIEW_EMAIL;
process.env.REVIEW_CODE = REVIEW_CODE;

const { auth } = await import("../src/routes/auth.ts");
const { account } = await import("../src/routes/account.ts");
const { seedReviewAccount } = await import("../scripts/seed-review.ts");

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM login_codes WHERE email LIKE 'review-test-%'`);
  await query(
    `DELETE FROM outbox WHERE aggregate_id IN
       (SELECT j.id FROM journeys j JOIN users u ON u.id = j.owner_id WHERE u.email LIKE 'review-test-%')`,
  );
  await query(`DELETE FROM users WHERE email LIKE 'review-test-%'`);
  await closePool();
});

function post(path: string, body: unknown) {
  return auth.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function signIn(email: string, code: string) {
  assert.equal((await post("/request", { email })).status, 200);
  return post("/verify", { email, code });
}

test("the review address signs in with the configured code, and nothing is mailed", options, async () => {
  const res = await signIn(REVIEW_EMAIL, REVIEW_CODE);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { token: string };
  assert.ok(body.token.length > 20);
});

test("the configured code works for no other address", options, async () => {
  const other = `review-test-other-${crypto.randomUUID().slice(0, 8)}@treyn.app`;
  assert.equal((await signIn(other, REVIEW_CODE)).status, 401);
});

test("guessing at the review code burns it like any other", options, async () => {
  await query(`DELETE FROM login_codes WHERE email = $1`, [REVIEW_EMAIL]);
  assert.equal((await post("/request", { email: REVIEW_EMAIL })).status, 200);
  for (let i = 0; i < 5; i++) {
    assert.equal((await post("/verify", { email: REVIEW_EMAIL, code: "000000" })).status, 401);
  }
  assert.equal(
    (await post("/verify", { email: REVIEW_EMAIL, code: REVIEW_CODE })).status,
    401,
    "the right code, after five wrong ones, is refused until a new one is requested",
  );
});

test("an address whose account was deleted can sign up again", options, async () => {
  await query(`DELETE FROM login_codes WHERE email = $1`, [REVIEW_EMAIL]);
  const first = (await (await signIn(REVIEW_EMAIL, REVIEW_CODE)).json()) as { token: string; user: { id: string } };

  const deleted = await account.request("/delete", {
    method: "POST",
    headers: { authorization: `Bearer ${first.token}` },
  });
  assert.equal(deleted.status, 200);

  const again = await signIn(REVIEW_EMAIL, REVIEW_CODE);
  assert.equal(again.status, 200, "signing in after deleting used to be an internal error");
  const second = (await again.json()) as { user: { id: string } };
  assert.notEqual(second.user.id, first.user.id, "a new account, not the deleted one back");
});

test("the demo account is filled once with booked travel, and again only if emptied", options, async () => {
  assert.equal(await seedReviewAccount(), "seeded");
  assert.equal(await seedReviewAccount(), "already_seeded");

  const user = await queryOne<{ id: string }>(
    `SELECT id FROM users WHERE email = $1 AND deleted_at IS NULL`,
    [REVIEW_EMAIL],
  );
  const counts = await queryOne<{ journeys: number; handAdded: number; upcoming: number }>(
    `SELECT (SELECT count(*)::int FROM journeys WHERE owner_id = $1 AND deleted_at IS NULL) AS journeys,
            (SELECT count(*)::int FROM segments WHERE owner_id = $1 AND evidence = 'self_reported') AS "handAdded",
            (SELECT count(*)::int FROM segments WHERE owner_id = $1 AND scheduled_departure > now()) AS upcoming`,
    [user!.id],
  );
  assert.ok(counts!.journeys >= 3);
  assert.equal(counts!.handAdded, 0, "backed by bookings, so everything counts");
  assert.ok(counts!.upcoming >= 1, "something coming up, for the calendar and the countdown");

  await query(`UPDATE journeys SET deleted_at = now() WHERE owner_id = $1`, [user!.id]);
  assert.equal(await seedReviewAccount(), "seeded", "a reviewer who deleted everything leaves it full for the next");
});
