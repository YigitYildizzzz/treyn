/**
 * Recording a leg the archive noticed was missing.
 *
 * This is the only shape manual entry takes for now, and it is manual entry with the
 * guardrails built into its form. A blank record screen asks "where did you go?", which is
 * a question anybody can answer with anything. This asks "you landed in Edinburgh and
 * checked into a hotel in Glasgow — how did you get there?", where both ends are already
 * backed by documents. The only thing left to invent is the mode of transport, and nobody
 * gains anything by lying about a bus.
 *
 * It still earns no status. The leg is self-reported, because it is.
 */
import type { Tx } from "../db.ts";
import type { Gap } from "./gaps.ts";
import { retitleJourney } from "../ingest/pipeline.ts";
import { utcToZonedLocal, zonedTimeToUtc } from "../lib/time.ts";

export interface FillGapInput {
  ownerId: string;
  journeyId: string;
  gap: Gap;
  mode: "flight" | "train" | "bus" | "ferry";
  /** Local wall times, when the person remembers them. Usually they do not. */
  departureLocal: string | null;
  arrivalLocal: string | null;
  carrier: string | null;
}

export async function fillGap(tx: Tx, input: FillGapInput): Promise<string> {
  const { gap } = input;

  const zones = await tx.query<{ id: string; timezone: string | null }>(
    `SELECT id, timezone FROM places WHERE id = ANY($1::uuid[])`,
    [[gap.from.id, gap.to.id]],
  );
  const zoneOf = (id: string) => zones.find((z) => z.id === id)?.timezone ?? "UTC";
  const departureZone = zoneOf(gap.from.id);
  const arrivalZone = zoneOf(gap.to.id);

  // Unremembered times fall back to the window itself: the leg leaves when the previous
  // record ended and arrives when the next one began. That is not precision — it is the
  // widest honest answer, derived from two records rather than invented — so both are
  // flagged, and the app shows them in amber.
  const departureLocal = input.departureLocal
    ?? utcToZonedLocal(gap.opensAt, departureZone);
  const arrivalLocal = input.arrivalLocal
    ?? utcToZonedLocal(gap.closesAt, arrivalZone);

  const departure = zonedTimeToUtc(departureLocal, departureZone);
  const arrival = zonedTimeToUtc(arrivalLocal, arrivalZone);

  const row = await tx.queryOne<{ id: string }>(
    `INSERT INTO segments
       (owner_id, journey_id, mode, origin_id, destination_id,
        scheduled_departure, scheduled_departure_local, departure_timezone,
        scheduled_arrival, scheduled_arrival_local, arrival_timezone,
        carrier, evidence, source)
     VALUES ($1, $2, $3::transport_mode, $4, $5, $6, $7, $8, $9, $10, $11, $12,
             'self_reported', 'manual')
     RETURNING id`,
    [
      input.ownerId, input.journeyId, input.mode, gap.from.id, gap.to.id,
      departure.utc, departureLocal, departureZone,
      arrival.utc, arrivalLocal, arrivalZone,
      input.carrier,
    ],
  );
  if (!row) throw new Error("gap fill insert returned no row");

  // Every field on this record is the traveller's word, and the times are ours rather
  // than even that. Written down so the review badge and the amber markers are driven by
  // the same evidence table everything else uses.
  const guessed = new Set<string>();
  if (!input.departureLocal) guessed.add("departure_local");
  if (!input.arrivalLocal) guessed.add("arrival_local");

  for (const field of ["mode", "origin", "destination", "departure_local", "arrival_local"]) {
    await tx.query(
      `INSERT INTO field_evidence (entity_type, entity_id, field, source, confidence)
       VALUES ('segment', $1, $2, 'manual', $3)
       ON CONFLICT (entity_type, entity_id, field) DO UPDATE
         SET source = EXCLUDED.source, confidence = EXCLUDED.confidence`,
      [row.id, field, guessed.has(field) ? 0.3 : 1.0],
    );
  }

  // The gap sits between two places already on this trip, so the destinations do not
  // change — but a stay-only journey that just gained its first segment might name
  // differently, and re-deriving is cheaper than reasoning about when it would not.
  await retitleJourney(tx, input.journeyId);

  return row.id;
}
