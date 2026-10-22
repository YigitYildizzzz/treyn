import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, query, queryOne, transaction } from "../src/db.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";
import { materialise } from "../src/ingest/pipeline.ts";
import { internalStats, statsCsv } from "../src/domain/internal-stats.ts";
import { internal } from "../src/routes/internal.ts";

/**
 * The team's figures, and the promises the privacy policy makes about them: nothing that
 * stands on fewer than ten travellers, nobody who objected, and nothing for anyone
 * without the team key.
 *
 * Its trips are in 2031, a year no other test travels in, so the counts are its own.
 */

const hasDatabase = Boolean(process.env.DATABASE_URL);
const options = hasDatabase ? {} : { skip: "DATABASE_URL not set" };
const YEAR = 2031;
const users: string[] = [];

async function traveller(leftOut = false): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO users (email, import_address, left_out_of_counts) VALUES ($1, $2, $3) RETURNING id`,
    [`figures-${crypto.randomUUID()}@treyn.app`, generateImportAddress(), leftOut],
  );
  users.push(row!.id);
  return row!.id;
}

async function flies(userId: string, from: [string, string], to: [string, string], day: string, cabin = "economy") {
  await transaction((tx) => materialise(tx, {
    userId, importJobId: null, source: "manual",
    records: [{
      kind: "segment", mode: "flight",
      originCity: from[0], originCode: from[1], destinationCity: to[0], destinationCode: to[1],
      departureLocal: `${day}T08:00`, arrivalLocal: `${day}T11:30`,
      carrier: "Turkish Airlines", cabinClass: cabin, seatPosition: "window",
    }],
  }));
}

before(async () => {
  if (!hasDatabase) return;
  // Ten travellers on one route: enough to be shown.
  for (let i = 0; i < 10; i++) {
    await flies(await traveller(), ["Istanbul", "IST"], ["Lisbon", "LIS"], `${YEAR}-03-${String(i + 1).padStart(2, "0")}`);
  }
  // Nine on another: one short.
  for (let i = 0; i < 9; i++) {
    await flies(await traveller(), ["Istanbul", "IST"], ["Reykjavik", "KEF"], `${YEAR}-05-${String(i + 1).padStart(2, "0")}`, "business");
  }
  // Somebody who objected, on the route that is shown.
  await flies(await traveller(true), ["Istanbul", "IST"], ["Lisbon", "LIS"], `${YEAR}-06-01`);
});

after(async () => {
  if (!hasDatabase) return;
  await query(`DELETE FROM users WHERE id = ANY($1)`, [users]);
  await closePool();
});

test("a figure stands on ten travellers or is held back", options, async () => {
  const stats = await internalStats(YEAR);
  const routes = stats.categories.find((c) => c.id === "routes-flight")!;
  assert.deepEqual(routes.rows.map((r) => [r.label, r.travellers, r.count]), [["Istanbul → Lisbon", 10, 10]]);
  assert.equal(routes.hidden, 1, "Istanbul → Reykjavik is counted as held back, never shown");

  // Business class stands on nine: it is not there to be read.
  const classes = stats.categories.find((c) => c.id === "classes-flight")!;
  assert.deepEqual(classes.rows.map((r) => r.label), ["economy"]);
  assert.equal(classes.hidden, 1);

  // Nineteen travellers in the year, but not the one who objected.
  assert.equal(stats.totals?.travellers, 19);
  assert.equal(stats.totals?.legs.flight, 19);
});

test("nothing in the figures names anyone", options, async () => {
  const csv = statsCsv(await internalStats(YEAR));
  assert.doesNotMatch(csv, /@/, "no address of any kind");
  assert.match(csv.split("\n")[0]!, /^category,mode,label,detail,travellers,count,nights$/);
  assert.match(csv, /routes-flight,flight,Istanbul → Lisbon,Türkiye → Portugal,10,10,/);
});

test("without the team key there is nothing there", options, async () => {
  const saved = process.env.INTERNAL_STATS_TOKEN;
  process.env.INTERNAL_STATS_TOKEN = "k".repeat(48);
  try {
    assert.equal((await internal.request(`/stats?year=${YEAR}`)).status, 404);
    assert.equal((await internal.request(`/stats?year=${YEAR}`, {
      headers: { authorization: `Bearer ${"x".repeat(48)}` },
    })).status, 404);
    const ok = await internal.request(`/stats.csv?year=${YEAR}`, {
      headers: { authorization: `Bearer ${"k".repeat(48)}` },
    });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("content-type") ?? "", /text\/csv/);
    assert.equal(ok.headers.get("x-robots-tag"), "noindex, nofollow");

    // No key configured: no figures for anybody, the right key included.
    process.env.INTERNAL_STATS_TOKEN = "";
    assert.equal((await internal.request(`/stats?year=${YEAR}`, {
      headers: { authorization: "Bearer " },
    })).status, 404);
  } finally {
    if (saved === undefined) delete process.env.INTERNAL_STATS_TOKEN;
    else process.env.INTERNAL_STATS_TOKEN = saved;
  }
});
