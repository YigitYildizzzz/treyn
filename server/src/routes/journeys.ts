import { Hono } from "hono";
import { z } from "zod";
import { fillGap } from "../domain/gap-fill.ts";
import { transaction } from "../db.ts";
import { loadPayments, RateBook, valuePayment } from "../domain/payments.ts";
import { isCurrencyCode, SUGGESTED_CURRENCIES } from "../domain/money.ts";
import { spendByJourney } from "../domain/spending.ts";
import { query, queryOne } from "../db.ts";
import { currentUser, requireAuth } from "../auth.ts";
import { analyseTimeline, type TimelineItem } from "../domain/gaps.ts";
import { dismissSuggestion, mergeJourneys, mergeSuggestions } from "../domain/trip-merge.ts";
import { weakestEvidence, type EvidenceLevel } from "../domain/model.ts";

export const journeys = new Hono();

journeys.use("*", requireAuth);

journeys.get("/", async (c) => {
  const user = currentUser(c);
  const rows = await query(
    `SELECT j.id,
            j.title,
            j.note,
            j.rating_trip, j.rating_stay, j.rating_travel, j.reviewed_at,
            j.share_token IS NOT NULL AS is_shared,
            MIN(t.starts_at) AS starts_at,
            MAX(t.ends_at)   AS ends_at,
            COUNT(*)         AS item_count
       FROM journeys j
       LEFT JOIN LATERAL (
            SELECT scheduled_departure AS starts_at, scheduled_arrival AS ends_at
              FROM segments WHERE journey_id = j.id AND deleted_at IS NULL
            UNION ALL
            SELECT check_in::timestamp AT TIME ZONE 'UTC', check_out::timestamp AT TIME ZONE 'UTC'
              FROM stays WHERE journey_id = j.id AND deleted_at IS NULL
       ) t ON true
      WHERE j.owner_id = $1 AND j.deleted_at IS NULL
      GROUP BY j.id
      ORDER BY starts_at DESC NULLS LAST`,
    [user.id],
  );
  // One query for every timeline the user owns, grouped here, rather than one query per
  // journey. The N+1 version is invisible with three journeys and ruinous with three
  // hundred, and it costs nothing to do correctly now.
  // Raw rows, exactly as the detail endpoint returns them. The two must agree: a client
  // that parses one shape from the list and another from the detail is a bug waiting for
  // the first person who opens a journey.
  const timelines = await loadTimelines(user.id);
  const byJourney = new Map<string, TimelineRow[]>();
  for (const row of timelines) {
    const list = byJourney.get(row.journey_id) ?? [];
    list.push(row);
    byJourney.set(row.journey_id, list);
  }

  const amendments = await loadAmendments(user.id);
  const payments = await pricedPayments(user.id);
  // Free, deliberately: it is only the sum of prices the person can already see one by
  // one, and locking an addition behind a plan would be a cheap trick rather than a
  // feature. The yearly analysis is what Plus pays for.
  const displayCurrency = (c.req.query("currency") ?? "EUR").toUpperCase();
  const tripTotals = isCurrencyCode(displayCurrency)
    ? await spendByJourney(user.id, displayCurrency)
    : new Map();
  const items = rows.map((row) => {
    const journeyItems = byJourney.get(String(row.id)) ?? [];
    return {
      ...row,
      items: journeyItems.map((item: { id: string }) => ({
        ...item,
        amendments: amendments.get(item.id) ?? [],
        payment: payments.get(item.id) ?? null,
      })),
      evidence: weakestEvidence(journeyItems.map((i) => i.evidence)),
      total: tripTotals.get(String(row.id)) ?? null,
    };
  });

  return c.json({ items });
});

/**
 * Trips that look like one: the way out and the way home, filed apart. Before "/:id",
 * which would otherwise take "merges" for a journey's id.
 */
journeys.get("/merges", async (c) => {
  const user = currentUser(c);
  return c.json({ items: await mergeSuggestions(user.id) });
});

const MergePair = z.object({ first: z.string().uuid(), second: z.string().uuid() });

/** "Keep apart": not asked again. */
journeys.post("/merges/dismiss", async (c) => {
  const user = currentUser(c);
  const body = MergePair.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
  await dismissSuggestion(user.id, body.data.first, body.data.second);
  return c.json({ dismissed: true });
});

/** "Same trip": the other journey becomes part of this one. */
journeys.post("/:id/merge", async (c) => {
  const user = currentUser(c);
  const id = z.string().uuid().safeParse(c.req.param("id"));
  const body = z.object({ other: z.string().uuid() }).safeParse(await c.req.json().catch(() => null));
  if (!id.success || !body.success) return c.json({ error: "invalid_request" }, 400);
  const merged = await transaction((tx) => mergeJourneys(tx, user.id, id.data, body.data.other));
  if (!merged) return c.json({ error: "not_found" }, 404);
  return c.json({ id: id.data, merged: true });
});

journeys.get("/:id", async (c) => {
  const user = currentUser(c);
  const journey = await queryOne(
    `SELECT id, title, note, rating_trip, rating_stay, rating_travel, reviewed_at,
            share_token IS NOT NULL AS is_shared, created_at
       FROM journeys
      WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
    [c.req.param("id"), user.id],
  );
  if (!journey) return c.json({ error: "not_found" }, 404);

  const items = await loadTimeline(user.id, c.req.param("id"));
  const amendments = await loadAmendments(user.id);
  const payments = await pricedPayments(user.id);

  return c.json({
    ...journey,
    items: items.map((item) => ({
      ...item,
      amendments: amendments.get(item.id) ?? [],
      payment: payments.get(item.id) ?? null,
    })),
    // A journey is only as well-evidenced as its weakest record, so the summary reports
    // the floor rather than the best item in it.
    evidence: weakestEvidence(items.map((i) => i.evidence)),
  });
});

const Rating = z.number().int().min(1).max(5).nullable();

/** The whole review each time: what is sent is what is kept. */
const Review = z.object({
  trip: Rating,
  stay: Rating,
  travel: Rating,
  note: z.string().max(4000).nullable(),
});

/**
 * How the trip was: the trip, the stay and the travel rated apart, and a note.
 *
 * Asked the morning after a trip ends, and changeable any time after. Sending nothing at
 * all — no stars, no words — takes the review back, rather than leaving an empty one.
 */
journeys.put("/:id/review", async (c) => {
  const user = currentUser(c);
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "not_found" }, 404);
  const body = Review.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);

  const { trip, stay, travel } = body.data;
  const note = body.data.note?.trim() || null;
  const reviewed = trip !== null || stay !== null || travel !== null || note !== null;
  const row = await queryOne(
    `UPDATE journeys
        SET rating_trip = $3, rating_stay = $4, rating_travel = $5, note = $6,
            reviewed_at = CASE WHEN $7::boolean THEN now() END
      WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL
      RETURNING id, rating_trip, rating_stay, rating_travel, note, reviewed_at`,
    [id.data, user.id, trip, stay, travel, note, reviewed],
  );
  if (!row) return c.json({ error: "not_found" }, 404);
  return c.json(row);
});

/**
 * The legs that aren't in the archive.
 *
 * Returned as questions, not conclusions: the client shows "you were in Paris and your
 * next record starts in Amsterdam — did you travel between them?" and the user answers.
 * Nothing here writes a record.
 */
journeys.get("/:id/gaps", async (c) => {
  const user = currentUser(c);
  const journeyId = c.req.param("id");

  const owned = await queryOne(
    `SELECT id FROM journeys WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
    [journeyId, user.id],
  );
  if (!owned) return c.json({ error: "not_found" }, 404);

  const items = await loadTimeline(user.id, journeyId);
  const analysis = analyseTimeline(items.map(toTimelineItem));

  return c.json({
    gaps: analysis.gaps.map((gap) => ({
      ...gap,
      question: `Did you travel from ${gap.from.city} to ${gap.to.city}?`,
    })),
    conflicts: analysis.overlaps,
  });
});

/**
 * Record the leg that was missing.
 *
 * The gap is re-derived here rather than trusted from the request: the client says which
 * two records it sits between, and the server works out whether there is still a hole
 * there. A gap the archive no longer has — because the document arrived in the meantime —
 * must not be fillable by hand, or forwarding the ticket and answering the question would
 * produce the journey twice.
 *
 * Times are optional on purpose. Somebody answering "yes, I got the bus" three months
 * later does not remember when it left, and a form that demands a departure time gets one
 * invented — a fabricated timestamp that looks exactly like a real one. Left blank, the
 * leg fills the window between the two records it connects, and both times are flagged as
 * ours rather than theirs.
 */
const FillGap = z.object({
  afterItemId: z.string().uuid(),
  beforeItemId: z.string().uuid(),
  mode: z.enum(["flight", "train", "bus", "ferry"]),
  departureLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).optional(),
  arrivalLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).optional(),
  carrier: z.string().max(120).optional(),
});

journeys.post("/:id/gaps/fill", async (c) => {
  const user = currentUser(c);
  const journeyId = c.req.param("id");

  const body = FillGap.safeParse(await c.req.json().catch(() => null));
  if (!body.success) {
    return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
  }

  const owned = await queryOne(
    `SELECT id FROM journeys WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
    [journeyId, user.id],
  );
  if (!owned) return c.json({ error: "not_found" }, 404);

  const items = await loadTimeline(user.id, journeyId);
  const analysis = analyseTimeline(items.map(toTimelineItem));
  const gap = analysis.gaps.find(
    (g) => g.afterItemId === body.data.afterItemId && g.beforeItemId === body.data.beforeItemId,
  );
  // Already closed — most likely by the document arriving, which is the outcome we
  // wanted anyway.
  if (!gap) return c.json({ error: "gap_no_longer_open" }, 409);

  const created = await transaction((tx) =>
    fillGap(tx, {
      ownerId: user.id,
      journeyId,
      gap,
      mode: body.data.mode,
      departureLocal: body.data.departureLocal ?? null,
      arrivalLocal: body.data.arrivalLocal ?? null,
      carrier: body.data.carrier ?? null,
    }),
  );

  return c.json({ ok: true, segmentId: created });
});

// ---------------------------------------------------------------- what things cost

/**
 * Every payment in the archive, already converted.
 *
 * Priced here rather than in the app because the rates live here and never leave: a
 * purchase-date conversion is a database lookup, and doing it server-side means the phone
 * is never holding a table of exchange rates it has to keep current.
 */
async function pricedPayments(ownerId: string) {
  const stored = await loadPayments(ownerId);
  const priced = new Map<string, Awaited<ReturnType<typeof valuePayment>>>();
  // One book for the whole archive, so today's rates are asked for once rather than once
  // per record — and a payment covering two legs is priced once, not twice.
  const book = new RateBook();
  const byPayment = new Map<string, Awaited<ReturnType<typeof valuePayment>>>();
  for (const [recordId, payment] of stored) {
    let valued = byPayment.get(payment.id);
    if (!valued) {
      valued = await valuePayment(payment, SUGGESTED_CURRENCIES, book);
      byPayment.set(payment.id, valued);
    }
    priced.set(recordId, valued);
  }
  return priced;
}

// ---------------------------------------------------------------- amendments

export interface Amendment {
  field: string;
  previousValue: string | null;
  newValue: string | null;
  changedAt: string;
}

/**
 * What each record used to say, by record id.
 *
 * Sent with the timeline rather than behind a second request, because the app has to be
 * able to mark a corrected field the moment it draws it. A change nobody is shown is not
 * an audit trail — it is a deleted fact with extra steps.
 *
 * One query for the whole archive, grouped here. Amendments are rare, so this is a small
 * result even for somebody who corrects a lot.
 */
async function loadAmendments(ownerId: string): Promise<Map<string, Amendment[]>> {
  const rows = await query<{
    entity_id: string;
    field: string;
    previous_value: string | null;
    new_value: string | null;
    changed_at: string;
  }>(
    `SELECT entity_id, field, previous_value, new_value, changed_at
       FROM record_amendments
      WHERE owner_id = $1
      ORDER BY changed_at`,
    [ownerId],
  );

  const byRecord = new Map<string, Amendment[]>();
  for (const row of rows) {
    const list = byRecord.get(row.entity_id) ?? [];
    list.push({
      field: row.field,
      previousValue: row.previous_value,
      newValue: row.new_value,
      changedAt: row.changed_at,
    });
    byRecord.set(row.entity_id, list);
  }
  return byRecord;
}

// ---------------------------------------------------------------- loading

interface TimelineRow {
  id: string;
  kind: "segment" | "stay";
  mode: TimelineItem["mode"];
  evidence: EvidenceLevel;
  starts_at: string;
  ends_at: string;
  origin_id: string;
  origin_city: string;
  origin_code: string | null;
  origin_lat: number;
  origin_lon: number;
  /** Null for a place the gazetteer could not identify. */
  origin_country: string | null;
  destination_id: string;
  destination_city: string;
  destination_code: string | null;
  destination_lat: number;
  destination_lon: number;
  destination_country: string | null;
  carrier: string | null;
  service_code: string | null;
  property: string | null;
  /** Where the person sat: "14A", a train's coach, and window, aisle and the like. */
  seat?: string | null;
  coach?: string | null;
  seat_position?: string | null;
  /** The departure or arrival time is a guess the person never made. */
  times_guessed: boolean;
  /** The station or port at each end of a leg on the ground or the water. */
  origin_station?: string | null;
  destination_station?: string | null;
  /** How the record came in: typed in by hand, forwarded, from a connected account. */
  source?: string;
}

/**
 * Every timeline row the user owns, tagged with its journey.
 *
 * Deliberately a copy of the single-journey query rather than a clever shared builder:
 * the two differ only in a WHERE clause, and a helper that assembles SQL from fragments
 * is how a missing `owner_id` eventually ships.
 */
async function loadTimelines(ownerId: string): Promise<(TimelineRow & { journey_id: string })[]> {
  return query<TimelineRow & { journey_id: string }>(
    `SELECT s.id, s.journey_id,
            'segment'::text AS kind,
            s.mode,
            s.evidence,
            s.scheduled_departure AS starts_at,
            s.scheduled_arrival   AS ends_at,
            o.id AS origin_id, o.city AS origin_city, o.code AS origin_code,
            o.latitude AS origin_lat, o.longitude AS origin_lon, o.country AS origin_country,
            d.id AS destination_id, d.city AS destination_city, d.code AS destination_code,
            d.latitude AS destination_lat, d.longitude AS destination_lon, d.country AS destination_country,
            s.carrier, s.service_code,
            -- Sent so the app can render each time where it happens. A departure is
            -- 07:15 in Istanbul whoever is reading it; showing it in the reader's own
            -- zone turns an itinerary into a puzzle.
            s.departure_timezone, s.arrival_timezone,
            s.cabin_class::text, s.fare_brand, s.aircraft_registration, s.seat, s.coach, s.seat_position,
            NULL::text AS room_type,
            NULL::text AS property,
            -- Times nobody gave: a filled gap's window, or "I don't remember the times".
            -- The app shows them as approximate, never as a schedule.
            EXISTS (SELECT 1 FROM field_evidence fe
                     WHERE fe.entity_type = 'segment' AND fe.entity_id = s.id
                       AND fe.field IN ('departure_local', 'arrival_local')
                       AND fe.confidence < 0.5) AS times_guessed,
            o.station AS origin_station, d.station AS destination_station,
            s.source::text AS source
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.owner_id = $1 AND s.deleted_at IS NULL

      UNION ALL

     SELECT st.id, st.journey_id,
            'stay'::text,
            'stay'::transport_mode,
            st.evidence,
            st.check_in::timestamp AT TIME ZONE 'UTC',
            st.check_out::timestamp AT TIME ZONE 'UTC',
            p.id, p.city, p.code, p.latitude, p.longitude, p.country,
            p.id, p.city, p.code, p.latitude, p.longitude, p.country,
            NULL, NULL,
            -- A stay's dates are days, not instants, but the zone is what makes
            -- "checked in on the 2nd" mean the 2nd where the hotel is.
            p.timezone, p.timezone,
            NULL, NULL, NULL, NULL, NULL, NULL,
            st.room_type,
            st.property,
            false,
            NULL, NULL,
            st.source::text
       FROM stays st
       JOIN places p ON p.id = st.place_id
      WHERE st.owner_id = $1 AND st.deleted_at IS NULL

      ORDER BY starts_at`,
    [ownerId],
  );
}

async function loadTimeline(ownerId: string, journeyId: string): Promise<TimelineRow[]> {
  return query<TimelineRow>(
    `SELECT s.id,
            'segment'::text AS kind,
            s.mode,
            s.evidence,
            s.scheduled_departure AS starts_at,
            s.scheduled_arrival   AS ends_at,
            o.id AS origin_id, o.city AS origin_city, o.code AS origin_code,
            o.latitude AS origin_lat, o.longitude AS origin_lon, o.country AS origin_country,
            d.id AS destination_id, d.city AS destination_city, d.code AS destination_code,
            d.latitude AS destination_lat, d.longitude AS destination_lon, d.country AS destination_country,
            s.carrier, s.service_code,
            -- Sent so the app can render each time where it happens. A departure is
            -- 07:15 in Istanbul whoever is reading it; showing it in the reader's own
            -- zone turns an itinerary into a puzzle.
            s.departure_timezone, s.arrival_timezone,
            s.cabin_class::text, s.fare_brand, s.aircraft_registration, s.seat, s.coach, s.seat_position,
            NULL::text AS room_type,
            NULL::text AS property,
            -- Times nobody gave: a filled gap's window, or "I don't remember the times".
            -- The app shows them as approximate, never as a schedule.
            EXISTS (SELECT 1 FROM field_evidence fe
                     WHERE fe.entity_type = 'segment' AND fe.entity_id = s.id
                       AND fe.field IN ('departure_local', 'arrival_local')
                       AND fe.confidence < 0.5) AS times_guessed,
            o.station AS origin_station, d.station AS destination_station,
            s.source::text AS source
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.owner_id = $1 AND s.journey_id = $2 AND s.deleted_at IS NULL

      UNION ALL

     SELECT st.id,
            'stay'::text,
            'stay'::transport_mode,
            st.evidence,
            st.check_in::timestamp AT TIME ZONE 'UTC',
            st.check_out::timestamp AT TIME ZONE 'UTC',
            p.id, p.city, p.code, p.latitude, p.longitude, p.country,
            p.id, p.city, p.code, p.latitude, p.longitude, p.country,
            NULL, NULL,
            -- A stay's dates are days, not instants, but the zone is what makes
            -- "checked in on the 2nd" mean the 2nd where the hotel is.
            p.timezone, p.timezone,
            NULL, NULL, NULL, NULL, NULL, NULL,
            st.room_type,
            st.property,
            false,
            NULL, NULL,
            st.source::text
       FROM stays st
       JOIN places p ON p.id = st.place_id
      WHERE st.owner_id = $1 AND st.journey_id = $2 AND st.deleted_at IS NULL

      ORDER BY starts_at`,
    [ownerId, journeyId],
  );
}

function toTimelineItem(row: TimelineRow): TimelineItem {
  return {
    id: row.id,
    kind: row.kind,
    mode: row.mode,
    origin: {
      id: row.origin_id,
      city: row.origin_city,
      code: row.origin_code,
      latitude: row.origin_lat,
      longitude: row.origin_lon,
    },
    destination: {
      id: row.destination_id,
      city: row.destination_city,
      code: row.destination_code,
      latitude: row.destination_lat,
      longitude: row.destination_lon,
    },
    startsAt: new Date(row.starts_at),
    endsAt: new Date(row.ends_at),
  };
}
