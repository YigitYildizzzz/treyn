/**
 * A flight by its number and day, and an aircraft by its registration.
 *
 * In the order that costs least and tells most: the person's own flights on that number;
 * then the bookings other people forwarded, when at least two of them flew it — only its
 * route and its usual times, never who flew it, and never anybody who asked not to be
 * counted; then AeroDataBox, paid per call, so its answers are kept and nobody may ask it
 * more than DAILY_LOOKUPS times a day, nor everybody together more than MONTHLY_LOOKUPS
 * times a month.
 */
import { query, queryOne } from "../db.ts";
import { resolvePlace } from "./places.ts";
import {
  aeroDataBoxConfigured, aircraftByRegistration, flightsByNumber, flightsByRegistration,
  type ProviderAircraft, type ProviderFlight,
} from "../connectors/aerodatabox.ts";

export const DAILY_LOOKUPS = 20;
const MONTHLY_LOOKUPS = Number(process.env.AERODATABOX_MONTHLY_CALLS) || 2000;

/** "TK 1343", "tk1343" and "TK-1343" are TK1343; anything that is not a flight number, null. */
export function flightNumber(raw: string): string | null {
  const number = raw.toUpperCase().replace(/[\s-]/g, "");
  return /^[A-Z0-9]{2}[A-Z]?\d{1,4}[A-Z]?$/.test(number) ? number : null;
}

/** "TC-LTA", "tc lta": the letters and digits of a registration, upper case. */
export function registrationKey(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export interface PlaceAnswer { city: string; code: string | null; country: string | null }

export interface FoundFlight {
  /** Whose word it is: the person's own flights, other people's bookings, or AeroDataBox. */
  source: "yours" | "bookings" | "aerodatabox";
  number: string;
  carrier: string | null;
  origin: PlaceAnswer;
  destination: PlaceAnswer;
  departureLocal: string;
  arrivalLocal: string;
  aircraft: { registration: string | null; model: string | null } | null;
}

export type FlightAnswer = { flight: FoundFlight } | { error: "not_found" | "limit" };

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** A flight as the archive has seen it on that number, within half a year of the day. */
async function fromArchive(number: string, day: string, ownerId: string | null) {
  return queryOne<{
    from_city: string; from_code: string | null; from_country: string | null;
    to_city: string; to_code: string | null; to_country: string | null;
    departs: string; arrives: string; days: number; carrier: string | null;
  }>(
    `SELECT o.city AS from_city, o.code AS from_code, o.country AS from_country,
            d.city AS to_city, d.code AS to_code, d.country AS to_country,
            to_char(s.scheduled_departure_local, 'HH24:MI') AS departs,
            to_char(s.scheduled_arrival_local, 'HH24:MI') AS arrives,
            (s.scheduled_arrival_local::date - s.scheduled_departure_local::date) AS days,
            max(s.carrier) AS carrier,
            count(DISTINCT s.owner_id) AS travellers, count(*) AS legs,
            max(s.scheduled_departure_local) AS latest
       FROM segments s
       JOIN users u ON u.id = s.owner_id
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.mode = 'flight' AND s.deleted_at IS NULL
        AND upper(regexp_replace(coalesce(s.service_code, ''), '[\\s-]', '', 'g')) = $1
        AND s.scheduled_departure_local BETWEEN ($2::date - 180) AND ($2::date + 180)
        AND (CASE WHEN $3::uuid IS NULL
                  THEN s.evidence IN ('document_supported', 'provider_confirmed') AND NOT u.left_out_of_counts
                  ELSE s.owner_id = $3::uuid END)
        -- Times nobody gave are no answer to "when does it leave".
        AND NOT EXISTS (SELECT 1 FROM field_evidence fe
                         WHERE fe.entity_type = 'segment' AND fe.entity_id = s.id
                           AND fe.field IN ('departure_local', 'arrival_local') AND fe.confidence < 0.5)
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9
     HAVING $3::uuid IS NOT NULL OR count(DISTINCT s.owner_id) >= 2
      ORDER BY travellers DESC, legs DESC, latest DESC
      LIMIT 1`,
    [number, day, ownerId],
  );
}

/** A place as the archive names it: an airport code gives the city the rest of TREYN uses. */
function place(code: string | null, city: string | null): PlaceAnswer | null {
  const known = resolvePlace({ city: code ? null : city, code });
  if (known?.located) return { city: known.city, code: known.code, country: known.country };
  return city ? { city, code, country: null } : null;
}

/** Whether this person, and everybody together, may still ask the paid service today. */
async function mayAsk(userId: string): Promise<boolean> {
  const counts = await queryOne<{ today: number; month: number }>(
    `SELECT count(*) FILTER (WHERE user_id = $1 AND asked_at > now() - interval '1 day')::int AS today,
            count(*) FILTER (WHERE asked_at > date_trunc('month', now()))::int AS month
       FROM flight_lookups WHERE asked_at > least(now() - interval '1 day', date_trunc('month', now()))`,
    [userId],
  );
  return (counts?.today ?? 0) < DAILY_LOOKUPS && (counts?.month ?? 0) < MONTHLY_LOOKUPS;
}

/**
 * The paid service's answer to one question, kept: a day that has passed for a month, its
 * schedule settled; one still to come for six hours, since timetables move.
 */
async function cached<T>(userId: string, key: string, settled: boolean, ask: () => Promise<T | null>):
  Promise<{ value: T | null } | { limit: true }> {
  const kept = await queryOne<{ body: T | null }>(
    `SELECT body FROM flight_data_cache
      WHERE key = $1 AND fetched_at > now() - $2::interval`,
    [key, settled ? "30 days" : "6 hours"],
  );
  if (kept) return { value: kept.body };
  if (!(await mayAsk(userId))) return { limit: true };
  await query(`INSERT INTO flight_lookups (user_id) VALUES ($1)`, [userId]);
  const value = await ask();
  await query(
    `INSERT INTO flight_data_cache (key, body) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET body = EXCLUDED.body, fetched_at = now()`,
    [key, JSON.stringify(value)],
  );
  return { value };
}

const today = () => new Date().toISOString().slice(0, 10);

export async function lookUpFlight(userId: string, number: string, day: string): Promise<FlightAnswer> {
  for (const [source, owner] of [["yours", userId], ["bookings", null]] as const) {
    const seen = await fromArchive(number, day, owner);
    if (seen) {
      return {
        flight: {
          source, number, carrier: seen.carrier,
          origin: { city: seen.from_city, code: seen.from_code, country: seen.from_country },
          destination: { city: seen.to_city, code: seen.to_code, country: seen.to_country },
          departureLocal: `${day}T${seen.departs}`,
          arrivalLocal: `${addDays(day, Number(seen.days))}T${seen.arrives}`,
          aircraft: null,
        },
      };
    }
  }

  if (!aeroDataBoxConfigured()) return { error: "not_found" };
  const asked = await cached<ProviderFlight[]>(userId, `number:${number}:${day}`, day < today(),
    () => flightsByNumber(number, day));
  if ("limit" in asked) return { error: "limit" };
  const flights = asked.value ?? [];
  const flight = flights.find((f) => f.departureLocal?.startsWith(day)) ?? flights[0];
  const origin = flight && place(flight.from.code, flight.from.city);
  const destination = flight && place(flight.to.code, flight.to.city);
  if (!flight?.departureLocal || !flight.arrivalLocal || !origin || !destination) return { error: "not_found" };
  return {
    flight: {
      source: "aerodatabox", number, carrier: flight.airline, origin, destination,
      departureLocal: flight.departureLocal, arrivalLocal: flight.arrivalLocal, aircraft: flight.aircraft,
    },
  };
}

export interface AircraftAnswer {
  registration: string;
  /** What it is, from AeroDataBox; null without it, or when it does not know the aircraft. */
  details: ProviderAircraft | null;
  /** The person's own flights on it, newest first. */
  yours: Array<{ id: string; journeyId: string; day: string; number: string | null; from: string; to: string }>;
  /** Where it has flown this past week, from AeroDataBox. */
  recent: Array<{ day: string; number: string; from: string | null; to: string | null }>;
  /** True when the paid service was not asked because the day's or month's lookups ran out. */
  limited: boolean;
}

export async function lookUpAircraft(userId: string, raw: string): Promise<AircraftAnswer> {
  const key = registrationKey(raw);
  const yours = await query<{ id: string; journey_id: string; day: string; number: string | null; from: string; to: string }>(
    `SELECT s.id, s.journey_id, to_char(s.scheduled_departure_local, 'YYYY-MM-DD') AS day,
            s.service_code AS number, o.city AS from, d.city AS to
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.owner_id = $1 AND s.deleted_at IS NULL
        AND upper(regexp_replace(coalesce(s.aircraft_registration, ''), '[^A-Za-z0-9]', '', 'g')) = $2
      ORDER BY s.scheduled_departure DESC
      LIMIT 100`,
    [userId, key],
  );
  const answer: AircraftAnswer = {
    registration: raw.trim().toUpperCase(),
    details: null,
    yours: yours.map((r) => ({ id: r.id, journeyId: r.journey_id, day: r.day, number: r.number, from: r.from, to: r.to })),
    recent: [],
    limited: false,
  };
  if (!aeroDataBoxConfigured() || key.length < 3) return answer;

  const details = await cached<ProviderAircraft>(userId, `aircraft:${key}`, true,
    () => aircraftByRegistration(answer.registration));
  if ("limit" in details) return { ...answer, limited: true };
  answer.details = details.value;
  if (details.value?.registration) answer.registration = details.value.registration;

  const end = today();
  const start = addDays(end, -6);
  const recent = await cached<ProviderFlight[]>(userId, `reg:${key}:${end}`, false,
    () => flightsByRegistration(answer.registration, start, end));
  if ("limit" in recent) return { ...answer, limited: true };
  answer.recent = (recent.value ?? [])
    .filter((f) => f.departureLocal)
    .map((f) => ({
      day: f.departureLocal!.slice(0, 10),
      number: f.number,
      from: place(f.from.code, f.from.city)?.city ?? f.from.code,
      to: place(f.to.code, f.to.city)?.city ?? f.to.code,
    }))
    .sort((a, b) => b.day.localeCompare(a.day));
  return answer;
}
