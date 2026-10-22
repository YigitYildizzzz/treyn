/**
 * Turning a confirmed draft into archive records.
 *
 * This runs inside the worker, inside one transaction, guarded by the outbox's
 * once-only marker — so a redelivery cannot produce a second copy of a journey.
 *
 * The recurring decision in here: when something is unknown, store the unknown and say
 * so. A missing timezone becomes UTC *with a field_evidence row recording low
 * confidence*, not a silent guess that shifts a departure by two hours and looks right.
 */

import type { Tx } from "../db.ts";
import { emit } from "../db.ts";
import { decideSameLeg, decideSameStay, type Evidence, type StoreDecision } from "../domain/dedupe.ts";
import { normalise, resolvePlace, type PlaceHint } from "../domain/places.ts";
import { zonedTimeToUtc } from "../lib/time.ts";
import type { ImportSource } from "../domain/model.ts";

export const SEAT_POSITIONS = ["window", "middle", "aisle", "cabin", "deck"] as const;
export type SeatPosition = (typeof SEAT_POSITIONS)[number];

export interface ConfirmedRecord {
  kind: "segment" | "stay";
  mode: "flight" | "train" | "bus" | "ferry" | "stay" | null;
  originCity?: string | null;
  originCode?: string | null;
  destinationCity?: string | null;
  destinationCode?: string | null;
  /** The station or port somebody chose for each end, when they chose one. */
  originStation?: string | null;
  destinationStation?: string | null;
  departureLocal?: string | null;
  arrivalLocal?: string | null;
  property?: string | null;
  checkIn?: string | null;
  checkOut?: string | null;
  carrier?: string | null;
  serviceCode?: string | null;
  /** How you travelled, normalised. See migration 016. */
  cabinClass?: string | null;
  /** The operator's own name for the fare, as written. */
  fareBrand?: string | null;
  /** The aircraft's registration — the machine, not the route. */
  aircraftRegistration?: string | null;
  /** The seat as printed: "14A", "45". */
  seat?: string | null;
  /** A train's coach or car: "7". */
  coach?: string | null;
  /** Where the seat is: window, middle, aisle — or a ferry's cabin or deck. */
  seatPosition?: SeatPosition | null;
  /** A stay's equivalent of a cabin class: "King Suite". */
  roomType?: string | null;
  lowConfidenceFields?: string[];
}

export interface MaterialiseInput {
  userId: string;
  importJobId: string | null;
  source: ImportSource;
  records: ConfirmedRecord[];
  journeyTitle?: string | null;
}

export interface MaterialiseResult {
  /** Null only when nothing was stored and there was no existing record to point at. */
  journeyId: string | null;
  /** True when these records joined a trip that already existed. */
  joinedExistingJourney: boolean;
  /** Stored by this call: new records and upgraded ones. What a booking total is spread over. */
  segmentIds: string[];
  stayIds: string[];
  /** Records the archive already held a better-backed or equal copy of. Not stored again. */
  duplicates: Array<{ index: number; kind: "segment" | "stay"; id: string; journeyId: string }>;
  /** Hand-entered records that this booking now backs. Included in the ids above. */
  upgraded: string[];
  skipped: Array<{ index: number; reason: string }>;
}

/** What storing one record did. */
interface Stored {
  id: string;
  outcome: StoreDecision;
  /** The journey the record lives in — its own, for an upgrade or a duplicate. */
  journeyId: string;
}

export async function materialise(
  tx: Tx,
  input: MaterialiseInput,
): Promise<MaterialiseResult> {
  const { userId, importJobId, source } = input;

  const { id: journeyId, joined } = await resolveJourney(tx, userId, input);
  const segmentIds: string[] = [];
  const stayIds: string[] = [];
  const duplicates: MaterialiseResult["duplicates"] = [];
  const upgraded: string[] = [];
  const skipped: MaterialiseResult["skipped"] = [];
  let inserted = 0;
  let firstExistingJourney: string | null = null;

  for (const [index, record] of input.records.entries()) {
    try {
      const ctx = { userId, journeyId, importJobId, source, record };
      const stored = record.kind === "stay" ? await insertStay(tx, ctx) : await insertSegment(tx, ctx);
      if (stored.outcome === "duplicate") {
        duplicates.push({ index, kind: record.kind, id: stored.id, journeyId: stored.journeyId });
        firstExistingJourney ??= stored.journeyId;
        continue;
      }
      (record.kind === "stay" ? stayIds : segmentIds).push(stored.id);
      if (stored.outcome === "upgrade") {
        upgraded.push(stored.id);
        firstExistingJourney ??= stored.journeyId;
      } else {
        inserted += 1;
      }
    } catch (error) {
      // One unusable record must not discard the rest of an itinerary. The user gets the
      // legs we could read plus an explicit note about the one we could not.
      skipped.push({ index, reason: (error as Error).message });
    }
  }

  // Everything was already in the archive, or nothing could be stored, and the journey
  // was made for this call alone. Left behind, it would be an empty trip in the list.
  if (!joined && inserted === 0) {
    await tx.query(`DELETE FROM journeys WHERE id = $1`, [journeyId]);
    return {
      journeyId: firstExistingJourney,
      joinedExistingJourney: firstExistingJourney !== null,
      segmentIds, stayIds, duplicates, upgraded, skipped,
    };
  }
  if (inserted === 0) {
    return { journeyId, joinedExistingJourney: joined, segmentIds, stayIds, duplicates, upgraded, skipped };
  }

  await emit(tx, {
    aggregateId: journeyId,
    type: "journey.created",
    payload: {
      userId,
      importJobId,
      segmentCount: segmentIds.length,
      stayCount: stayIds.length,
      skippedCount: skipped.length,
    },
  });

  // A trip that just grew a leg is no longer described by its old name: Istanbul to
  // Edinburgh, plus a bus on to Glasgow, is a trip to Edinburgh and Glasgow. A new trip is
  // named again too, now from its stored places: the document's "ISTANBUL" and
  // "MILAS/BODRUM" are how a ticket prints them, "Istanbul – Bodrum" is how they read.
  await retitleJourney(tx, journeyId);

  return { journeyId, joinedExistingJourney: joined, segmentIds, stayIds, duplicates, upgraded, skipped };
}

// ---------------------------------------------------------------- journey

/**
 * The journey these records belong to — an existing one where they fit, a new one where
 * they do not.
 *
 * Every import used to make its own journey. Forward the flight and then the hotel for
 * the same week and you got two trips, neither of them the trip you took; fill in the bus
 * that connects two legs and it arrived as a third. A journey is a span of time in one
 * person's life, not a filing artefact of how many emails they happened to forward.
 *
 * Adjacency is the test, and it is deliberately narrow. Records that overlap an existing
 * journey, or sit within a day and a half of either end, are the same trip — a connection
 * or a night in a city. Anything further apart is a different trip that happens to be to
 * the same place, and merging those would be worse than splitting them.
 */
const SAME_TRIP_WINDOW_HOURS = 36;

async function resolveJourney(
  tx: Tx,
  userId: string,
  input: MaterialiseInput,
): Promise<{ id: string; joined: boolean }> {
  const span = spanOf(input.records);
  const typed = input.journeyTitle?.trim() || null;

  // A title the person typed means they meant this to be its own trip.
  if (span && !typed) {
    const adjacent = await tx.query<{ id: string }>(
      `SELECT j.id,
              min(LEAST(s.scheduled_departure, st.check_in::timestamptz)) AS starts
         FROM journeys j
         LEFT JOIN segments s ON s.journey_id = j.id AND s.deleted_at IS NULL
         LEFT JOIN stays   st ON st.journey_id = j.id AND st.deleted_at IS NULL
        WHERE j.owner_id = $1 AND j.deleted_at IS NULL
        GROUP BY j.id
       HAVING min(LEAST(s.scheduled_departure, st.check_in::timestamptz))
                <= $3::timestamptz + make_interval(hours => $4)
          AND max(GREATEST(s.scheduled_arrival, st.check_out::timestamptz))
                >= $2::timestamptz - make_interval(hours => $4)
        ORDER BY starts
        LIMIT 1`,
      [userId, span.from, span.to, SAME_TRIP_WINDOW_HOURS],
    );
    if (adjacent[0]) return { id: adjacent[0].id, joined: true };
  }

  // A typed title is theirs, not ours: `title_auto` off, so no leg added later renames it.
  const row = await tx.queryOne<{ id: string }>(
    `INSERT INTO journeys (owner_id, title, title_auto) VALUES ($1, $2, $3) RETURNING id`,
    [userId, typed ?? deriveTitle(input.records), typed === null],
  );
  if (!row) throw new Error("journey insert returned no row");
  return { id: row.id, joined: false };
}

/** When the earliest of these records starts and the latest ends, as wall times. */
function spanOf(records: readonly ConfirmedRecord[]): { from: string; to: string } | null {
  const starts = records
    .map((r) => r.departureLocal ?? r.checkIn)
    .filter((v): v is string => Boolean(v))
    .sort();
  const ends = records
    .map((r) => r.arrivalLocal ?? r.checkOut)
    .filter((v): v is string => Boolean(v))
    .sort();
  if (starts.length === 0 || ends.length === 0) return null;
  return { from: starts[0]!, to: ends[ends.length - 1]! };
}

/**
 * Bring an auto-derived title back in line with what the journey now holds.
 *
 * Only `title_auto` journeys: a trip somebody named themselves keeps its name however
 * many legs are added to it. Adding the bus to Glasgow should rename "Edinburgh", not
 * overwrite "Dad's 60th".
 */
export async function retitleJourney(tx: Tx, journeyId: string): Promise<void> {
  const legs = await tx.query<{ origin: string | null; destination: string | null }>(
    `SELECT o.city AS origin, d.city AS destination
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.journey_id = $1 AND s.deleted_at IS NULL
      ORDER BY s.scheduled_departure, s.id`,
    [journeyId],
  );
  const stays = await tx.query<{ city: string }>(
    `SELECT p.city FROM stays st JOIN places p ON p.id = st.place_id
      WHERE st.journey_id = $1 AND st.deleted_at IS NULL
      ORDER BY st.check_in, st.id`,
    [journeyId],
  );
  if (legs.length === 0 && stays.length === 0) return;

  await tx.query(
    `UPDATE journeys SET title = $2 WHERE id = $1 AND title_auto`,
    [journeyId, titleFor(legs, stays.map((s) => s.city))],
  );
}

/**
 * The name a stored journey's own records give it: its legs in the order they leave,
 * then the places it stayed.
 *
 * The one rule for a trip already in the archive, used when a leg joins it and by the
 * repair that runs at every boot. That repair once kept its own copy, which took the
 * alphabetically first departure city for home: every restart renamed a round trip from
 * Istanbul to Rome and Florence "Istanbul and Rome", and the next leg added put it back.
 */
export function titleFor(
  legs: readonly { origin: string | null; destination: string | null }[],
  stays: readonly string[],
): string {
  return deriveTitle([
    ...legs.map((leg) => ({
      kind: "segment" as const, mode: null,
      originCity: leg.origin, destinationCity: leg.destination,
    })),
    // Where it stayed, never where it set out from: a trip of only hotels has no leg to
    // start from, and taking the first hotel for home would leave it out of its own name.
    ...stays.map((city) => ({ kind: "stay" as const, mode: null, destinationCity: city })),
  ]);
}

/**
 * A name for the trip when the user did not give one.
 *
 * From where it set out to where it went: "Istanbul – Antalya", "Istanbul – Rome and
 * Florence". The destinations carry the name — "Istanbul to Istanbul" is technically true
 * and useless — but the start is part of how people remember a trip, and testers asked
 * for it back the day it went missing. A trip with no leg to set out from, a hotel on its
 * own, is just where it was.
 */
export function deriveTitle(records: readonly ConfirmedRecord[]): string {
  // Home is where the first leg departs from, not the first place it lands. Comparing
  // against the first *destination* leaves the trip home in the title: a round trip out
  // of Istanbul came back as "Paris and 2 more" instead of "Paris and Amsterdam".
  const home = records[0]?.originCity?.trim() || null;

  const destinations: string[] = [];
  for (const r of records) {
    const city = r.kind === "stay" ? r.originCity ?? r.destinationCity : r.destinationCity;
    if (!city) continue;
    if (home && normalise(city) === normalise(home)) continue;
    if (!destinations.includes(city)) destinations.push(city);
  }

  const went = destinations.length === 0 ? null
    : destinations.length === 1 ? destinations[0]!
    : destinations.length === 2 ? `${destinations[0]} and ${destinations[1]}`
    : `${destinations[0]} and ${destinations.length - 1} more`;
  if (!went) return home ?? "Untitled journey";
  return home ? `${home} – ${went}` : went;
}

/**
 * Fields a record cannot be stored without.
 *
 * Computed on the draft rather than discovered at insert time, so the review screen can
 * ask for a missing city up front instead of the user confirming a draft that then
 * silently fails. "25hours Hotel Zürich West" carries its city inside the property name
 * and the parser correctly refuses to infer it — that question belongs to the user.
 */
export function missingRequiredFields(record: ConfirmedRecord): string[] {
  const missing: string[] = [];

  if (record.kind === "stay") {
    if (!record.property?.trim()) missing.push("property");
    if (!record.checkIn) missing.push("check_in");
    if (!record.checkOut) missing.push("check_out");
    if (!record.originCity?.trim() && !record.originCode?.trim() &&
        !record.destinationCity?.trim() && !record.destinationCode?.trim()) {
      missing.push("city");
    }
    return missing;
  }

  if (!record.departureLocal) missing.push("departure_local");
  if (!record.arrivalLocal) missing.push("arrival_local");
  if (!record.originCity?.trim() && !record.originCode?.trim()) missing.push("origin");
  if (!record.destinationCity?.trim() && !record.destinationCode?.trim()) {
    missing.push("destination");
  }
  return missing;
}

// ---------------------------------------------------------------- places

export async function upsertPlace(tx: Tx, hint: PlaceHint): Promise<{
  id: string;
  timezone: string | null;
  located: boolean;
  /** The station within the city, when the place is one. */
  station: string | null;
} | null> {
  const resolved = resolvePlace(hint);
  if (!resolved) return null;

  if (resolved.code) {
    const existing = await tx.queryOne<{ id: string; timezone: string | null; latitude: number | null }>(
      `SELECT id, timezone, latitude FROM places WHERE code = $1`,
      [resolved.code],
    );
    if (existing) {
      // Backfill whatever the stored row is missing that the gazetteer now knows.
      //
      // Checking only for missing coordinates was not enough: a row with coordinates but
      // no timezone never got one, so every segment through it silently fell back to UTC
      // — and a UTC departure paired with a correctly-zoned arrival can look like a
      // flight that lands before it takes off, which drops the record entirely.
      const needsCoords = existing.latitude === null && resolved.located;
      const needsZone = existing.timezone === null && resolved.timezone !== null;

      if (needsCoords || needsZone) {
        await tx.query(
          `UPDATE places
              SET latitude  = COALESCE(latitude, $2),
                  longitude = COALESCE(longitude, $3),
                  timezone  = COALESCE(timezone, $4),
                  country   = COALESCE(country, $5)
            WHERE id = $1`,
          [existing.id, resolved.latitude, resolved.longitude, resolved.timezone, resolved.country],
        );
        return {
          id: existing.id,
          timezone: existing.timezone ?? resolved.timezone,
          located: existing.latitude !== null || resolved.located,
          station: resolved.station,
        };
      }
      return { id: existing.id, timezone: existing.timezone, located: existing.latitude !== null, station: resolved.station };
    }
  } else {
    // Shin-Osaka and Osaka Station are two places in one city, and the city alone a third.
    const existing = await tx.queryOne<{ id: string; timezone: string | null; latitude: number | null }>(
      `SELECT id, timezone, latitude FROM places
        WHERE code IS NULL AND lower(city) = lower($1)
          AND lower(coalesce(station, '')) = lower(coalesce($2, ''))
        LIMIT 1`,
      [resolved.city, resolved.station],
    );
    if (existing) {
      return { id: existing.id, timezone: existing.timezone, located: existing.latitude !== null, station: resolved.station };
    }
  }

  const row = await tx.queryOne<{ id: string }>(
    `INSERT INTO places (city, code, country, latitude, longitude, timezone, station)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      resolved.city,
      resolved.code,
      resolved.country,
      resolved.latitude,
      resolved.longitude,
      resolved.timezone,
      resolved.station,
    ],
  );
  if (!row) throw new Error("place insert returned no row");
  return { id: row.id, timezone: resolved.timezone, located: resolved.located, station: resolved.station };
}

// ---------------------------------------------------------------- records

interface InsertContext {
  userId: string;
  journeyId: string;
  importJobId: string | null;
  source: ImportSource;
  record: ConfirmedRecord;
}

async function insertSegment(tx: Tx, ctx: InsertContext): Promise<Stored> {
  const { record } = ctx;

  if (!record.departureLocal) throw new Error("segment has no departure time");
  if (!record.arrivalLocal) throw new Error("segment has no arrival time");

  const origin = await upsertPlace(tx, {
    city: record.originCity ?? null,
    code: record.originCode ?? null,
    station: record.originStation ?? null,
    mode: record.mode,
  });
  const destination = await upsertPlace(tx, {
    city: record.destinationCity ?? null,
    code: record.destinationCode ?? null,
    station: record.destinationStation ?? null,
    mode: record.mode,
  });
  if (!origin) throw new Error("segment has no recognisable origin");
  if (!destination) throw new Error("segment has no recognisable destination");

  const departureZone = origin.timezone ?? "UTC";
  const arrivalZone = destination.timezone ?? "UTC";

  const departure = zonedTimeToUtc(record.departureLocal, departureZone);
  const arrival = zonedTimeToUtc(record.arrivalLocal, arrivalZone);

  if (arrival.utc < departure.utc) {
    throw new Error("segment arrives before it departs");
  }

  const doubts = new Set(record.lowConfidenceFields ?? []);
  // A departure stored against a guessed zone is not a reliable instant, and the user is
  // the only one who can say which zone it was.
  if (!origin.timezone) doubts.add("departure_local");
  if (!destination.timezone) doubts.add("arrival_local");
  if (departure.anomaly) doubts.add("departure_local");
  if (arrival.anomaly) doubts.add("arrival_local");

  const evidence = evidenceFor(ctx.source);
  const mode = record.mode ?? "flight";
  const registration = record.aircraftRegistration?.trim().toUpperCase() || null;

  // The closest leg already stored on this route that local day, same service first.
  const existing = await tx.queryOne<{
    id: string; journey_id: string; evidence: Evidence; source: string;
    service_code: string | null; seconds_apart: number; departure_confidence: number | null;
  }>(
    `SELECT s.id, s.journey_id, s.evidence, s.source, s.service_code,
            abs(extract(epoch FROM s.scheduled_departure - $6::timestamptz))::float8 AS seconds_apart,
            (SELECT confidence FROM field_evidence f
              WHERE f.entity_type = 'segment' AND f.entity_id = s.id
                AND f.field = 'departure_local')::float8 AS departure_confidence
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.owner_id = $1 AND s.deleted_at IS NULL AND s.mode = $2::transport_mode
        AND ((s.origin_id = $3 AND s.destination_id = $4)
          -- A train typed in from "Osaka" is the one the ticket says left Shin-Osaka: on
          -- the ground, the same town at both ends is the same leg. Not in the air, where
          -- Istanbul's two airports are two flights.
          OR ($2 <> 'flight'
              AND o.city = (SELECT city FROM places WHERE id = $3)
              AND d.city = (SELECT city FROM places WHERE id = $4)))
        AND s.scheduled_departure_local::date = $5::date
      ORDER BY (upper(s.service_code) IS NOT DISTINCT FROM upper($7)) DESC, seconds_apart
      LIMIT 1`,
    [ctx.userId, mode, origin.id, destination.id, record.departureLocal.slice(0, 10),
     departure.utc, record.serviceCode ?? null],
  );

  const decision = decideSameLeg(
    existing && {
      evidence: existing.evidence,
      source: existing.source,
      serviceCode: existing.service_code,
      secondsApart: existing.seconds_apart,
      timeApproximate: (existing.departure_confidence ?? 1) < 0.5,
    },
    { evidence, serviceCode: record.serviceCode ?? null, timeApproximate: doubts.has("departure_local") },
  );

  if (existing && decision === "duplicate") {
    return { id: existing.id, outcome: "duplicate", journeyId: existing.journey_id };
  }

  if (existing && decision === "upgrade") {
    // The booking's version of the leg: its times and details replace the remembered
    // ones, and the record now stands on the document. Fields the document left empty
    // keep what the person typed.
    await tx.query(
      `UPDATE segments
          SET import_job_id = $2,
              scheduled_departure = $3, scheduled_departure_local = $4, departure_timezone = $5,
              scheduled_arrival = $6, scheduled_arrival_local = $7, arrival_timezone = $8,
              carrier = COALESCE($9, carrier), service_code = COALESCE($10, service_code),
              cabin_class = COALESCE($11::cabin_class, cabin_class),
              fare_brand = COALESCE($12, fare_brand),
              aircraft_registration = COALESCE($13, aircraft_registration),
              evidence = $14, source = $15,
              seat = COALESCE($16, seat), coach = COALESCE($17, coach),
              seat_position = COALESCE($18, seat_position),
              -- The station the ticket names is more than the town somebody remembered.
              origin_id = COALESCE($19, origin_id), destination_id = COALESCE($20, destination_id)
        WHERE id = $1`,
      [
        existing.id, ctx.importJobId,
        departure.utc, record.departureLocal, departureZone,
        arrival.utc, record.arrivalLocal, arrivalZone,
        record.carrier ?? null, record.serviceCode ?? null, record.cabinClass ?? null,
        record.fareBrand ?? null, registration, evidence, ctx.source,
        cleanSeat(record.seat), cleanSeat(record.coach), record.seatPosition ?? null,
        origin.station ? origin.id : null, destination.station ? destination.id : null,
      ],
    );
    await recordEvidence(tx, "segment", existing.id, ctx.source, doubts, SEGMENT_FIELDS);
    return { id: existing.id, outcome: "upgrade", journeyId: existing.journey_id };
  }

  const row = await tx.queryOne<{ id: string }>(
    `INSERT INTO segments
       (owner_id, journey_id, import_job_id, mode, origin_id, destination_id,
        scheduled_departure, scheduled_departure_local, departure_timezone,
        scheduled_arrival, scheduled_arrival_local, arrival_timezone,
        carrier, service_code, evidence, source,
        cabin_class, fare_brand, aircraft_registration, seat, coach, seat_position)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
             $17::cabin_class, $18, $19, $20, $21, $22)
     RETURNING id`,
    [
      ctx.userId,
      ctx.journeyId,
      ctx.importJobId,
      mode,
      origin.id,
      destination.id,
      departure.utc,
      record.departureLocal,
      departureZone,
      arrival.utc,
      record.arrivalLocal,
      arrivalZone,
      record.carrier ?? null,
      record.serviceCode ?? null,
      evidence,
      ctx.source,
      record.cabinClass ?? null,
      record.fareBrand ?? null,
      // Normalised for matching: airlines print TC-JJE, TCJJE and tc-jje for one aircraft.
      registration,
      cleanSeat(record.seat),
      cleanSeat(record.coach),
      record.seatPosition ?? null,
    ],
  );
  if (!row) throw new Error("segment insert returned no row");

  await recordEvidence(tx, "segment", row.id, ctx.source, doubts, SEGMENT_FIELDS);

  return { id: row.id, outcome: "insert", journeyId: ctx.journeyId };
}

/** "14 a " as "14A": seats and coaches are printed in capitals, and compared that way. */
export function cleanSeat(value: string | null | undefined): string | null {
  const clean = value?.trim().replace(/\s+/g, " ").toUpperCase();
  return clean ? clean.slice(0, 16) : null;
}

const SEGMENT_FIELDS = [
  "mode",
  "origin",
  "destination",
  "departure_local",
  "arrival_local",
  "carrier",
  "service_code",
  "cabin_class",
  "aircraft_registration",
] as const;

async function insertStay(tx: Tx, ctx: InsertContext): Promise<Stored> {
  const { record } = ctx;

  if (!record.property) throw new Error("stay has no property name");
  if (!record.checkIn || !record.checkOut) throw new Error("stay has no dates");

  const place = await upsertPlace(tx, {
    city: record.originCity ?? record.destinationCity ?? null,
    code: record.originCode ?? record.destinationCode ?? null,
  });
  if (!place) throw new Error("stay has no recognisable place");

  if (record.checkOut < record.checkIn) throw new Error("stay checks out before it checks in");

  const evidence = evidenceFor(ctx.source);
  const doubts = new Set(record.lowConfidenceFields ?? []);

  const existing = await tx.queryOne<{
    id: string; journey_id: string; evidence: Evidence; source: string; property: string;
  }>(
    `SELECT id, journey_id, evidence, source, property
       FROM stays
      WHERE owner_id = $1 AND deleted_at IS NULL AND place_id = $2 AND check_in = $3::date
      LIMIT 1`,
    [ctx.userId, place.id, record.checkIn],
  );

  const decision = decideSameStay(
    existing && { evidence: existing.evidence, source: existing.source, property: existing.property },
    { evidence, property: record.property },
  );

  if (existing && decision === "duplicate") {
    return { id: existing.id, outcome: "duplicate", journeyId: existing.journey_id };
  }

  if (existing && decision === "upgrade") {
    await tx.query(
      `UPDATE stays
          SET import_job_id = $2, property = $3, check_out = $4::date,
              room_type = COALESCE($5, room_type), evidence = $6, source = $7
        WHERE id = $1`,
      [existing.id, ctx.importJobId, record.property, record.checkOut, record.roomType ?? null,
       evidence, ctx.source],
    );
    await recordEvidence(tx, "stay", existing.id, ctx.source, doubts, STAY_FIELDS);
    return { id: existing.id, outcome: "upgrade", journeyId: existing.journey_id };
  }

  const row = await tx.queryOne<{ id: string }>(
    `INSERT INTO stays
       (owner_id, journey_id, import_job_id, property, place_id, check_in, check_out,
        evidence, source, room_type)
     VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10)
     RETURNING id`,
    [
      ctx.userId,
      ctx.journeyId,
      ctx.importJobId,
      record.property,
      place.id,
      record.checkIn,
      record.checkOut,
      evidence,
      ctx.source,
      record.roomType ?? null,
    ],
  );
  if (!row) throw new Error("stay insert returned no row");

  await recordEvidence(tx, "stay", row.id, ctx.source, doubts, STAY_FIELDS);

  return { id: row.id, outcome: "insert", journeyId: ctx.journeyId };
}

const STAY_FIELDS = ["property", "place", "check_in", "check_out", "room_type"] as const;

/**
 * What a record's provenance implies about how well-backed it is.
 *
 * Note the ceiling: a parsed document gets `document_supported`, never
 * `provider_confirmed`. Only a provider's own system can confirm its own booking, and
 * even then only that the booking exists — not that anybody boarded.
 */
export function evidenceFor(source: ImportSource): "self_reported" | "document_supported" | "provider_confirmed" {
  switch (source) {
    case "connected_account":
      return "provider_confirmed";
    case "document":
    case "forwarded_email":
      return "document_supported";
    case "manual":
      return "self_reported";
  }
}

/**
 * Field-level provenance for every field, not just the doubtful ones.
 *
 * Recording the confident fields too is what lets a later reviewer ask "where did this
 * come from?" of any value on the screen, rather than only the ones that happened to be
 * flagged on the day.
 */
async function recordEvidence(
  tx: Tx,
  entityType: string,
  entityId: string,
  source: ImportSource,
  doubts: ReadonlySet<string>,
  fields: readonly string[],
): Promise<void> {
  for (const field of fields) {
    await tx.query(
      `INSERT INTO field_evidence (entity_type, entity_id, field, source, confidence)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (entity_type, entity_id, field) DO UPDATE
         SET source = EXCLUDED.source, confidence = EXCLUDED.confidence`,
      [entityType, entityId, field, source, doubts.has(field) ? 0.4 : 0.95],
    );
  }
}
