import { test, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne } from "../src/db.ts";
import { generateImportAddress, issueSessionToken } from "../src/lib/crypto.ts";
import { account } from "../src/routes/account.ts";
import { hasAcceptedCurrentTerms, TERMS_VERSION } from "../src/domain/terms.ts";

/**
 * Accepting the Terms of Use and the Privacy Policy: recorded with the version it was
 * given for, and reported to the app, which will not open until it is.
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
    [`terms-${crypto.randomUUID()}@treyn.app`, generateImportAddress()],
  );
  users.push(row!.id);
  const { token, hash } = issueSessionToken();
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [row!.id, hash],
  );
  return { id: row!.id, token };
}

async function me(token: string): Promise<{ termsAccepted: boolean }> {
  const res = await account.request("/", { headers: { authorization: `Bearer ${token}` } });
  return (await res.json()) as { termsAccepted: boolean };
}

test("an account starts without acceptance, and accepting records the current version", options, async () => {
  const someone = await person();
  assert.equal((await me(someone.token)).termsAccepted, false);

  const res = await account.request("/terms", {
    method: "POST",
    headers: { authorization: `Bearer ${someone.token}` },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { termsAccepted: true, version: TERMS_VERSION });

  assert.equal((await me(someone.token)).termsAccepted, true);
  const row = await queryOne<{ terms_version: string; accepted: boolean }>(
    `SELECT terms_version, terms_accepted_at IS NOT NULL AS accepted FROM users WHERE id = $1`,
    [someone.id],
  );
  assert.deepEqual(row, { terms_version: TERMS_VERSION, accepted: true });
});

test("acceptance of an older version does not count for the current one", () => {
  assert.equal(hasAcceptedCurrentTerms(TERMS_VERSION), true);
  assert.equal(hasAcceptedCurrentTerms("2026-01-01"), false);
  assert.equal(hasAcceptedCurrentTerms(null), false);
});

test("without a session nothing is recorded", options, async () => {
  const res = await account.request("/terms", { method: "POST" });
  assert.equal(res.status, 401);
});
