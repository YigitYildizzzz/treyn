/**
 * Load euro reference rates from the European Central Bank.
 *
 * Public data, no key, no rate limit, published every TARGET business day since January
 * 1999. Everything is quoted against the euro, which makes any pair two lookups and a
 * division.
 *
 * Run with `--history` once to backfill everything, and with no arguments afterwards to
 * pick up the last ninety days. A past day's rate never changes, so the upsert is a
 * no-op for everything already stored and the daily run writes one row per currency.
 *
 * This is the whole cost of the feature: one download a day, and no external call while
 * anybody is looking at a screen.
 */
import { query } from "../src/db.ts";

const DAILY = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml";
const HISTORY = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml";

interface DayRates {
  day: string;
  rates: Array<{ currency: string; rate: number }>;
}

/**
 * Pull the rates out of the ECB's XML.
 *
 * Parsed with a regular expression rather than an XML library, which is usually the wrong
 * instinct — it is fine here because the document is machine-generated, flat, and has had
 * the same three-attribute shape for twenty-five years. A dependency to read it would be
 * more surface than the thing it reads.
 */
function parse(xml: string): DayRates[] {
  const days: DayRates[] = [];
  const dayPattern = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]\s*>([\s\S]*?)<\/Cube>/g;
  const ratePattern = /<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]\s*\/?>/g;

  for (const dayMatch of xml.matchAll(dayPattern)) {
    const [, day, body] = dayMatch;
    const rates: DayRates["rates"] = [];
    for (const rateMatch of body!.matchAll(ratePattern)) {
      const rate = Number(rateMatch[2]);
      // "N/A" appears for currencies that were not published that day — a withdrawn one,
      // or a market holiday. Skipped rather than stored as zero, which would divide.
      if (Number.isFinite(rate) && rate > 0) {
        rates.push({ currency: rateMatch[1]!, rate });
      }
    }
    if (rates.length > 0) days.push({ day: day!, rates });
  }
  return days;
}

export async function loadRates(full = false): Promise<{ days: number; rows: number }> {
  const response = await fetch(full ? HISTORY : DAILY);
  if (!response.ok) {
    throw new Error(`ECB returned ${response.status}`);
  }
  const days = parse(await response.text());

  let rows = 0;
  for (const { day, rates } of days) {
    // One statement per day rather than per rate: a full backfill is six thousand days
    // and a million rows, and a round trip each would take hours.
    const currencies = rates.map((r) => r.currency);
    const values = rates.map((r) => r.rate);
    const written = await query(
      `INSERT INTO fx_rates (day, currency, rate)
       SELECT $1::date, c, v
         FROM unnest($2::text[], $3::numeric[]) AS t(c, v)
       ON CONFLICT (day, currency) DO NOTHING`,
      [day, currencies, values],
    );
    rows += written.length || rates.length;
  }

  return { days: days.length, rows };
}

/**
 * Whether the table is too shallow to price the purchases people will enter.
 *
 * Someone recording a flight they bought in 2019 needs 2019's rate. A fresh database has
 * none, and a ninety-day window would silently fail to price most of an archive — so the
 * first run backfills itself rather than waiting for somebody to remember the flag.
 */
async function needsBackfill(): Promise<boolean> {
  const [row] = await query<{ earliest: string | null }>(
    `SELECT to_char(min(day), 'YYYY-MM-DD') AS earliest FROM fx_rates`,
  );
  if (!row?.earliest) return true;
  // Anything that does not reach back several years cannot price a real travel history.
  return row.earliest > "2015-01-01";
}

const isEntrypoint = process.argv[1]?.endsWith("fetch-fx.ts");
if (isEntrypoint) {
  const full = process.argv.includes("--history") || (await needsBackfill());
  try {
    const { days } = await loadRates(full);
    console.log(`[fx] loaded ${days} day(s) of rates${full ? " (full history)" : ""}`);
  } catch (error) {
    // A missed update is not an emergency: yesterday's rate is still the right rate for
    // every purchase made before yesterday, which is all of them.
    console.error("[fx] failed:", (error as Error).message);
    process.exitCode = 1;
  } finally {
    const { closePool } = await import("../src/db.ts");
    await closePool();
  }
}
