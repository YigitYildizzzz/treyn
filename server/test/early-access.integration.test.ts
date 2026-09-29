import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { closePool, query, queryOne } from "../src/db.ts";

/**
 * The early-access list, kept where it cannot evaporate.
 *
 * Only the website can add to it, by signing what it sends; asking twice is one row; and
 * nothing it sends is trusted before the signature checks out.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };

const SECRET = `early-access-test-${"s".repeat(32)}`;
process.env.EARLY_ACCESS_SECRET = SECRET;
const { earlyAccess } = await import("../src/routes/early-access.ts");

const emails: string[] = [];

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM early_access WHERE email = ANY($1::text[])`, [emails]);
  await closePool();
});

function send(body: unknown, secret = SECRET) {
  const raw = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return earlyAccess.request("/", {
    method: "POST",
    headers: { "content-type": "application/json", "x-treyn-signature": signature, "x-treyn-timestamp": timestamp },
    body: raw,
  });
}

function address(): string {
  const email = `early-${crypto.randomUUID().slice(0, 8)}@example.com`;
  emails.push(email);
  return email;
}

test("a signed signup is kept, and asking again updates the same row", options, async () => {
  const email = address();
  const first = await send({ name: "Ayşe Yılmaz", email: email.toUpperCase(), updates: true });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { ok: true, created: true });

  const again = await send({ name: "Ayşe Y.", email, updates: false, instagram: "ayseyolda" });
  assert.deepEqual(await again.json(), { ok: true, created: false });

  const row = await queryOne<{ name: string; wants_updates: boolean; instagram: string | null }>(
    `SELECT name, wants_updates, instagram FROM early_access WHERE email = $1`,
    [email],
  );
  assert.deepEqual(row, { name: "Ayşe Y.", wants_updates: false, instagram: "ayseyolda" });
});

test("nothing unsigned, or signed with another secret, gets in", options, async () => {
  const email = address();
  const forged = await send({ name: "Somebody", email, updates: true }, `other-${"x".repeat(40)}`);
  assert.equal(forged.status, 401);

  const unsigned = await earlyAccess.request("/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Somebody", email, updates: true }),
  });
  assert.equal(unsigned.status, 401);

  const row = await queryOne(`SELECT 1 FROM early_access WHERE email = $1`, [email]);
  assert.equal(row, null);
});

test("a signed request with a broken signup is refused, not stored", options, async () => {
  const response = await send({ name: "A", email: "not-an-address", updates: true });
  assert.equal(response.status, 400);
});
