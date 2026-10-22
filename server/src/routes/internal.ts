import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { Hono, type Context } from "hono";
import { internalStats, statsCsv } from "../domain/internal-stats.ts";

/**
 * The team's data bank: the figures in `internal-stats.ts`, as a page and as JSON or CSV.
 *
 * Not linked from anywhere and not for anyone outside the team. The page itself holds no
 * figures — it asks for the team key and fetches them with it — and every request for
 * figures without that key is answered exactly as a path that does not exist is, so the
 * door is not even confirmed to be there. The key is `INTERNAL_STATS_TOKEN`; unset, there
 * are no figures for anybody.
 */
export const internal = new Hono();

const PAGE = readFileSync(new URL("./internal-page.html", import.meta.url), "utf8");

function allowed(c: Context): boolean {
  const expected = process.env.INTERNAL_STATS_TOKEN ?? "";
  const given = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (expected.length < 32 || !given) return false;
  // Digests, so both sides are one length and the comparison takes one time.
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** "2026", or "all" for every year; anything else is this year. */
function yearOf(c: Context): number | null {
  const raw = c.req.query("year");
  if (raw === "all") return null;
  const year = Number(raw);
  return Number.isInteger(year) && year >= 1950 && year <= 2200 ? year : new Date().getUTCFullYear();
}

const PRIVATE = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
};

internal.get("/", (c) =>
  c.html(PAGE, 200, {
    ...PRIVATE,
    "content-security-policy":
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  }));

internal.get("/stats", async (c) => {
  if (!allowed(c)) return c.json({ error: "not_found" }, 404);
  return c.json(await internalStats(yearOf(c)), 200, PRIVATE);
});

internal.get("/stats.csv", async (c) => {
  if (!allowed(c)) return c.json({ error: "not_found" }, 404);
  const year = yearOf(c);
  return c.body(statsCsv(await internalStats(year)), 200, {
    ...PRIVATE,
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="treyn-figures-${year ?? "all"}.csv"`,
  });
});
