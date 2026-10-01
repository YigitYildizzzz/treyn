import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { memberNumberFor } from "../src/domain/member-number.ts";
import { generateMemberNumber } from "../src/wallet/pass.ts";

/**
 * One member number per person, printed on the card in the app and on the Wallet pass.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const users: string[] = [];

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
  await closePool();
});

async function person(): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address) VALUES ($1, $2) RETURNING id`,
    [`member-${crypto.randomUUID().slice(0, 8)}@example.com`, generateImportAddress()],
  );
  users.push(row!.id);
  return row!.id;
}

test("a number is given the first time and never changes", options, async () => {
  const id = await person();
  const first = await memberNumberFor(id);
  assert.match(first, /^\d{4} \d{4} \d{4}$/);
  assert.equal(await memberNumberFor(id), first);
});

test("two people never share a number", options, async () => {
  const [a, b] = [await person(), await person()];
  assert.notEqual(await memberNumberFor(a), await memberNumberFor(b));
});

test("a number someone already has is the one they keep", options, async () => {
  const id = await person();
  const kept = generateMemberNumber();
  await query(`UPDATE users SET member_number = $2 WHERE id = $1`, [id, kept]);
  assert.equal(await memberNumberFor(id), kept);
});
