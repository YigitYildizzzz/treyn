/**
 * What travel cost, added up.
 *
 * Four decisions here each change the answer, so each is written down.
 *
 * **Each payment is counted once.** A return ticket is one charge covering two flights.
 * Summing by record would count it twice; summing by payment counts what actually left
 * the account.
 *
 * **Each payment is converted at its own day's rate.** A trip with a lira flight bought in
 * January and a euro hotel booked in March is added up as what each cost when it was paid
 * — not all at one rate, which would describe a trip nobody took.
 *
 * **A year is the year you travelled, not the year you paid.** This is a travel archive:
 * "what did my 2025 trips cost" is the question, and a ticket bought in December for a
 * January flight belongs to the January trip.
 *
 * **Miles are never added to money.** There is no true exchange rate for a mile, and a
 * total that invents one is a total nobody can check.
 */
import { query } from "../db.ts";
import { convert, EUR_RATE } from "./money.ts";
import { rateOn, RateBook } from "./payments.ts";

export interface Money {
  currency: string;
  amountMinor: number;
}

export interface MilesTotal {
  program: string | null;
  miles: number;
}

export interface TripSpend {
  journeyId: string;
  title: string;
  startsOn: string;
  then: Money | null;
  now: Money | null;
  miles: MilesTotal[];
}

export interface CountrySpend {
  country: string;
  then: Money;
  trips: number;
}

export interface YearSpend {
  year: number;
  currency: string;
  /** What it cost, each payment at the rate on the day it was paid. */
  then: Money;
  /** The same payments at today's rate. */
  now: Money;
  miles: MilesTotal[];
  trips: TripSpend[];
  byCountry: CountrySpend[];
  /** Spend per great-circle kilometre, over priced journeys only. */
  perKm: Money | null;
  pricedKm: number;
  /** Trips that year with no price recorded at all — said, so the total is not misread. */
  unpricedTrips: number;
}

interface PaymentRow {
  payment_id: string;
  journey_id: string;
  journey_title: string;
  starts_on: string;
  amount_minor: string | null;
  currency: string | null;
  paid_on: string | null;
  miles: string | null;
  miles_program: string | null;
}

/**
 * Every payment the person has, with the journey it belongs to.
 *
 * A payment covering records in one journey appears once. The DISTINCT is on the payment,
 * not the allocation, which is precisely what stops a return ticket counting twice.
 */
async function paymentsByJourney(ownerId: string): Promise<PaymentRow[]> {
  return query<PaymentRow>(
    `WITH record_journey AS (
       SELECT id, journey_id, 'segment' AS kind, scheduled_departure AS starts
         FROM segments WHERE owner_id = $1 AND deleted_at IS NULL
       UNION ALL
       SELECT id, journey_id, 'stay', check_in::timestamptz
         FROM stays WHERE owner_id = $1 AND deleted_at IS NULL
     ),
     journey_start AS (
       SELECT journey_id, min(starts) AS starts FROM record_journey GROUP BY journey_id
     )
     SELECT DISTINCT ON (p.id)
            p.id AS payment_id,
            j.id AS journey_id, j.title AS journey_title,
            to_char(js.starts, 'YYYY-MM-DD') AS starts_on,
            p.amount_minor, p.currency,
            to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on,
            p.miles, p.miles_program
       FROM payments p
       JOIN payment_allocations a ON a.payment_id = p.id
       JOIN record_journey r ON r.id = a.entity_id AND r.kind = a.entity_type
       JOIN journeys j ON j.id = r.journey_id AND j.deleted_at IS NULL
       JOIN journey_start js ON js.journey_id = j.id
      WHERE p.owner_id = $1
      ORDER BY p.id, js.starts`,
    [ownerId],
  );
}

/** Convert one payment into the display currency, at the day it was paid and at today. */
async function inCurrency(
  row: PaymentRow,
  target: string,
  book: RateBook,
): Promise<{ then: number; now: number } | null> {
  if (row.amount_minor === null || !row.currency || !row.paid_on) return null;
  const amount = Number(row.amount_minor);

  if (row.currency === target) return { then: amount, now: amount };

  const today = new Date().toISOString().slice(0, 10);
  const [fromThen, fromNow, toThen, toNow] = await Promise.all([
    rateOn(row.currency, row.paid_on, book),
    rateOn(row.currency, today, book),
    target === "EUR" ? Promise.resolve({ ...EUR_RATE, day: row.paid_on, approximate: false })
      : rateOn(target, row.paid_on, book),
    target === "EUR" ? Promise.resolve({ ...EUR_RATE, day: today, approximate: false })
      : rateOn(target, today, book),
  ]);
  // A currency the ECB never published cannot be added to anything honestly. Leaving it
  // out of a total is better than guessing it in — and `unpriced` in the response says so.
  if (!fromThen || !fromNow || !toThen || !toNow) return null;

  return {
    then: convert(amount, row.currency, fromThen, target, toThen).amountMinor,
    now: convert(amount, row.currency, fromNow, target, toNow).amountMinor,
  };
}

/** Per-journey totals. Free: this is only the sum of prices the person can already see. */
export async function spendByJourney(
  ownerId: string,
  currency: string,
): Promise<Map<string, TripSpend>> {
  const rows = await paymentsByJourney(ownerId);
  const book = new RateBook();
  const trips = new Map<string, TripSpend>();

  for (const row of rows) {
    const trip = trips.get(row.journey_id) ?? {
      journeyId: row.journey_id,
      title: row.journey_title,
      startsOn: row.starts_on,
      then: null,
      now: null,
      miles: [],
    };

    const value = await inCurrency(row, currency, book);
    if (value) {
      trip.then = { currency, amountMinor: (trip.then?.amountMinor ?? 0) + value.then };
      trip.now = { currency, amountMinor: (trip.now?.amountMinor ?? 0) + value.now };
    }
    if (row.miles) addMiles(trip.miles, row.miles_program, Number(row.miles));

    trips.set(row.journey_id, trip);
  }
  return trips;
}

/** A year of travel, added up. Plus: this is the analysis the plan is for. */
export async function spendForYear(
  ownerId: string,
  year: number,
  currency: string,
): Promise<YearSpend> {
  const allTrips = await spendByJourney(ownerId, currency);
  const trips = [...allTrips.values()]
    .filter((t) => Number(t.startsOn.slice(0, 4)) === year)
    .sort((a, b) => a.startsOn.localeCompare(b.startsOn));

  const then = trips.reduce((sum, t) => sum + (t.then?.amountMinor ?? 0), 0);
  const now = trips.reduce((sum, t) => sum + (t.now?.amountMinor ?? 0), 0);

  const miles: MilesTotal[] = [];
  for (const trip of trips) {
    for (const entry of trip.miles) addMiles(miles, entry.program, entry.miles);
  }

  const journeyIds = trips.map((t) => t.journeyId);
  const [countries, distance, travelled] = await Promise.all([
    countryOfJourneys(journeyIds),
    pricedDistance(ownerId, journeyIds),
    tripsInYear(ownerId, year),
  ]);

  const byCountry = new Map<string, CountrySpend>();
  for (const trip of trips) {
    if (!trip.then) continue;
    const country = countries.get(trip.journeyId) ?? "Unknown";
    const entry = byCountry.get(country) ?? {
      country, then: { currency, amountMinor: 0 }, trips: 0,
    };
    entry.then.amountMinor += trip.then.amountMinor;
    entry.trips += 1;
    byCountry.set(country, entry);
  }

  const priced = trips.filter((t) => t.then).length;

  return {
    year,
    currency,
    then: { currency, amountMinor: then },
    now: { currency, amountMinor: now },
    miles,
    trips,
    byCountry: [...byCountry.values()].sort((a, b) => b.then.amountMinor - a.then.amountMinor),
    // Over priced distance only. Dividing by every kilometre travelled — including the
    // trips with no price — would make travel look cheaper the less you recorded.
    perKm: distance > 0 && then > 0
      ? { currency, amountMinor: Math.round(then / distance) }
      : null,
    pricedKm: Math.round(distance),
    unpricedTrips: Math.max(travelled - priced, 0),
  };
}

function addMiles(into: MilesTotal[], program: string | null, miles: number): void {
  const existing = into.find((m) => m.program === program);
  if (existing) existing.miles += miles;
  else into.push({ program, miles });
}

/**
 * The country a trip was to.
 *
 * The first place on it that is not in the country it left from: a return trip out of
 * Istanbul was a trip to the United Kingdom, not to Türkiye. A trip that never left the
 * country — a domestic flight, a train between two cities — belongs to that country.
 */
async function countryOfJourneys(journeyIds: string[]): Promise<Map<string, string>> {
  if (journeyIds.length === 0) return new Map();
  const rows = await query<{ journey_id: string; home: string | null; away: string | null }>(
    `WITH legs AS (
       SELECT s.journey_id, s.scheduled_departure AS at, o.country AS origin, d.country AS dest
         FROM segments s
         JOIN places o ON o.id = s.origin_id
         JOIN places d ON d.id = s.destination_id
        WHERE s.journey_id = ANY($1::uuid[]) AND s.deleted_at IS NULL
       UNION ALL
       SELECT st.journey_id, st.check_in::timestamptz, NULL, p.country
         FROM stays st JOIN places p ON p.id = st.place_id
        WHERE st.journey_id = ANY($1::uuid[]) AND st.deleted_at IS NULL
     ),
     home AS (
       SELECT DISTINCT ON (journey_id) journey_id, origin AS home
         FROM legs WHERE origin IS NOT NULL ORDER BY journey_id, at
     )
     SELECT l.journey_id, h.home,
            (SELECT l2.dest FROM legs l2
              WHERE l2.journey_id = l.journey_id AND l2.dest IS NOT NULL
                AND l2.dest IS DISTINCT FROM h.home
              ORDER BY l2.at LIMIT 1) AS away
       FROM (SELECT DISTINCT journey_id FROM legs) l
       LEFT JOIN home h ON h.journey_id = l.journey_id`,
    [journeyIds],
  );
  return new Map(rows.map((r) => [r.journey_id, r.away ?? r.home ?? "Unknown"]));
}

/** Great-circle kilometres over the segments of priced journeys. */
async function pricedDistance(ownerId: string, journeyIds: string[]): Promise<number> {
  if (journeyIds.length === 0) return 0;
  const [row] = await query<{ km: string | null }>(
    `SELECT sum(
       6371 * 2 * asin(sqrt(
         power(sin(radians(d.latitude - o.latitude) / 2), 2) +
         cos(radians(o.latitude)) * cos(radians(d.latitude)) *
         power(sin(radians(d.longitude - o.longitude) / 2), 2)
       ))
     ) AS km
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.owner_id = $1 AND s.journey_id = ANY($2::uuid[]) AND s.deleted_at IS NULL
        AND o.latitude IS NOT NULL AND d.latitude IS NOT NULL`,
    [ownerId, journeyIds],
  );
  return Number(row?.km ?? 0);
}

/** How many trips started in a year, priced or not. */
async function tripsInYear(ownerId: string, year: number): Promise<number> {
  const [row] = await query<{ count: string }>(
    `WITH starts AS (
       SELECT journey_id, min(at) AS at FROM (
         SELECT journey_id, scheduled_departure AS at FROM segments
          WHERE owner_id = $1 AND deleted_at IS NULL
         UNION ALL
         SELECT journey_id, check_in::timestamptz FROM stays
          WHERE owner_id = $1 AND deleted_at IS NULL
       ) r GROUP BY journey_id
     )
     SELECT count(*) AS count FROM starts s
       JOIN journeys j ON j.id = s.journey_id AND j.deleted_at IS NULL
      WHERE extract(year FROM s.at) = $2`,
    [ownerId, year],
  );
  return Number(row?.count ?? 0);
}
