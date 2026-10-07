/**
 * Two journeys at once.
 *
 * Nobody is on two moving vehicles at the same time, so a leg whose times cross a leg the
 * person already has is refused, with that other leg named: a flight to London and one to
 * Paris both leaving Istanbul at four is a slip of the keyboard, or a booking that was
 * changed — and either way only the person knows which one happened. Stays are not
 * checked: you keep the hotel room while you take a day trip.
 *
 * Checked inside the transaction that wrote the leg, so a refusal takes the write back
 * with it. Legs written together are not checked against each other; one booking's legs
 * are already in order by the time they get here.
 */
import type { Tx } from "../db.ts";

export interface OverlappingLeg {
  id: string;
  mode: string;
  serviceCode: string | null;
  originCity: string;
  destinationCity: string;
  /** The times on the ticket, local to each end: "2026-10-07T16:19". */
  departureLocal: string;
  arrivalLocal: string;
}

export class OverlapError extends Error {
  readonly other: OverlappingLeg;

  constructor(other: OverlappingLeg) {
    super("overlaps");
    this.other = other;
  }
}

/** Throws `OverlapError` when one of these legs crosses another leg of the same person. */
export async function refuseOverlaps(tx: Tx, ownerId: string, segmentIds: readonly string[]): Promise<void> {
  if (segmentIds.length === 0) return;
  const other = await tx.queryOne<{
    id: string;
    mode: string;
    service_code: string | null;
    origin_city: string;
    destination_city: string;
    departure_local: string;
    arrival_local: string;
  }>(
    // Actual times where they are known: a delayed flight occupied the hours it really
    // flew. Touching ends are not an overlap — landing at six and leaving at six is a
    // tight connection, not two places at once.
    `SELECT o.id, o.mode::text AS mode, o.service_code,
            po.city AS origin_city, pd.city AS destination_city,
            to_char(o.scheduled_departure_local, 'YYYY-MM-DD"T"HH24:MI') AS departure_local,
            to_char(o.scheduled_arrival_local, 'YYYY-MM-DD"T"HH24:MI') AS arrival_local
       FROM segments n
       JOIN segments o ON o.owner_id = n.owner_id AND o.deleted_at IS NULL
                      AND NOT (o.id = ANY($1::uuid[]))
       JOIN places po ON po.id = o.origin_id
       JOIN places pd ON pd.id = o.destination_id
      WHERE n.id = ANY($1::uuid[]) AND n.owner_id = $2 AND n.deleted_at IS NULL
        AND COALESCE(o.actual_departure, o.scheduled_departure) < COALESCE(n.actual_arrival, n.scheduled_arrival)
        AND COALESCE(n.actual_departure, n.scheduled_departure) < COALESCE(o.actual_arrival, o.scheduled_arrival)
      ORDER BY o.scheduled_departure
      LIMIT 1`,
    [segmentIds, ownerId],
  );
  if (!other) return;
  throw new OverlapError({
    id: other.id,
    mode: other.mode,
    serviceCode: other.service_code,
    originCity: other.origin_city,
    destinationCity: other.destination_city,
    departureLocal: other.departure_local,
    arrivalLocal: other.arrival_local,
  });
}
