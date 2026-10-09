import type { Tx } from "../db.ts";
import { query } from "../db.ts";
import { retitleJourney } from "../ingest/pipeline.ts";
import { normalise } from "./places.ts";

/**
 * The way out and the way home, filed as two trips.
 *
 * Records join a journey only within a day and a half of it, because two trips to the same
 * city a week apart are as likely as one long one. So a return flight forwarded on its own
 * starts a journey of its own, and the archive shows "Istanbul – Bodrum" and "Bodrum –
 * Istanbul" side by side. Nothing merges them silently: this finds the pairs that look
 * like one trip and the person says yes or no.
 */

/** How far apart the way out and the way back can be and still be asked about. */
const WITHIN_DAYS = 30;

export interface TripEnd {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
}

export interface MergeSuggestion {
  first: TripEnd;
  second: TripEnd;
  /** Where the first ends and the second begins: "Bodrum". */
  place: string;
}

interface TripShape extends TripEnd {
  setOutFrom: string | null;
  endedIn: string | null;
}

/**
 * Pairs that look like one trip: the first ends where the second begins, the second
 * comes home to where the first set out, nothing else starts in between, and they are
 * within a month of each other. A pair once answered "keep apart" is not asked again.
 */
export async function mergeSuggestions(ownerId: string): Promise<MergeSuggestion[]> {
  const trips = await query<TripShape & { starts: Date; ends: Date }>(
    `SELECT j.id, j.title,
            (SELECT o.city FROM segments s JOIN places o ON o.id = s.origin_id
              WHERE s.journey_id = j.id AND s.deleted_at IS NULL
              ORDER BY s.scheduled_departure, s.id LIMIT 1) AS "setOutFrom",
            (SELECT d.city FROM segments s JOIN places d ON d.id = s.destination_id
              WHERE s.journey_id = j.id AND s.deleted_at IS NULL
              ORDER BY s.scheduled_departure DESC, s.id DESC LIMIT 1) AS "endedIn",
            (SELECT min(at) FROM (
               SELECT s.scheduled_departure AS at FROM segments s
                WHERE s.journey_id = j.id AND s.deleted_at IS NULL
               UNION ALL
               SELECT st.check_in::timestamptz FROM stays st
                WHERE st.journey_id = j.id AND st.deleted_at IS NULL) t) AS starts,
            (SELECT max(at) FROM (
               SELECT s.scheduled_arrival AS at FROM segments s
                WHERE s.journey_id = j.id AND s.deleted_at IS NULL
               UNION ALL
               SELECT st.check_out::timestamptz FROM stays st
                WHERE st.journey_id = j.id AND st.deleted_at IS NULL) t) AS ends
       FROM journeys j
      WHERE j.owner_id = $1 AND j.deleted_at IS NULL`,
    [ownerId],
  );
  const dismissed = new Set(
    (await query<{ first_id: string; second_id: string }>(
      `SELECT first_id, second_id FROM journey_merge_dismissals WHERE owner_id = $1`,
      [ownerId],
    )).map((d) => `${d.first_id}|${d.second_id}`),
  );

  const ordered = trips
    .filter((t) => t.starts && t.ends)
    .sort((a, b) => a.starts.getTime() - b.starts.getTime());

  const same = (a: string | null, b: string | null) => a !== null && b !== null && normalise(a) === normalise(b);
  const suggestions: MergeSuggestion[] = [];
  // Neighbours only: anything that starts in between is a trip of its own, and a pair
  // with a trip between them is not a way out and a way back.
  for (let i = 0; i + 1 < ordered.length; i++) {
    const first = ordered[i]!;
    const second = ordered[i + 1]!;
    const apart = second.starts.getTime() - first.ends.getTime();
    if (apart < 0 || apart > WITHIN_DAYS * 24 * 60 * 60 * 1000) continue;
    // Each half has to be half a trip: the first not already home, the second not a
    // round trip of its own.
    if (same(first.setOutFrom, first.endedIn) || same(second.setOutFrom, second.endedIn)) continue;
    if (!same(first.endedIn, second.setOutFrom) || !same(second.endedIn, first.setOutFrom)) continue;
    if (dismissed.has(`${first.id}|${second.id}`)) continue;
    suggestions.push({ first: end(first), second: end(second), place: first.endedIn! });
  }
  return suggestions;
}

function end(t: TripShape & { starts: Date; ends: Date }): TripEnd {
  return { id: t.id, title: t.title, startsAt: t.starts.toISOString(), endsAt: t.ends.toISOString() };
}

/**
 * Make the second trip part of the first: its legs, stays and travellers move over, the
 * second is removed, and the first is named again for what it now holds.
 *
 * The first trip's note and review stand; the second's fill them only where the first has
 * none, so nothing anybody wrote is lost by saying yes.
 */
export async function mergeJourneys(tx: Tx, ownerId: string, keepId: string, otherId: string): Promise<boolean> {
  if (keepId === otherId) return false;
  const owned = await tx.query<{ id: string }>(
    `SELECT id FROM journeys
      WHERE id = ANY($1::uuid[]) AND owner_id = $2 AND deleted_at IS NULL
      FOR UPDATE`,
    [[keepId, otherId], ownerId],
  );
  if (owned.length !== 2) return false;

  for (const table of ["segments", "stays", "participants"]) {
    await tx.query(`UPDATE ${table} SET journey_id = $1 WHERE journey_id = $2`, [keepId, otherId]);
  }
  await tx.query(
    `UPDATE journeys k
        SET note = COALESCE(k.note, o.note),
            rating_trip = CASE WHEN k.reviewed_at IS NULL THEN o.rating_trip ELSE k.rating_trip END,
            rating_stay = CASE WHEN k.reviewed_at IS NULL THEN o.rating_stay ELSE k.rating_stay END,
            rating_travel = CASE WHEN k.reviewed_at IS NULL THEN o.rating_travel ELSE k.rating_travel END,
            reviewed_at = COALESCE(k.reviewed_at, o.reviewed_at)
       FROM journeys o
      WHERE k.id = $1 AND o.id = $2`,
    [keepId, otherId],
  );
  await tx.query(`UPDATE journeys SET deleted_at = now() WHERE id = $1`, [otherId]);
  await retitleJourney(tx, keepId);
  return true;
}

/** "Keep apart": remembered, so the same pair is never asked about again. */
export async function dismissSuggestion(ownerId: string, firstId: string, secondId: string): Promise<void> {
  await query(
    `INSERT INTO journey_merge_dismissals (owner_id, first_id, second_id)
     SELECT $1, $2, $3
      WHERE EXISTS (SELECT 1 FROM journeys WHERE id = $2 AND owner_id = $1)
        AND EXISTS (SELECT 1 FROM journeys WHERE id = $3 AND owner_id = $1)
     ON CONFLICT DO NOTHING`,
    [ownerId, firstId, secondId],
  );
}
