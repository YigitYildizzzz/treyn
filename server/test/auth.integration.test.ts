import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { auth, AUTH_LIMITS } from "../src/routes/auth.ts";
import { closePool, query, queryOne } from "../src/db.ts";

/**
 * Sign-in, against a real Postgres.
 *
 * Six digits is only safe because of the limits around it, so the limits are what these
 * tests are for. Each one corresponds to a way the door could be left open: an oracle
 * that reveals who has an account, a code that works twice, a code that survives being
 * guessed at, an account created by someone who never proved anything.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const EMAIL = "auth-test@treyn.app";

async function cleanup() {
  await query(`DELETE FROM login_codes WHERE email LIKE 'auth-test%'`);
  await query(`DELETE FROM users WHERE email LIKE 'auth-test%'`);
}

before(async () => {
  if (hasDatabase) await cleanup();
});

after(async () => {
  if (hasDatabase) {
    await cleanup();
    await closePool();
  }
});

function post(path: string, body: unknown) {
  return auth.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** The code never leaves the server, so tests read the row the way the server wrote it. */
async function currentCodeId(email: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM login_codes WHERE email = $1 ORDER BY created_at DESC LIMIT 1`,
    [email],
  );
  return row!.id;
}

/** Brute-force the six digits against the stored hash, which is only feasible in a test. */
async function recoverCode(email: string): Promise<string> {
  const { hashLoginCode } = await import("../src/lib/crypto.ts");
  const row = await queryOne<{ code_hash: string }>(
    `SELECT code_hash FROM login_codes WHERE email = $1 ORDER BY created_at DESC LIMIT 1`,
    [email],
  );
  for (let i = 0; i < 1_000_000; i++) {
    const candidate = String(i).padStart(6, "0");
    if (hashLoginCode(email, candidate) === row!.code_hash) return candidate;
  }
  throw new Error("could not recover the issued code");
}

test("requesting a code never says whether the address has an account", options, async () => {
  const unknown = await post("/request", { email: "auth-test-nobody@treyn.app" });
  assert.equal(unknown.status, 200);

  await query(
    `INSERT INTO users (email, import_address) VALUES ($1, 'auth-test-known@in.treyn.app')`,
    ["auth-test-known@treyn.app"],
  );
  const known = await post("/request", { email: "auth-test-known@treyn.app" });
  assert.equal(known.status, 200);

  assert.deepEqual(await unknown.json(), await known.json(), "the two answers differ");
});

test("requesting a code does not create an account", options, async () => {
  await post("/request", { email: EMAIL });
  const user = await queryOne(`SELECT id FROM users WHERE email = $1`, [EMAIL]);
  assert.equal(user, null, "an unverified request created a user");
});

test("a correct code signs in, and the first sign-in creates the account", options, async () => {
  await post("/request", { email: EMAIL });
  const code = await recoverCode(EMAIL);

  const res = await post("/verify", { email: EMAIL, code });
  assert.equal(res.status, 200);

  const body = (await res.json()) as {
    token: string;
    user: { importAddress: string; termsAccepted: boolean };
  };
  assert.ok(body.token.length > 20, "no session token");
  assert.match(body.user.importAddress, /@in\.treyn\.app$/, "no import address issued");
  // A new account has accepted nothing yet: the app asks before it opens.
  assert.equal(body.user.termsAccepted, false);

  const session = await queryOne(
    `SELECT s.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = $1`,
    [EMAIL],
  );
  assert.ok(session, "no session row");
});

test("a code cannot be used twice", options, async () => {
  await query(`DELETE FROM login_codes WHERE email = $1`, [EMAIL]);
  await post("/request", { email: EMAIL });
  const code = await recoverCode(EMAIL);

  assert.equal((await post("/verify", { email: EMAIL, code })).status, 200);
  // A second device holding the same code must not also get in.
  assert.equal((await post("/verify", { email: EMAIL, code })).status, 401);
});

test("a code dies after too many wrong guesses", options, async () => {
  await query(`DELETE FROM login_codes WHERE email = $1`, [EMAIL]);
  await post("/request", { email: EMAIL });
  const code = await recoverCode(EMAIL);

  for (let i = 0; i < AUTH_LIMITS.MAX_ATTEMPTS; i++) {
    const wrong = await post("/verify", { email: EMAIL, code: "000000" === code ? "111111" : "000000" });
    assert.equal(wrong.status, 401);
  }

  // The real code is now worthless, which is the whole reason six digits is defensible.
  const late = await post("/verify", { email: EMAIL, code });
  assert.equal(late.status, 401, "the code survived being guessed at");
});

test("a code from one address does not work for another", options, async () => {
  await query(`DELETE FROM login_codes WHERE email LIKE 'auth-test%'`);
  await post("/request", { email: EMAIL });
  const code = await recoverCode(EMAIL);

  const other = await post("/verify", { email: "auth-test-other@treyn.app", code });
  assert.equal(other.status, 401, "a code crossed addresses");
});

test("an inbox cannot be flooded with codes", options, async () => {
  await query(`DELETE FROM login_codes WHERE email = $1`, [EMAIL]);
  for (let i = 0; i < AUTH_LIMITS.MAX_REQUESTS_PER_HOUR; i++) {
    assert.equal((await post("/request", { email: EMAIL })).status, 200);
  }
  const extra = await post("/request", { email: EMAIL });
  assert.equal(extra.status, 429, "the rate limit did not hold");
});

test("a malformed address or code is refused before any database work", options, async () => {
  assert.equal((await post("/request", { email: "not-an-address" })).status, 400);
  assert.equal((await post("/verify", { email: EMAIL, code: "12345" })).status, 400);
  assert.equal((await post("/verify", { email: EMAIL, code: "abcdef" })).status, 400);
});

test("addresses are normalised, so case and spacing cannot split an account", options, async () => {
  await query(`DELETE FROM login_codes WHERE email LIKE 'auth-test%'`);
  await query(`DELETE FROM users WHERE email LIKE 'auth-test%'`);

  await post("/request", { email: "  AUTH-TEST@treyn.app " });
  const stored = await queryOne<{ email: string }>(
    `SELECT email FROM login_codes ORDER BY created_at DESC LIMIT 1`,
  );
  assert.equal(stored!.email, EMAIL);

  const code = await recoverCode(EMAIL);
  const res = await post("/verify", { email: "Auth-Test@TREYN.app", code });
  assert.equal(res.status, 200, "the same person could not sign in with different casing");
});
