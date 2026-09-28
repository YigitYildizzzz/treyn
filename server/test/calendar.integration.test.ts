import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { materialise } from "../src/ingest/pipeline.ts";
import { account } from "../src/routes/account.ts";
import { calendar } from "../src/routes/calendar.ts";

/** The calendar feed end to end: set up from the account, read by a calendar. */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };
const users: string[] = [];

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
  await closePool();
});

async function newUser(plus: boolean): Promise<{ id: string; token: string }> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`calendar-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );
  users.push(row!.id);
  if (plus) {
    const id = `calendar-test-${crypto.randomUUID()}`;
    await query(
      `INSERT INTO entitlements (user_id, store, product_id, state, valid_until, transaction_id, original_transaction_id)
       VALUES ($1, 'apple', 'plus_yearly', 'active', now() + interval '1 year', $2, $2)`,
      [row!.id, id],
    );
  }
  const { token, hash } = issueSessionToken();
  await query(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [row!.id, hash]);
  return { id: row!.id, token };
}

const authed = (token: string, method = "GET") => ({ method, headers: { authorization: `Bearer ${token}` } });

async function feed(url: string) {
  const file = url.split("/v1/calendar/")[1]!;
  const response = await calendar.request(`/${file}`);
  return { status: response.status, type: response.headers.get("content-type"), text: await response.text() };
}

test("a Plus member's feed carries their next flight, with reminders", options, async () => {
  const user = await newUser(true);
  const departure = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  await transaction((tx) => materialise(tx, {
    userId: user.id, importJobId: null, source: "forwarded_email",
    records: [{
      kind: "segment", mode: "flight", originCity: "Istanbul", originCode: "IST",
      destinationCity: "Edinburgh", destinationCode: "EDI", serviceCode: "TK1343",
      departureLocal: `${departure}T07:15`, arrivalLocal: `${departure}T09:45`,
    }],
  }));

  const setUp = await account.request("/calendar", authed(user.token, "POST"));
  assert.equal(setUp.status, 200);
  const { url } = (await setUp.json()) as { url: string };
  assert.match(url, /^https:\/\/.+\/v1\/calendar\/[A-Za-z0-9_-]{32}\.ics$/);

  const { status, type, text } = await feed(url);
  assert.equal(status, 200);
  assert.match(type ?? "", /text\/calendar/);
  assert.ok(text.includes("SUMMARY:Flight TK1343 · Istanbul → Edinburgh"));
  assert.ok(text.includes("TRIGGER:-PT1440M") && text.includes("TRIGGER:-PT180M"));
});

test("the calendar is Plus: set-up is refused, and a lapsed plan empties the feed", options, async () => {
  const free = await newUser(false);
  const refused = await account.request("/calendar", authed(free.token, "POST"));
  assert.equal(refused.status, 402);

  const lapsed = await newUser(true);
  const { url } = (await (await account.request("/calendar", authed(lapsed.token, "POST"))).json()) as { url: string };
  await query(`UPDATE entitlements SET state = 'expired' WHERE user_id = $1`, [lapsed.id]);
  const { status, text } = await feed(url);
  assert.equal(status, 200, "the subscription keeps working");
  assert.ok(!text.includes("BEGIN:VEVENT"), "but carries nothing");
});

test("resetting the link kills the old one; nonsense tokens find nothing", options, async () => {
  const user = await newUser(true);
  const first = (await (await account.request("/calendar", authed(user.token, "POST"))).json()) as { url: string };
  const second = (await (await account.request("/calendar/reset", authed(user.token, "POST"))).json()) as { url: string };
  assert.notEqual(first.url, second.url);
  assert.equal((await feed(first.url)).status, 404);
  assert.equal((await feed(second.url)).status, 200);
  assert.equal((await calendar.request("/not-a-token.ics")).status, 404);
});
