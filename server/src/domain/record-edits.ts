/**
 * Correcting and removing records after they are filed.
 *
 * Until now a record was whatever the parser made of it, for ever. That is a promise the
 * product cannot keep: the parser is right most of the time, and "most of the time" is
 * exactly the case where being unable to fix the rest is unbearable — a flight filed with
 * the wrong arrival is worse than no flight at all, because the archive is supposed to be
 * the thing you trust.
 *
 * Two rules run through everything here.
 *
 * **A hand-edited record stops claiming a document supports it.** The evidence level
 * answers one question — can we show you where this came from? — and once somebody has
 * changed where a flight landed, we cannot. Cosmetic fields are exempt: correcting a
 * carrier's spelling does not unmake the boarding pass.
 *
 * **Nothing is destroyed.** Deletes are `deleted_at`, so a mistaken tap is recoverable and
 * a record that was shared does not vanish from under whoever it was shared with.
 */
import type { Tx } from "../db.ts";
import { cleanSeat, upsertPlace } from "../ingest/pipeline.ts";
import { zonedTimeToUtc } from "../lib/time.ts";

/**
 * Fields whose value is the record.
 *
 * Change one of these and the document no longer describes what is stored. `carrier` and
 * `serviceCode` are deliberately absent: they name the service, not the journey, and
 * fixing "Turkish Airlnes" should not cost a record its provenance.
 */
const LOAD_BEARING = new Set([
  "originCity", "originCode", "destinationCity", "destinationCode",
  "departureLocal", "arrivalLocal", "mode",
  "property", "checkIn", "checkOut",
]);
// Deliberately absent from LOAD_BEARING: cabinClass, fareBrand, aircraftRegistration, the seat and
// roomType describe the ticket rather than the journey. Correcting "Buisness" to
// "Business" does not stop the boarding pass supporting the flight.

export interface SegmentEdit {
  mode?: string;
  originCity?: string | null;
  originCode?: string | null;
  destinationCity?: string | null;
  destinationCode?: string | null;
  /** Local wall time, `2026-09-27T07:15`. Never an instant: see `lib/time.ts`. */
  departureLocal?: string;
  arrivalLocal?: string;
  carrier?: string | null;
  serviceCode?: string | null;
  cabinClass?: string | null;
  fareBrand?: string | null;
  aircraftRegistration?: string | null;
  seat?: string | null;
  coach?: string | null;
  seatPosition?: string | null;
}

export interface StayEdit {
  property?: string;
  city?: string | null;
  code?: string | null;
  checkIn?: string;
  checkOut?: string;
  roomType?: string | null;
}

export type EditOutcome =
  | { ok: true; changed: string[] }
  | { ok: false; error: string };

interface SegmentRow {
  id: string;
  mode: string;
  origin_id: string;
  destination_id: string;
  origin_city: string;
  origin_code: string | null;
  destination_city: string;
  destination_code: string | null;
  departure_local: string;
  arrival_local: string;
  departure_timezone: string;
  arrival_timezone: string;
  carrier: string | null;
  service_code: string | null;
  cabin_class: string | null;
  fare_brand: string | null;
  aircraft_registration: string | null;
  seat: string | null;
  coach: string | null;
  seat_position: string | null;
  evidence: string;
  journey_id: string | null;
}

export async function editSegment(
  tx: Tx,
  ownerId: string,
  segmentId: string,
  edit: SegmentEdit,
): Promise<EditOutcome> {
  const current = await tx.query<SegmentRow>(
    `SELECT s.id, s.mode::text AS mode, s.origin_id, s.destination_id,
            o.city AS origin_city, o.code AS origin_code,
            d.city AS destination_city, d.code AS destination_code,
            to_char(s.scheduled_departure_local, 'YYYY-MM-DD"T"HH24:MI') AS departure_local,
            to_char(s.scheduled_arrival_local,  'YYYY-MM-DD"T"HH24:MI') AS arrival_local,
            s.departure_timezone, s.arrival_timezone,
            s.carrier, s.service_code,
            s.cabin_class::text AS cabin_class, s.fare_brand, s.aircraft_registration,
            s.seat, s.coach, s.seat_position,
            s.evidence::text AS evidence, s.journey_id
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.id = $1 AND s.owner_id = $2 AND s.deleted_at IS NULL
      FOR UPDATE OF s`,
    [segmentId, ownerId],
  );
  const row = current[0];
  if (!row) return { ok: false, error: "not_found" };

  const changed = changedFields(edit, {
    mode: row.mode,
    originCity: row.origin_city,
    originCode: row.origin_code,
    destinationCity: row.destination_city,
    destinationCode: row.destination_code,
    departureLocal: row.departure_local,
    arrivalLocal: row.arrival_local,
    carrier: row.carrier,
    serviceCode: row.service_code,
    cabinClass: row.cabin_class,
    fareBrand: row.fare_brand,
    aircraftRegistration: row.aircraft_registration,
    seat: row.seat,
    coach: row.coach,
    seatPosition: row.seat_position,
  });
  if (changed.length === 0) return { ok: true, changed: [] };

  // Places are only re-resolved when the person actually named somewhere else. Re-running
  // it otherwise would let a gazetteer update silently move a record the person never
  // touched, which belongs to the repair pass and not to an edit.
  let originId = row.origin_id;
  let departureZone = row.departure_timezone;
  if (changed.includes("originCity") || changed.includes("originCode")) {
    const place = await upsertPlace(tx, {
      city: edit.originCity ?? row.origin_city,
      code: edit.originCode !== undefined ? edit.originCode : row.origin_code,
      mode: edit.mode ?? row.mode,
    });
    if (!place) return { ok: false, error: "unrecognisable_origin" };
    originId = place.id;
    departureZone = place.timezone ?? "UTC";
  }

  let destinationId = row.destination_id;
  let arrivalZone = row.arrival_timezone;
  if (changed.includes("destinationCity") || changed.includes("destinationCode")) {
    const place = await upsertPlace(tx, {
      city: edit.destinationCity ?? row.destination_city,
      code: edit.destinationCode !== undefined ? edit.destinationCode : row.destination_code,
      mode: edit.mode ?? row.mode,
    });
    if (!place) return { ok: false, error: "unrecognisable_destination" };
    destinationId = place.id;
    arrivalZone = place.timezone ?? "UTC";
  }

  const departureLocal = edit.departureLocal ?? row.departure_local;
  const arrivalLocal = edit.arrivalLocal ?? row.arrival_local;

  let departure, arrival;
  try {
    departure = zonedTimeToUtc(departureLocal, departureZone);
    arrival = zonedTimeToUtc(arrivalLocal, arrivalZone);
  } catch {
    return { ok: false, error: "invalid_time" };
  }

  // The same check the importer makes. A record that arrives before it departs is one the
  // database constraint would refuse anyway, and a constraint violation is a 500 to the
  // person who typed it rather than a sentence they can act on.
  if (arrival.utc < departure.utc) return { ok: false, error: "arrives_before_departure" };

  await tx.query(
    `UPDATE segments
        SET mode = $2::transport_mode,
            origin_id = $3, destination_id = $4,
            scheduled_departure = $5, scheduled_departure_local = $6, departure_timezone = $7,
            scheduled_arrival = $8, scheduled_arrival_local = $9, arrival_timezone = $10,
            carrier = $11, service_code = $12,
            evidence = $13::evidence_level,
            cabin_class = $14::cabin_class, fare_brand = $15, aircraft_registration = $16,
            seat = $17, coach = $18, seat_position = $19
      WHERE id = $1`,
    [
      segmentId,
      edit.mode ?? row.mode,
      originId,
      destinationId,
      departure.utc, departureLocal, departureZone,
      arrival.utc, arrivalLocal, arrivalZone,
      edit.carrier !== undefined ? edit.carrier : row.carrier,
      edit.serviceCode !== undefined ? edit.serviceCode : row.service_code,
      evidenceAfterEdit(row.evidence, changed),
      edit.cabinClass !== undefined ? edit.cabinClass : row.cabin_class,
      edit.fareBrand !== undefined ? edit.fareBrand : row.fare_brand,
      edit.aircraftRegistration !== undefined
        ? edit.aircraftRegistration?.trim().toUpperCase() || null
        : row.aircraft_registration,
      edit.seat !== undefined ? cleanSeat(edit.seat) : row.seat,
      edit.coach !== undefined ? cleanSeat(edit.coach) : row.coach,
      edit.seatPosition !== undefined ? edit.seatPosition : row.seat_position,
    ],
  );

  await markEdited(tx, ownerId, "segment", segmentId, changed, {
    mode: row.mode,
    originCity: row.origin_city,
    originCode: row.origin_code,
    destinationCity: row.destination_city,
    destinationCode: row.destination_code,
    departureLocal: row.departure_local,
    arrivalLocal: row.arrival_local,
    carrier: row.carrier,
    serviceCode: row.service_code,
    cabinClass: row.cabin_class,
    fareBrand: row.fare_brand,
    aircraftRegistration: row.aircraft_registration,
    seat: row.seat,
    coach: row.coach,
    seatPosition: row.seat_position,
  }, edit);
  return { ok: true, changed };
}

export async function editStay(
  tx: Tx,
  ownerId: string,
  stayId: string,
  edit: StayEdit,
): Promise<EditOutcome> {
  const current = await tx.query<{
    id: string; property: string; place_id: string;
    city: string; code: string | null;
    check_in: string; check_out: string; evidence: string; room_type: string | null;
  }>(
    `SELECT st.id, st.property, st.place_id, p.city, p.code,
            to_char(st.check_in,  'YYYY-MM-DD') AS check_in,
            to_char(st.check_out, 'YYYY-MM-DD') AS check_out,
            st.evidence::text AS evidence, st.room_type
       FROM stays st
       JOIN places p ON p.id = st.place_id
      WHERE st.id = $1 AND st.owner_id = $2 AND st.deleted_at IS NULL
      FOR UPDATE OF st`,
    [stayId, ownerId],
  );
  const row = current[0];
  if (!row) return { ok: false, error: "not_found" };

  const changed = changedFields(edit, {
    property: row.property,
    city: row.city,
    code: row.code,
    checkIn: row.check_in,
    checkOut: row.check_out,
    roomType: row.room_type,
  });
  if (changed.length === 0) return { ok: true, changed: [] };

  let placeId = row.place_id;
  if (changed.includes("city") || changed.includes("code")) {
    const place = await upsertPlace(tx, {
      city: edit.city ?? row.city,
      code: edit.code !== undefined ? edit.code : row.code,
    });
    if (!place) return { ok: false, error: "unrecognisable_place" };
    placeId = place.id;
  }

  const checkIn = edit.checkIn ?? row.check_in;
  const checkOut = edit.checkOut ?? row.check_out;
  if (checkOut < checkIn) return { ok: false, error: "checks_out_before_checking_in" };

  await tx.query(
    `UPDATE stays
        SET property = $2, place_id = $3, check_in = $4::date, check_out = $5::date,
            evidence = $6::evidence_level, room_type = $7
      WHERE id = $1`,
    [
      stayId,
      edit.property ?? row.property,
      placeId,
      checkIn,
      checkOut,
      // A stay's field names differ from a segment's, so they are mapped onto the shared
      // load-bearing set rather than listed twice.
      evidenceAfterEdit(row.evidence, changed),
      edit.roomType !== undefined ? edit.roomType : row.room_type,
    ],
  );

  await markEdited(tx, ownerId, "stay", stayId, changed, {
    property: row.property,
    city: row.city,
    code: row.code,
    checkIn: row.check_in,
    checkOut: row.check_out,
    roomType: row.room_type,
  }, edit);
  return { ok: true, changed };
}

/**
 * Remove a record, and the journey with it if that was the last one.
 *
 * Soft, always. A person who deletes the wrong leg of a trip they took in 2019 has no
 * other copy of it, and "are you sure" is not a backup.
 */
export async function deleteRecord(
  tx: Tx,
  ownerId: string,
  kind: "segment" | "stay",
  id: string,
): Promise<{ ok: boolean; journeyEmptied: boolean }> {
  const table = kind === "segment" ? "segments" : "stays";
  const rows = await tx.query<{ journey_id: string | null }>(
    `UPDATE ${table} SET deleted_at = now()
      WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL
      RETURNING journey_id`,
    [id, ownerId],
  );
  const row = rows[0];
  if (!row) return { ok: false, journeyEmptied: false };

  if (!row.journey_id) return { ok: true, journeyEmptied: false };

  // A journey with nothing in it is not a trip, it is a leftover. Removed the same way —
  // marked, not erased — so undoing the record restores the whole thing.
  const remaining = await tx.query(
    `SELECT 1 FROM segments WHERE journey_id = $1 AND deleted_at IS NULL
      UNION ALL
     SELECT 1 FROM stays    WHERE journey_id = $1 AND deleted_at IS NULL
      LIMIT 1`,
    [row.journey_id],
  );
  if (remaining.length > 0) return { ok: true, journeyEmptied: false };

  await tx.query(`UPDATE journeys SET deleted_at = now() WHERE id = $1`, [row.journey_id]);
  return { ok: true, journeyEmptied: true };
}

// ---------------------------------------------------------------- internals

/** Which of the supplied fields actually differ from what is stored. */
function changedFields<T extends object>(
  edit: T,
  current: Record<keyof T & string, unknown>,
): string[] {
  return (Object.keys(edit) as Array<keyof T & string>).filter((key) => {
    const proposed = (edit as Record<string, unknown>)[key];
    if (proposed === undefined) return false;
    // Compared as JSON so null and "" are not confused with each other or with absent.
    return JSON.stringify(proposed) !== JSON.stringify(current[key] ?? null);
  });
}

/**
 * What a record's evidence level becomes once somebody has changed it by hand.
 *
 * Only downgrades. A self-reported record stays self-reported however it is edited, and a
 * provider-confirmed one whose flight number was corrected is still provider-confirmed —
 * but one whose destination was changed is now nobody's word but the traveller's.
 */
function evidenceAfterEdit(current: string, changed: readonly string[]): string {
  const touchedSomethingReal = changed.some((field) => LOAD_BEARING.has(field));
  return touchedSomethingReal ? "self_reported" : current;
}

/**
 * Note, field by field, that a person set this themselves.
 *
 * Confidence 1.0 rather than the parser's 0.95: the traveller is the authority on their
 * own trip, and a field they typed should never again be shown as one we were unsure of.
 */
async function markEdited(
  tx: Tx,
  ownerId: string,
  entityType: string,
  entityId: string,
  changed: readonly string[],
  before: Record<string, unknown>,
  after: object,
): Promise<void> {
  for (const field of changed) {
    await tx.query(
      `INSERT INTO field_evidence (entity_type, entity_id, field, source, confidence)
       VALUES ($1, $2, $3, 'manual', 1.0)
       ON CONFLICT (entity_type, entity_id, field) DO UPDATE
         SET source = EXCLUDED.source, confidence = EXCLUDED.confidence`,
      [entityType, entityId, snakeCase(field)],
    );

    // Appended, never replaced. A record edited three times keeps all three, so the first
    // thing the booking said is still recoverable however many times it has been changed.
    await tx.query(
      `INSERT INTO record_amendments
         (owner_id, entity_type, entity_id, field, previous_value, new_value)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        ownerId,
        entityType,
        entityId,
        snakeCase(field),
        stringify(before[field]),
        stringify((after as Record<string, unknown>)[field]),
      ],
    );
  }
}

function stringify(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

/** `departureLocal` is `departure_local` in `field_evidence`, as the importer writes it. */
function snakeCase(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}
