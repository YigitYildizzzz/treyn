import { Hono, type Context } from "hono";
import { z } from "zod";
import { transaction } from "../db.ts";
import { currentUser, requireAuth } from "../auth.ts";
import { deleteRecord, editSegment, editStay } from "../domain/record-edits.ts";
import { clearPayment, loadPayments, setPayment, valuePayment } from "../domain/payments.ts";
import { SUGGESTED_CURRENCIES } from "../domain/money.ts";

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
});

const StayEdit = z.object({
  property: z.string().min(1).max(200).optional(),
  city: z.string().min(1).max(120).optional(),
  code: z.string().max(8).nullable().optional(),
  checkIn: LocalDate.optional(),
  checkOut: LocalDate.optional(),
  roomType: z.string().max(120).nullable().optional(),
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

  const result = await transaction((tx) =>
    editSegment(tx, user.id, c.req.param("id"), body.data),
  );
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
