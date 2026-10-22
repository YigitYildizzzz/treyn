/**
 * The team's own figures: where people go, how and in what, counted across every account.
 *
 * What the privacy policy promises ("Counting, without naming you") is enforced here, not
 * left to whoever reads the page: no figure fewer than ten travellers contribute to is
 * returned at all, only how many such figures were held back; nobody who objected, and no
 * team or review account, is counted; and nothing that could name a person — an email, a
 * booking reference, an import address, a name — is ever selected.
 */
import { query } from "../db.ts";

/** The smallest number of travellers a figure may stand on. See the privacy policy. */
export const MIN_TRAVELLERS = 10;

/** How many rows a category shows: the top of each list, which is what anyone looks at. */
const TOP = 50;

export interface StatsRow {
  label: string;
  /** What the label alone does not say: the country of a city, the town of a hotel. */
  detail: string | null;
  /** Different accounts behind the figure. Never below the minimum. */
  travellers: number;
  /** Legs, visits or stays, by category. */
  count: number;
  /** Nights, where a figure is about stays. */
  nights: number | null;
}

export interface StatsCategory {
  id: string;
  title: string;
  /** flight, train, bus or ferry, for a category about one way of travelling. */
  mode: string | null;
  /** What `count` counts. */
  unit: string;
  rows: StatsRow[];
  /** Figures held back for standing on fewer travellers than the minimum. */
  hidden: number;
}

export interface Stats {
  period: { year: number | null; from: string; to: string };
  minTravellers: number;
  generatedAt: string;
  /** Null when the whole period stands on fewer travellers than the minimum. */
  totals: {
    travellers: number;
    journeys: number;
    legs: Record<string, number>;
    stays: number;
    nights: number;
  } | null;
  categories: StatsCategory[];
}

const MODES = ["flight", "train", "bus", "ferry"] as const;

/** The accounts that count, and their legs and stays in the period. */
const SCOPE = `
  WITH counted AS (
    SELECT id FROM users WHERE deleted_at IS NULL AND NOT left_out_of_counts
  ),
  legs AS (
    SELECT s.owner_id, s.journey_id, s.mode::text AS mode,
           o.city AS from_city, o.country AS from_country, o.code AS from_code, o.station AS from_station,
           d.city AS to_city, d.country AS to_country, d.code AS to_code, d.station AS to_station,
           nullif(trim(s.carrier), '') AS carrier, s.cabin_class::text AS cabin, s.seat_position,
           s.scheduled_departure_local AS at
      FROM segments s
      JOIN counted u ON u.id = s.owner_id
      JOIN places o ON o.id = s.origin_id
      JOIN places d ON d.id = s.destination_id
     WHERE s.deleted_at IS NULL
       AND s.scheduled_departure_local >= $1::timestamp AND s.scheduled_departure_local < $2::timestamp
  ),
  nights AS (
    SELECT st.owner_id, st.journey_id, nullif(trim(st.property), '') AS property,
           p.city, p.country, greatest(st.check_out - st.check_in, 0) AS nights
      FROM stays st
      JOIN counted u ON u.id = st.owner_id
      JOIN places p ON p.id = st.place_id
     WHERE st.deleted_at IS NULL
       AND st.check_in >= $1::date AND st.check_in < $2::date
  )`;

interface Grouped {
  label: string | null;
  detail: string | null;
  mode: string | null;
  travellers: string;
  count: string;
  nights: string | null;
}

/** Every group, then only those standing on enough travellers, best first. */
function keep(rows: Grouped[], min: number): { rows: StatsRow[]; hidden: number } {
  const named = rows.filter((r) => r.label);
  const shown = named.filter((r) => Number(r.travellers) >= min);
  return {
    rows: shown
      .map((r) => ({
        label: r.label!,
        detail: r.detail,
        travellers: Number(r.travellers),
        count: Number(r.count),
        nights: r.nights === null ? null : Number(r.nights),
      }))
      .sort((a, b) => b.travellers - a.travellers || b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, TOP),
    hidden: named.length - shown.length,
  };
}

/** One grouped query over the period: label, detail, mode, travellers, count, nights. */
async function grouped(select: string, period: [string, string]): Promise<Grouped[]> {
  return query<Grouped>(`${SCOPE} ${select}`, period);
}

export async function internalStats(year: number | null, min = MIN_TRAVELLERS): Promise<Stats> {
  const from = year ? `${year}-01-01` : "1900-01-01";
  const to = year ? `${year + 1}-01-01` : "2200-01-01";
  const period: [string, string] = [from, to];
  const categories: StatsCategory[] = [];

  const add = (id: string, title: string, unit: string, mode: string | null, rows: Grouped[]) => {
    categories.push({ id, title, mode, unit, ...keep(rows.filter((r) => !mode || r.mode === mode), min) });
  };

  // ---------------------------------------------------------------- totals
  const [total] = await query<{
    travellers: string; journeys: string; stays: string; nights: string; legs: Record<string, number> | null;
  }>(
    `${SCOPE}
     SELECT (SELECT count(DISTINCT owner_id) FROM (SELECT owner_id FROM legs UNION SELECT owner_id FROM nights) a) AS travellers,
            (SELECT count(DISTINCT journey_id) FROM (SELECT journey_id FROM legs UNION SELECT journey_id FROM nights) j) AS journeys,
            (SELECT count(*) FROM nights) AS stays,
            (SELECT coalesce(sum(nights), 0) FROM nights) AS nights,
            (SELECT json_object_agg(mode, n) FROM (SELECT mode, count(*) AS n FROM legs GROUP BY mode) m) AS legs`,
    period,
  );
  const travellers = Number(total?.travellers ?? 0);
  const totals = travellers >= min
    ? {
        travellers,
        journeys: Number(total!.journeys),
        legs: Object.fromEntries(MODES.map((m) => [m, Number(total!.legs?.[m] ?? 0)])),
        stays: Number(total!.stays),
        nights: Number(total!.nights),
      }
    : null;

  // ---------------------------------------------------------------- where
  const arrivals = `
    SELECT owner_id, to_city AS city, to_country AS country FROM legs
    UNION ALL
    SELECT owner_id, city, country FROM nights`;
  add("cities", "Cities visited", "visits", null, await grouped(`
    SELECT city AS label, max(country) AS detail, NULL AS mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, NULL AS nights
      FROM (${arrivals}) v GROUP BY city, country`, period));
  add("countries", "Countries visited", "visits", null, await grouped(`
    SELECT country AS label, NULL AS detail, NULL AS mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, NULL AS nights
      FROM (${arrivals}) v GROUP BY country`, period));
  add("hotels", "Hotels", "stays", null, await grouped(`
    SELECT max(property) AS label, max(city) || coalesce(', ' || max(country), '') AS detail, NULL AS mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, sum(nights) AS nights
      FROM nights GROUP BY lower(property), city`, period));

  // ---------------------------------------------------------------- how
  const routes = await grouped(`
    SELECT from_city || ' → ' || to_city AS label,
           coalesce(from_country, '?') || ' → ' || coalesce(to_country, '?') AS detail, mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, NULL AS nights
      FROM legs GROUP BY mode, from_city, from_country, to_city, to_country`, period);
  const operators = await grouped(`
    SELECT max(carrier) AS label, NULL AS detail, mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, NULL AS nights
      FROM legs WHERE carrier IS NOT NULL GROUP BY mode, lower(carrier)`, period);
  const classes = await grouped(`
    SELECT cabin AS label, NULL AS detail, mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, NULL AS nights
      FROM legs WHERE cabin IS NOT NULL GROUP BY mode, cabin`, period);
  const seats = await grouped(`
    SELECT seat_position AS label, NULL AS detail, mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, NULL AS nights
      FROM legs WHERE seat_position IS NOT NULL GROUP BY mode, seat_position`, period);
  const ends = `
    SELECT owner_id, mode, from_code AS code, from_station AS station, from_city AS city FROM legs
    UNION ALL
    SELECT owner_id, mode, to_code, to_station, to_city FROM legs`;
  const airports = await grouped(`
    SELECT code AS label, max(city) AS detail, mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, NULL AS nights
      FROM (${ends}) e WHERE mode = 'flight' AND code IS NOT NULL GROUP BY mode, code`, period);
  const stations = await grouped(`
    SELECT station AS label, max(city) AS detail, mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, NULL AS nights
      FROM (${ends}) e WHERE station IS NOT NULL GROUP BY mode, station, city`, period);
  const months = await grouped(`
    SELECT to_char(at, 'YYYY-MM') AS label, NULL AS detail, mode,
           count(DISTINCT owner_id) AS travellers, count(*) AS count, NULL AS nights
      FROM legs GROUP BY mode, to_char(at, 'YYYY-MM')`, period);

  // Each title says which way of travelling it is about, so the page and the CSV need
  // nothing added to read right.
  const titles = {
    flight: { routes: "Air routes", operators: "Airlines", classes: "Classes in the air", seats: "Seats on planes", months: "Flights by month" },
    train: { routes: "Rail routes", operators: "Rail operators", classes: "Classes on trains", seats: "Seats on trains", months: "Train journeys by month" },
    bus: { routes: "Road routes", operators: "Bus and coach companies", classes: "Classes on buses", seats: "Seats on buses", months: "Bus journeys by month" },
    ferry: { routes: "Sea routes", operators: "Ferry lines", classes: "Classes at sea", seats: "Places on ferries", months: "Crossings by month" },
  } as const;
  for (const mode of MODES) add(`routes-${mode}`, titles[mode].routes, "legs", mode, routes);
  add("airports", "Airports", "departures and arrivals", "flight", airports);
  add("stations-train", "Railway stations", "departures and arrivals", "train", stations);
  add("stations-bus", "Bus stations", "departures and arrivals", "bus", stations);
  add("stations-ferry", "Ports", "departures and arrivals", "ferry", stations);
  for (const mode of MODES) {
    add(`operators-${mode}`, titles[mode].operators, "legs", mode, operators);
    add(`classes-${mode}`, titles[mode].classes, "legs", mode, classes);
    add(`seats-${mode}`, titles[mode].seats, "legs", mode, seats);
    add(`months-${mode}`, titles[mode].months, "legs", mode, months);
  }

  return {
    period: { year, from, to },
    minTravellers: min,
    generatedAt: new Date().toISOString(),
    totals,
    categories,
  };
}

/** The same figures as one CSV: a row per figure, the totals first. */
export function statsCsv(stats: Stats): string {
  const cell = (value: string | number | null) => {
    const text = value === null ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [["category", "mode", "label", "detail", "travellers", "count", "nights"].join(",")];
  if (stats.totals) {
    const t = stats.totals;
    lines.push(["totals", "", "travellers", "", t.travellers, t.travellers, ""].map(cell).join(","));
    lines.push(["totals", "", "journeys", "", t.travellers, t.journeys, ""].map(cell).join(","));
    for (const [mode, legs] of Object.entries(t.legs)) {
      lines.push(["totals", mode, "legs", "", t.travellers, legs, ""].map(cell).join(","));
    }
    lines.push(["totals", "", "stays", "", t.travellers, t.stays, t.nights].map(cell).join(","));
  }
  for (const category of stats.categories) {
    for (const row of category.rows) {
      lines.push([category.id, category.mode ?? "", row.label, row.detail, row.travellers, row.count, row.nights]
        .map(cell).join(","));
    }
  }
  return `${lines.join("\n")}\n`;
}
