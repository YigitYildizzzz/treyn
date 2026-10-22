import { Hono, type Context } from "hono";
import { z } from "zod";
import { transaction } from "../db.ts";
import { currentUser, requireAuth } from "../auth.ts";
import { deleteRecord, editSegment, editStay } from "../domain/record-edits.ts";
import { OverlapError, refuseOverlaps } from "../domain/overlaps.ts";
import { clearPayment, loadPayments, setPayment, valuePayment } from "../domain/payments.ts";
import { SUGGESTED_CURRENCIES } from "../domain/money.ts";
import { materialise, type ConfirmedRecord, SEAT_POSITIONS } from "../ingest/pipeline.ts";

/**
 * Correcting and removing filed records.
 *
 * Separate from `/imports`, which is about documents on their way in. Once a record is in
 * the archive it belongs to the person, not to the document that produced it, and the two
 * have different rules.
 */
export const records = new Hono();

records.use("*", requireAuth);

/** Local wall time with no zone: `2026-09-27T07:15`. */
const LocalDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "expected YYYY-MM-DDTHH:MM");
const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

const SegmentEdit = z.object({
  mode: z.enum(["flight", "train", "bus", "ferry"]).optional(),
  originCity: z.string().min(1).max(120).optional(),
  originCode: z.string().max(8).nullable().optional(),
  destinationCity: z.string().min(1).max(120).optional(),
  destinationCode: z.string().max(8).nullable().optional(),
  departureLocal: LocalDateTime.optional(),
  arrivalLocal: LocalDateTime.optional(),
  carrier: z.string().max(120).nullable().optional(),
  serviceCode: z.string().max(32).nullable().optional(),
  cabinClass: z
    .enum(["economy", "premium_economy", "business", "first", "sleeper", "standard"])
    .nullable().optional(),
  fareBrand: z.string().max(80).nullable().optional(),
  aircraftRegistration: z.string().max(16).nullable().optional(),
  seat: z.string().max(16).nullable().optional(),
  coach: z.string().max(16).nullable().optional(),
  // "" clears it: the app leaves out what it isn't changing, so it can't send a null.
  seatPosition: z.preprocess((v) => (v === "" ? null : v), z.enum(SEAT_POSITIONS).nullable().optional()),
});

const StayEdit = z.object({
  property: z.string().min(1).max(200).optional(),
  city: z.string().min(1).max(120).optional(),
  code: z.string().max(8).nullable().optional(),
  checkIn: LocalDate.optional(),
  checkOut: LocalDate.optional(),
  roomType: z.string().max(120).nullable().optional(),
});

// ---------------------------------------------------------------- typed in by hand

const CABIN = z.enum(["economy", "premium_economy", "business", "first", "sleeper", "standard"]);

/** A place as picked or typed: a suggestion carries its code, a free-typed town does not. */
const PlaceInput = z.object({
  city: z.string().trim().min(1).max(120),
  code: z.string().trim().regex(/^[A-Za-z0-9]{3}$/).nullable().optional(),
  /** A station or port picked from the suggestions: "Shin-Osaka". */
  station: z.string().trim().min(1).max(160).nullable().optional(),
});

const ManualLeg = z.object({
  kind: z.literal("segment"),
  mode: z.enum(["flight", "train", "bus", "ferry"]),
  origin: PlaceInput,
  destination: PlaceInput,
  departureLocal: LocalDateTime,
  arrivalLocal: LocalDateTime,
  /** "I don't remember the times": stored, but marked as a guess. */
  timesApproximate: z.boolean().optional(),
  carrier: z.string().trim().max(120).nullable().optional(),
  serviceCode: z.string().trim().max(32).nullable().optional(),
  cabinClass: CABIN.nullable().optional(),
  seat: z.string().trim().max(16).nullable().optional(),
  coach: z.string().trim().max(16).nullable().optional(),
  seatPosition: z.enum(SEAT_POSITIONS).nullable().optional(),
});

const ManualStay = z.object({
  kind: z.literal("stay"),
  property: z.string().trim().min(1).max(200),
  place: PlaceInput,
  checkIn: LocalDate,
  checkOut: LocalDate,
  roomType: z.string().trim().max(120).nullable().optional(),
});

const ManualRecord = z.discriminatedUnion("kind", [ManualLeg, ManualStay]);

/** No trip is recorded before commercial flight, or years ahead of any booking window. */
function implausibleYear(dates: readonly string[]): boolean {
  const latest = new Date().getUTCFullYear() + 3;
  return dates.some((d) => {
    const year = Number(d.slice(0, 4));
    return year < 1950 || year > latest;
  });
}

/**
 * Add a record by hand.
 *
 * It goes through the same pipeline as a parsed document — the same place resolution, the
 * same journey matching — with one difference that decides everything else: its source is
 * `manual`, so its evidence is `self_reported`, so it earns no status. It is on the map and
 * in the archive, because it is the person's travel; it is not proof of it. Forward the
 * booking later and the pipeline upgrades this record in place rather than adding a copy.
 *
 * Free on every plan: nothing is read, so there is nothing to meter.
 */
records.post("/", async (c) => {
  const user = currentUser(c);
  const body = ManualRecord.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
  const input = body.data;

  const record: ConfirmedRecord =
    input.kind === "segment"
      ? {
          kind: "segment",
          mode: input.mode,
          originCity: input.origin.city,
          originCode: input.origin.code?.toUpperCase() ?? null,
          destinationCity: input.destination.city,
          destinationCode: input.destination.code?.toUpperCase() ?? null,
          originStation: input.origin.station ?? null,
          destinationStation: input.destination.station ?? null,
          departureLocal: input.departureLocal,
          arrivalLocal: input.arrivalLocal,
          carrier: input.carrier || null,
          serviceCode: input.serviceCode || null,
          cabinClass: input.cabinClass ?? null,
          seat: input.seat || null,
          coach: input.coach || null,
          seatPosition: input.seatPosition ?? null,
          lowConfidenceFields: input.timesApproximate ? ["departure_local", "arrival_local"] : [],
        }
      : {
          kind: "stay",
          mode: "stay",
          property: input.property,
          originCity: input.place.city,
          originCode: input.place.code?.toUpperCase() ?? null,
          checkIn: input.checkIn,
          checkOut: input.checkOut,
          roomType: input.roomType || null,
        };

  const dates = input.kind === "segment"
    ? [input.departureLocal, input.arrivalLocal]
    : [input.checkIn, input.checkOut];
  if (implausibleYear(dates)) return c.json({ error: "implausible_date" }, 422);

  let result: Awaited<ReturnType<typeof materialise>>;
  try {
    result = await transaction(async (tx) => {
      const written = await materialise(tx, {
        userId: user.id, importJobId: null, source: "manual", records: [record],
      });
      // A leg new to the archive must not cross one already in it. An upgrade is the
      // same leg it was, so only fresh ones are checked.
      const fresh = written.segmentIds.filter((id) => !written.upgraded.includes(id));
      await refuseOverlaps(tx, user.id, fresh);
      return written;
    });
  } catch (error) {
    if (error instanceof OverlapError) return c.json({ error: "overlaps", conflict: error.other }, 422);
    throw error;
  }

  const skipped = result.skipped[0];
  if (skipped) {
    // The pipeline's reasons are sentences for a log. The app needs a code it can word.
    const code = /arrives before it departs/.test(skipped.reason)
      ? "arrives_before_departure"
      : /checks out before it checks in/.test(skipped.reason)
        ? "checks_out_before_checking_in"
        : "unusable_record";
    return c.json({ error: code }, 422);
  }

  const duplicate = result.duplicates[0];
  if (duplicate) {
    // Already there — most often from a forwarded booking. Said plainly, with where it is,
    // rather than silently adding a second copy the person then has to find and delete.
    return c.json({ outcome: "already_in_archive", journeyId: duplicate.journeyId, recordId: duplicate.id });
  }

  return c.json(
    { outcome: "created", journeyId: result.journeyId, recordId: result.segmentIds[0] ?? result.stayIds[0] },
    201,
  );
});

/** Each refusal names itself, so the app can say what is wrong rather than "failed". */
const STATUS: Record<string, 400 | 404 | 422> = {
  not_found: 404,
  unrecognisable_origin: 422,
  unrecognisable_destination: 422,
  unrecognisable_place: 422,
  invalid_time: 422,
  arrives_before_departure: 422,
  checks_out_before_checking_in: 422,
  paid_in_the_future: 422,
  nothing_to_record: 422,
};

records.patch("/segments/:id", async (c) => {
  const user = currentUser(c);
  const body = SegmentEdit.safeParse(await c.req.json().catch(() => null));
  if (!body.success) {
    return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
  }

  let result: Awaited<ReturnType<typeof editSegment>>;
  try {
    result = await transaction(async (tx) => {
      const edited = await editSegment(tx, user.id, c.req.param("id"), body.data);
      // New times must not put the leg on top of another one.
      if (edited.ok) await refuseOverlaps(tx, user.id, [c.req.param("id")]);
      return edited;
    });
  } catch (error) {
    if (error instanceof OverlapError) return c.json({ error: "overlaps", conflict: error.other }, 422);
    throw error;
  }
  if (!result.ok) return c.json({ error: result.error }, STATUS[result.error] ?? 422);
  return c.json({ ok: true, changed: result.changed });
});

records.patch("/stays/:id", async (c) => {
  const user = currentUser(c);
  const body = StayEdit.safeParse(await c.req.json().catch(() => null));
  if (!body.success) {
    return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
  }

  const result = await transaction((tx) =>
    editStay(tx, user.id, c.req.param("id"), body.data),
  );
  if (!result.ok) return c.json({ error: result.error }, STATUS[result.error] ?? 422);
  return c.json({ ok: true, changed: result.changed });
});

// ---------------------------------------------------------------- what it cost

const Payment = z.object({
  /** Minor units in the currency's own exponent. ¥10,000 is 10000, not 1000000. */
  amountMinor: z.number().int().min(0).nullable().optional(),
  currency: z.string().regex(/^[A-Za-z]{3}$/).nullable().optional(),
  paidOn: LocalDate.nullable().optional(),
  // Nine digits, as the app allows: more than any redemption has cost, and a sum
  // that one mistyped field cannot turn into billions in the yearly total.
  miles: z.number().int().min(0).max(999_999_999).nullable().optional(),
  milesProgram: z.string().max(80).nullable().optional(),
  note: z.string().max(280).nullable().optional(),
});

/**
 * Set or replace what a record cost.
 *
 * The kind is passed in rather than sniffed from the request path. Reading it back out of
 * the URL works right up until a route is renamed, and then it fails by writing a stay's
 * price onto a flight rather than by failing.
 */
const handleSetPayment = (kind: "segment" | "stay") => async (c: Context) => {
  const user = currentUser(c);
  const body = Payment.safeParse(await c.req.json().catch(() => null));
  if (!body.success) {
    return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
  }

  // A bare `Context` does not know the route's parameters, so the id is read once and
  // checked rather than asserted at three call sites.
  const id = c.req.param("id");
  if (!id) return c.json({ error: "not_found" }, 404);

  const result = await transaction((tx) =>
    setPayment(tx, user.id, kind, id, body.data),
  );
  if (!result.ok) {
    return c.json({ error: result.error }, result.error === "not_found" ? 404 : 422);
  }

  // Returned priced, so the screen that just saved a number can show what it was worth
  // without a second round trip.
  const payments = await loadPayments(user.id);
  const payment = payments.get(id);
  const valued = payment
    ? await valuePayment(payment, SUGGESTED_CURRENCIES)
    : null;
  return c.json({ ok: true, payment: valued });
};

const handleClearPayment = (kind: "segment" | "stay") => async (c: Context) => {
  const user = currentUser(c);
  const id = c.req.param("id");
  if (!id) return c.json({ error: "not_found" }, 404);
  await transaction((tx) => clearPayment(tx, user.id, kind, id));
  // Clearing something already absent is the outcome the caller asked for.
  return c.json({ ok: true });
};

records.put("/segments/:id/payment", handleSetPayment("segment"));
records.put("/stays/:id/payment", handleSetPayment("stay"));
records.delete("/segments/:id/payment", handleClearPayment("segment"));
records.delete("/stays/:id/payment", handleClearPayment("stay"));

records.delete("/segments/:id", async (c) => {
  const user = currentUser(c);
  const result = await transaction((tx) =>
    deleteRecord(tx, user.id, "segment", c.req.param("id")),
  );
  // Deleting something already gone is a success, not an error: the client may be
  // retrying, and the outcome it asked for is the one that holds.
  if (!result.ok) return c.json({ error: "not_found" }, 404);
  return c.json({ ok: true, journeyEmptied: result.journeyEmptied });
});

records.delete("/stays/:id", async (c) => {
  const user = currentUser(c);
  const result = await transaction((tx) =>
    deleteRecord(tx, user.id, "stay", c.req.param("id")),
  );
  if (!result.ok) return c.json({ error: "not_found" }, 404);
  return c.json({ ok: true, journeyEmptied: result.journeyEmptied });
});
