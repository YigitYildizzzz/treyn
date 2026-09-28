import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { decidePlan, resolvePlan, resolveSession } from "../src/auth.ts";
import { FAMILY_SEATS } from "../src/domain/family.ts";
import { quotaPeriodFor } from "../src/domain/quota-service.ts";
import { FIRST_MONTH_777_ALLOWANCE, MONTHLY_ALLOWANCE } from "../src/domain/quota.ts";
import { failAndRefundForTest } from "../src/queue/handlers.ts";
import { family } from "../src/routes/family.ts";
import { account } from "../src/routes/account.ts";
import { inbound } from "../src/routes/inbound.ts";

/**
 * Family sharing: one 777, up to five more people, one allowance.
 *
 * What these hold to: a member gets 777 while — and only while — the owner has it; nobody
 * gets into a family without a code the owner sent; a family is never bigger than its
 * seats; and every document anybody in it forwards comes out of the one pool, and goes
 * back into it when the failure was ours.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const SECRET = `family-test-${"s".repeat(32)}`;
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

interface Person { id: string; address: string; token: string }

async function person(productId?: string): Promise<Person> {
  const address = generateImportAddress();
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address, ai_consent_at) VALUES ($1, $2, now()) RETURNING id`,
    [`family-${crypto.randomUUID()}@treyn.app`, address],
  );
  users.push(row!.id);
  if (productId) await subscribe(row!.id, productId);
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [row!.id, hash],
  );
  return { id: row!.id, address, token };
}

async function subscribe(userId: string, productId: string): Promise<void> {
  const transactionId = `family-${crypto.randomUUID()}`;
  await query(
    `INSERT INTO entitlements
       (user_id, store, product_id, state, valid_until, transaction_id, original_transaction_id)
     VALUES ($1, 'apple', $2, 'active', now() + interval '30 days', $3, $3)`,
    [userId, productId, transactionId],
  );
}

async function call(who: Person, method: string, path: string, body?: unknown) {
  const response = await family.request(path, {
    method,
    headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function invite(owner: Person): Promise<string> {
  const created = await call(owner, "POST", "/invites");
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.code as string;
}

async function join(member: Person, code: string) {
  return call(member, "POST", "/join", { code });
}

async function forward(to: Person, subject: string) {
  const raw = JSON.stringify({
    OriginalRecipient: to.address,
    From: "bookings@example.com",
    Subject: subject,
    TextBody: `Booking confirmation ${subject} ${crypto.randomUUID()}`,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", SECRET).update(`${timestamp}.${raw}`).digest("hex");
  const response = await inbound.request("/email", {
    method: "POST",
    headers: { "content-type": "application/json", "x-treyn-signature": signature, "x-treyn-timestamp": timestamp },
    body: raw,
  });
  return (await response.json()) as { importJobId: string; held: boolean; imports: Array<{ id: string; held: boolean }> };
}

async function used(accountId: string): Promise<number> {
  const { period } = await quotaPeriodFor(accountId);
  const row = await queryOne<{ used: number }>(
    `SELECT used FROM quota_usage WHERE user_id = $1 AND period_start = $2`,
    [accountId, period],
  );
  return row?.used ?? 0;
}

// ---------------------------------------------------------------- the plan

test("the family's 777 decides only when it is better than your own", () => {
  const entitlement = (product_id: string) => ({ product_id, store: "apple", valid_until: null });
  const family = (product: string) => ({ family_owner_id: "owner", family_entitlements: [entitlement(product)] });

  assert.deepEqual(decidePlan({ entitlements: null, ...family("tier777_yearly") }),
    { plan: "tier777", familyOwnerId: "owner" });
  assert.deepEqual(decidePlan({ entitlements: [entitlement("plus_monthly")], ...family("tier777_yearly") }),
    { plan: "tier777", familyOwnerId: "owner" }, "Plus of your own is not better than the family's 777");
  assert.deepEqual(decidePlan({ entitlements: [entitlement("tier777_monthly")], ...family("tier777_yearly") }),
    { plan: "tier777", familyOwnerId: null }, "777 of your own is spent from your own allowance");
  assert.deepEqual(decidePlan({ entitlements: [entitlement("plus_yearly")], ...family("plus_yearly") }),
    { plan: "plus", familyOwnerId: null }, "an owner on Plus shares nothing");
  assert.deepEqual(decidePlan({ entitlements: null, family_owner_id: "owner", family_entitlements: null }),
    { plan: "member", familyOwnerId: null });
});

test("a member is on 777 while the owner is, and not a moment after", options, async () => {
  const owner = await person("tier777_yearly");
  const member = await person();

  const joined = await join(member, await invite(owner));
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  assert.equal(joined.body.role, "member");
  assert.deepEqual(await resolveSession(member.token).then((u) => [u?.plan, u?.familyOwnerId]), ["tier777", owner.id]);

  const view = (await (await account.request("/", { headers: { authorization: `Bearer ${member.token}` } })).json()) as {
    plan: string; planSource: string; planRenewsAt: string | null;
  };
  assert.equal(view.plan, "tier777");
  assert.equal(view.planSource, "family");
  assert.equal(view.planRenewsAt, null, "nothing of the member's own renews");

  await query(`UPDATE entitlements SET state = 'expired' WHERE user_id = $1`, [owner.id]);
  assert.equal((await resolvePlan(member.id)).plan, "member", "the owner's 777 ended, and so did the member's");
  assert.equal((await call(member, "GET", "/")).body.active, false);
});

// ---------------------------------------------------------------- getting in

test("an invitation is single-use, expires, and cannot be your own", options, async () => {
  const owner = await person("tier777_yearly");
  const code = await invite(owner);

  assert.equal((await join(owner, code)).body.error, "own_invite");
  assert.equal((await join(await person(), code.toLowerCase().replace(/(.{4})/, "$1-"))).status, 200,
    "typed in lower case with a dash, as people do");
  assert.equal((await join(await person(), code)).body.error, "invite_used");
  assert.equal((await join(await person(), "ZZZZZZZZ")).body.error, "invite_not_found");

  const stale = await invite(owner);
  await query(`UPDATE family_invites SET expires_at = now() - interval '1 minute' WHERE code = $1`, [stale]);
  assert.equal((await join(await person(), stale)).body.error, "invite_expired");
});

test("only somebody paying for 777 themselves can share it", options, async () => {
  const plus = await person("plus_yearly");
  assert.equal((await call(plus, "POST", "/invites")).body.error, "not_eligible");

  const owner = await person("tier777_yearly");
  const member = await person();
  await join(member, await invite(owner));
  assert.equal((await call(member, "POST", "/invites")).body.error, "not_eligible", "no families of families");

  const other = await person("tier777_yearly");
  assert.equal((await join(member, await invite(other))).body.error, "already_in_family");
  assert.equal((await join(owner, await invite(other))).body.error, "has_own_777");

  // Once 777 lapses, the codes already sent admit nobody.
  const lapsed = await person("tier777_yearly");
  const code = await invite(lapsed);
  await query(`UPDATE entitlements SET state = 'expired' WHERE user_id = $1`, [lapsed.id]);
  assert.equal((await join(await person(), code)).body.error, "family_inactive");
});

test("five seats, counting invitations nobody has answered yet", options, async () => {
  const owner = await person("tier777_yearly");
  const codes = [];
  for (let i = 0; i < FAMILY_SEATS; i++) codes.push(await invite(owner));
  assert.equal((await call(owner, "POST", "/invites")).body.error, "family_full");

  // Withdrawing one frees its seat.
  assert.equal((await call(owner, "DELETE", `/invites/${codes[0]}`)).status, 200);
  assert.equal((await call(owner, "POST", "/invites")).status, 201);

  const view = await call(owner, "GET", "/");
  assert.equal(view.body.role, "owner");
  assert.equal(view.body.seatsLeft, 0);
});

test("invitations made at the same moment cannot share the last seat", options, async () => {
  const owner = await person("tier777_yearly");
  for (let i = 0; i < FAMILY_SEATS - 1; i++) await invite(owner);
  const results = await Promise.all([1, 2, 3].map(() => call(owner, "POST", "/invites")));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
});

// ---------------------------------------------------------------- one pool

test("everybody's forwards come out of the owner's allowance, and refunds go back to it", options, async () => {
  const owner = await person("tier777_yearly");
  const member = await person();
  await join(member, await invite(owner));

  await forward(owner, "owner's booking");
  const sent = await forward(member, "member's booking");
  assert.equal(await used(owner.id), 2, "one pool");
  assert.equal(await used(member.id), 0, "the member's own allowance is untouched");

  const charged = await queryOne<{ quota_account_id: string }>(
    `SELECT quota_account_id FROM import_jobs WHERE id = $1`,
    [sent.importJobId],
  );
  assert.equal(charged?.quota_account_id, owner.id);

  await failAndRefundForTest(sent.importJobId, "our reader fell over");
  assert.equal(await used(owner.id), 1, "given back to the pool it came out of");
});

test("a member sees the family's count, not an allowance of their own", options, async () => {
  const owner = await person("tier777_yearly");
  const member = await person();
  await join(member, await invite(owner));
  await forward(owner, "owner's");

  const body = (await (await account.request("/", { headers: { authorization: `Bearer ${member.token}` } })).json()) as {
    quota: { used: number; allowance: number; sharedWithFamily: boolean };
  };
  assert.equal(body.quota.used, 1);
  assert.equal(body.quota.sharedWithFamily, true);
});

test("777's first month reads 500, once, for the whole family", options, async () => {
  const owner = await person("tier777_yearly");
  const member = await person();
  await join(member, await invite(owner));

  const first = await quotaPeriodFor(member.id);
  assert.equal(first.accountId, owner.id);
  assert.equal(first.firstMonth, true);
  assert.equal(first.allowance, FIRST_MONTH_777_ALLOWANCE);

  const later = await quotaPeriodFor(member.id, new Date(Date.now() + 40 * 86_400_000));
  assert.equal(later.firstMonth, false);
  assert.equal(later.allowance, MONTHLY_ALLOWANCE.tier777);

  // Coming back to 777 after it lapsed does not make another first month.
  await query(`UPDATE users SET history_import_period = history_import_period - 400 WHERE id = $1`, [owner.id]);
  assert.equal((await quotaPeriodFor(owner.id)).allowance, MONTHLY_ALLOWANCE.tier777);

  // And nobody who is not on 777 gets one at all.
  const plus = await person("plus_yearly");
  assert.equal((await quotaPeriodFor(plus.id)).allowance, MONTHLY_ALLOWANCE.plus);
});

// ---------------------------------------------------------------- getting out

test("leaving, being removed, and the owner's account going", options, async () => {
  const owner = await person("tier777_yearly");
  const a = await person();
  const b = await person();
  const c = await person();
  await join(a, await invite(owner));
  await join(b, await invite(owner));
  await join(c, await invite(owner));

  assert.equal((await call(a, "POST", "/leave")).status, 200);
  assert.equal((await resolvePlan(a.id)).plan, "member");

  assert.equal((await call(owner, "DELETE", `/members/${b.id}`)).status, 200);
  assert.equal((await resolvePlan(b.id)).plan, "member");
  assert.equal((await call(b, "DELETE", `/members/${c.id}`)).status, 404, "only the owner removes anybody");

  const deleted = await account.request("/delete", { method: "POST", headers: { authorization: `Bearer ${owner.token}` } });
  assert.equal(deleted.status, 200);
  assert.equal((await resolvePlan(c.id)).plan, "member");
  assert.equal((await call(c, "GET", "/")).body.role, "none", "the family went with the account");
});
