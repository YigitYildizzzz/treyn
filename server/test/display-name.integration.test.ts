import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { account } from "../src/routes/account.ts";

/**
 * The name on the card: set through the account, tidied, refused when there is nothing
 * printable, and marked on the person's Wallet passes so the next refresh prints it.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const users: string[] = [];

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
  await closePool();
});

async function person(): Promise<{ id: string; token: string }> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`name-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );
  users.push(row!.id);
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [row!.id, hash],
  );
  return { id: row!.id, token };
}

function setName(token: string, displayName: unknown, locale?: string) {
  return account.request("/name", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ displayName, locale }),
  });
}

test("the name is kept tidied and the account reports it", options, async () => {
  const someone = await person();
  const res = await setName(someone.token, "  Yiğit   Yıldız ");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { displayName: "Yiğit Yıldız" });

  const me = await account.request("/", { headers: { authorization: `Bearer ${someone.token}` } });
  assert.equal(((await me.json()) as { displayName: string }).displayName, "Yiğit Yıldız");
});

test("the phone's language is kept with the name", options, async () => {
  const someone = await person();
  assert.equal((await setName(someone.token, "Ali Demir", "tr")).status, 200);
  const row = await queryOne<{ name_locale: string | null }>(
    `SELECT name_locale FROM users WHERE id = $1`,
    [someone.id],
  );
  assert.equal(row?.name_locale, "tr");
});

test("nothing printable is refused and the old name stays", options, async () => {
  const someone = await person();
  await setName(someone.token, "Ada Lovelace");
  for (const bad of ["", "   ", "...", 42]) {
    const res = await setName(someone.token, bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  const row = await queryOne<{ display_name: string }>(
    `SELECT display_name FROM users WHERE id = $1`,
    [someone.id],
  );
  assert.equal(row?.display_name, "Ada Lovelace");
});

test("a new name marks the person's Wallet pass changed", options, async () => {
  const someone = await person();
  const serial = crypto.randomUUID();
  await query(
    `INSERT INTO wallet_passes (user_id, platform, external_id, serial_number, updated_at)
     VALUES ($1, 'apple', $2, $2, now() - interval '1 day')`,
    [someone.id, serial],
  );
  const before = await queryOne<{ updated_at: Date }>(
    `SELECT updated_at FROM wallet_passes WHERE serial_number = $1`,
    [serial],
  );

  assert.equal((await setName(someone.token, "Ada Lovelace")).status, 200);

  const afterwards = await queryOne<{ updated_at: Date }>(
    `SELECT updated_at FROM wallet_passes WHERE serial_number = $1`,
    [serial],
  );
  assert.ok(afterwards!.updated_at > before!.updated_at, "the pass should read as updated");
});

test("without a session nothing is set", options, async () => {
  const res = await account.request("/name", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Nobody" }),
  });
  assert.equal(res.status, 401);
});
