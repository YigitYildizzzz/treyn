/**
 * Re-resolve places the gazetteer could not locate when they were first stored.
 *
 * A record filed before its airport was in the data keeps the damage twice over: the place
 * has no coordinates, so the atlas cannot draw the leg, and it has no timezone, so the
 * arrival instant was computed as if the wall time were UTC. The first Edinburgh flight in
 * this archive showed 12:45 for a 09:45 landing for exactly that reason.
 *
 * Both are repairable, because the row that was wrong also kept what it needed to be made
 * right: `scheduled_arrival_local` is the time the ticket printed, untouched by the bad
 * zone. Give the place its real zone and the instant recomputes from the document's own
 * words rather than from a guess made on top of a guess.
 *
 * Idempotent and cheap when there is nothing to do — one indexed query — so it runs at
 * every boot. That turns each gazetteer update into a repair: places we could not locate
 * last month get located the day the data learns about them, with no migration to write.
 */
import { closePool, query, transaction } from "../src/db.ts";
import { CITY_DISPLAY, resolvePlace } from "../src/domain/places.ts";
import { titleFor } from "../src/ingest/pipeline.ts";
import { zonedTimeToUtc } from "../src/lib/time.ts";

interface UnlocatedPlace {
  id: string;
  city: string;
  code: string | null;
  latitude: number | null;
  timezone: string | null;
  country: string | null;
}

export async function relocatePlaces(): Promise<{
  places: number;
  segments: number;
  /** Stranded places the gazetteer still cannot name. Reported, not hidden. */
  stillUnknown: number;
  /** Auto-derived journey titles brought back in line with their places. */
  titles: number;
}> {
  const stranded = await query<UnlocatedPlace>(
    `SELECT id, city, code, latitude, timezone, country
       FROM places
      WHERE latitude IS NULL OR timezone IS NULL OR country IS NULL`,
  );
  // Places stored under the town their airport stands in — "Gaziemir" for İzmir — take
  // the city's own name. Titles derived from the old names follow in the retitle below.
  const renamed = await renamePlaces();

  if (stranded.length === 0) {
    // Still worth a pass: a place may have been corrected on an earlier run, or by a
    // fresh import, while the title derived from its old name stayed behind.
    return { places: renamed, segments: 0, stillUnknown: 0, titles: await retitleJourneys() };
  }

  let places = renamed;
  let segments = 0;
  let stillUnknown = 0;

  for (const place of stranded) {
    // A place filed before the importer kept IATA codes has only the name the document
    // printed — and documents misspell. "Edinburg" matches no city in any gazetteer, so
    // the code has to come back from somewhere: the draft the parser produced, which read
    // "EDI" correctly at the time and still has it.
    const code = place.code ?? (await codeFromDraft(place.id, place.city));

    const resolved = resolvePlace({ city: place.city, code });
    if (!resolved?.located || !resolved.timezone) {
      stillUnknown++;
      continue;
    }

    // Nothing new to say about this row.
    // Places filed before the gazetteer had coordinates and a zone but never a country,
    // which made every country count in the app wrong; they are filled in here too.
    if (place.latitude !== null && place.timezone !== null && place.country !== null) continue;

    await transaction(async (tx) => {
      await tx.query(
        `UPDATE places
            SET latitude  = COALESCE(latitude, $2),
                longitude = COALESCE(longitude, $3),
                timezone  = COALESCE(timezone, $4),
                country   = COALESCE(country, $5),
                city      = $6,
                -- Written back only when no other row already holds it: the code index
                -- is unique, and two rows for one airport is a merge, not an update. The
                -- row keeps working without a code; it just gets identified again next
                -- time, which is cheap and safe.
                code      = CASE
                  WHEN $7::text IS NULL THEN code
                  WHEN EXISTS (SELECT 1 FROM places o WHERE o.code = $7 AND o.id <> places.id)
                    THEN code
                  ELSE $7
                END
          WHERE id = $1`,
        [
          place.id,
          resolved.latitude,
          resolved.longitude,
          resolved.timezone,
          resolved.country,
          // The gazetteer's spelling wins over the document's. A ticket that printed
          // "Edinburg" is a typo we can quietly fix now that we know the place.
          resolved.city,
          code,
        ],
      );
      places++;

      // Only the legs that were computed under the wrong assumption. A segment whose
      // timezone column already names a real zone was computed correctly and is left
      // alone — recomputing it would be a chance to introduce an error, not fix one.
      segments += await repairSegments(tx, place.id, resolved.timezone!);
    });
  }

  const titles = await retitleJourneys();
  return { places, segments, stillUnknown, titles };
}

/** Give stored places the name the city goes by, where the gazetteer's is a suburb. */
async function renamePlaces(): Promise<number> {
  const codes = [...CITY_DISPLAY.keys()];
  const names = codes.map((code) => CITY_DISPLAY.get(code)!);
  const rows = await query<{ id: string }>(
    `UPDATE places p SET city = v.city
       FROM (SELECT unnest($1::text[]) AS code, unnest($2::text[]) AS city) v
      WHERE p.code = v.code AND p.city IS DISTINCT FROM v.city
      RETURNING p.id`,
    [codes, names],
  );
  return rows.length;
}

/**
 * Re-derive the titles we wrote ourselves, now that the places they name are right.
 *
 * Only `title_auto` journeys, so a trip somebody renamed keeps the name they gave it. A
 * data improvement that edits a person's own words is not an improvement.
 *
 * Named by `titleFor`, the importer's own rule, from the records in the order it reads
 * them: one query gathers them all, so a boot with nothing to change stays cheap.
 */
async function retitleJourneys(): Promise<number> {
  const rows = await query<{
    id: string;
    title: string;
    legs: { origin: string | null; destination: string | null }[];
    stays: string[];
  }>(
    `SELECT j.id, j.title,
            COALESCE((SELECT json_agg(json_build_object('origin', o.city, 'destination', d.city)
                                      ORDER BY s.scheduled_departure, s.id)
                        FROM segments s
                        JOIN places o ON o.id = s.origin_id
                        JOIN places d ON d.id = s.destination_id
                       WHERE s.journey_id = j.id AND s.deleted_at IS NULL), '[]'::json) AS legs,
            COALESCE((SELECT array_agg(p.city ORDER BY st.check_in, st.id)
                        FROM stays st
                        JOIN places p ON p.id = st.place_id
                       WHERE st.journey_id = j.id AND st.deleted_at IS NULL), '{}') AS stays
       FROM journeys j
      WHERE j.title_auto AND j.deleted_at IS NULL`,
  );

  let changed = 0;
  for (const row of rows) {
    if (row.legs.length === 0 && row.stays.length === 0) continue;
    const title = titleFor(row.legs, row.stays);
    if (title === row.title) continue;
    await query(`UPDATE journeys SET title = $2 WHERE id = $1 AND title_auto`, [row.id, title]);
    changed++;
  }
  return changed;
}

/**
 * Recover an airport code from the import that created this place.
 *
 * The draft is the server's own reading of the document, kept on the job. Matched on the
 * city name the record carried, so a multi-leg itinerary gives up the right code rather
 * than the first one in the list.
 */
async function codeFromDraft(placeId: string, city: string): Promise<string | null> {
  const rows = await query<{ draft: { records?: DraftRecord[] } | null }>(
    `SELECT DISTINCT j.draft
       FROM segments s
       JOIN import_jobs j ON j.id = s.import_job_id
      WHERE (s.origin_id = $1 OR s.destination_id = $1)
        AND j.draft IS NOT NULL
      UNION
     SELECT DISTINCT j.draft
       FROM stays st
       JOIN import_jobs j ON j.id = st.import_job_id
      WHERE st.place_id = $1 AND j.draft IS NOT NULL`,
    [placeId],
  );

  const wanted = city.trim().toLowerCase();
  for (const row of rows) {
    for (const record of row.draft?.records ?? []) {
      if (record.originCity?.trim().toLowerCase() === wanted && record.originCode) {
        return record.originCode;
      }
      if (record.destinationCity?.trim().toLowerCase() === wanted && record.destinationCode) {
        return record.destinationCode;
      }
    }
  }
  return null;
}

interface DraftRecord {
  originCity?: string | null;
  originCode?: string | null;
  destinationCity?: string | null;
  destinationCode?: string | null;
}

type Tx = Parameters<Parameters<typeof transaction>[0]>[0];

async function repairSegments(tx: Tx, placeId: string, timezone: string): Promise<number> {
  const rows = await tx.query<{
    id: string;
    scheduled_departure_local: string;
    departure_timezone: string;
    scheduled_arrival_local: string;
    arrival_timezone: string;
    is_origin: boolean;
  }>(
    `SELECT id,
            to_char(scheduled_departure_local, 'YYYY-MM-DD"T"HH24:MI') AS scheduled_departure_local,
            departure_timezone,
            to_char(scheduled_arrival_local,  'YYYY-MM-DD"T"HH24:MI') AS scheduled_arrival_local,
            arrival_timezone,
            (origin_id = $1) AS is_origin
       FROM segments
      WHERE (origin_id = $1 OR destination_id = $1)
        AND deleted_at IS NULL`,
    [placeId],
  );

  let repaired = 0;
  for (const row of rows) {
    // 'UTC' here is the fallback the importer wrote when it had no zone — the marker of a
    // leg that needs this repair. A leg genuinely in UTC is not a case that occurs: no
    // airport is in the UTC zone by name.
    const departureZone = row.is_origin && row.departure_timezone === "UTC"
      ? timezone : row.departure_timezone;
    const arrivalZone = !row.is_origin && row.arrival_timezone === "UTC"
      ? timezone : row.arrival_timezone;

    if (departureZone === row.departure_timezone && arrivalZone === row.arrival_timezone) {
      continue;
    }

    const departure = zonedTimeToUtc(row.scheduled_departure_local, departureZone);
    const arrival = zonedTimeToUtc(row.scheduled_arrival_local, arrivalZone);

    await tx.query(
      `UPDATE segments
          SET scheduled_departure = $2, departure_timezone = $3,
              scheduled_arrival   = $4, arrival_timezone   = $5
        WHERE id = $1`,
      [row.id, departure.utc, departureZone, arrival.utc, arrivalZone],
    );
    repaired++;
  }
  return repaired;
}

const segment_s = (n: number) => `${n} segment time${n === 1 ? "" : "s"}`;

const isEntrypoint = process.argv[1]?.endsWith("relocate-places.ts");
if (isEntrypoint) {
  try {
    const { places, segments, stillUnknown, titles } = await relocatePlaces();
    const parts: string[] = [];
    if (places > 0) parts.push(`located ${places} place(s)`);
    if (segments > 0) parts.push(`recomputed ${segment_s(segments)}`);
    if (titles > 0) parts.push(`retitled ${titles} journey(s)`);
    const repaired = parts.length === 0
      ? "[relocate] nothing to repair"
      : `[relocate] ${parts.join(", ")}`;
    // Said out loud. The first version of this script printed "nothing to repair" when it
    // had in fact found broken rows and failed to fix them, which is the kind of log line
    // that costs an afternoon.
    console.log(
      stillUnknown > 0
        ? `${repaired}; ${stillUnknown} place(s) still unidentifiable`
        : repaired,
    );
  } catch (error) {
    // A repair that fails must not stop the server starting. The data is no worse than it
    // was a moment ago, and an archive that will not boot is a bigger problem than one
    // with a pin missing.
    console.error("[relocate] failed:", (error as Error).message);
  } finally {
    await closePool();
  }
}
