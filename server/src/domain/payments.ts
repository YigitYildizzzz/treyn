/**
 * What a record cost, and what that was worth.
 *
 * The conversion always comes in two halves, and both are the point.
 *
 * **Then** is what the money was worth on the day it left the account. That is the honest
 * answer to "what did this cost me", and it never changes.
 *
 * **Now** is what the same amount is worth today. For anybody holding a currency that
 * moves — which, for the people this is being built for, is the currency they are paid in
 * — the gap between the two is the most interesting number on the screen, and it is one
 * no booking confirmation or bank statement will ever tell them.
 */
import { query, type Tx } from "../db.ts";
import { convert, EUR_RATE, type Conversion, type Rate } from "./money.ts";

export interface PaymentInput {
  amountMinor?: number | null;
  currency?: string | null;
  paidOn?: string | null;
  miles?: number | null;
  milesProgram?: string | null;
  note?: string | null;
}

export interface StoredPayment {
  id: string;
  amountMinor: number | null;
  currency: string | null;
  paidOn: string | null;
  miles: number | null;
  milesProgram: string | null;
  note: string | null;
  /** The other records this same payment covers. A return ticket is one charge. */
  coversRecordIds: string[];
}

/**
 * Attach a payment to a record, replacing whatever was there.
 *
 * Replacing rather than accumulating: a record has one price, and somebody correcting a
 * typo in an amount means to change it, not to have paid twice.
 */
export async function setPayment(
  tx: Tx,
  ownerId: string,
  entityType: "segment" | "stay",
  entityId: string,
  input: PaymentInput,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const owns = await tx.query(
    entityType === "segment"
      ? `SELECT 1 FROM segments WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`
      : `SELECT 1 FROM stays    WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
    [entityId, ownerId],
  );
  if (owns.length === 0) return { ok: false, error: "not_found" };

  const hasMoney =
    input.amountMinor !== null && input.amountMinor !== undefined &&
    Boolean(input.currency) && Boolean(input.paidOn);
  const hasMiles = input.miles !== null && input.miles !== undefined;
  if (!hasMoney && !hasMiles) return { ok: false, error: "nothing_to_record" };

  // Nobody has paid for anything next week. Beyond being nonsense, a future date has no
  // published rate, so the conversion would silently fall back to today's and present it
  // as what the purchase was worth — the exact error this feature exists to avoid.
  //
  // A day of slack, because "today" is not one date. At one in the morning in Istanbul it
  // is still yesterday in UTC, and in Auckland it has been tomorrow for hours — so
  // comparing a traveller's own calendar date against the server's UTC date rejects a
  // perfectly ordinary "I paid for this today" for anybody east of Greenwich after
  // midnight. The slack costs nothing: a rate exists for every day this admits.
  if (hasMoney && input.paidOn! > utcDayFromNow(1)) {
    return { ok: false, error: "paid_in_the_future" };
  }

  // Only payments that cover this record alone. One that also covers the outbound leg of a
  // return belongs to both, and dropping it here would silently delete the other flight's
  // price too.
  await tx.query(
    `DELETE FROM payments p
      WHERE p.owner_id = $1
        AND EXISTS (
          SELECT 1 FROM payment_allocations a
           WHERE a.payment_id = p.id AND a.entity_type = $2 AND a.entity_id = $3)
        AND (SELECT count(*) FROM payment_allocations a WHERE a.payment_id = p.id) = 1`,
    [ownerId, entityType, entityId],
  );

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO payments
       (owner_id, amount_minor, currency, paid_on, miles, miles_program, note)
     VALUES ($1, $2, $3, $4::date, $5, $6, $7)
     RETURNING id`,
    [
      ownerId,
      hasMoney ? input.amountMinor : null,
      hasMoney ? input.currency!.toUpperCase() : null,
      hasMoney ? input.paidOn : null,
      hasMiles ? input.miles : null,
      input.milesProgram ?? null,
      input.note ?? null,
    ],
  );
  const paymentId = inserted[0]!.id;

  await tx.query(
    `INSERT INTO payment_allocations (payment_id, entity_type, entity_id)
     VALUES ($1, $2, $3)`,
    [paymentId, entityType, entityId],
  );

  return { ok: true, id: paymentId };
}

/** The UTC calendar date `days` from now, as `YYYY-MM-DD`. */
function utcDayFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

export async function clearPayment(
  tx: Tx,
  ownerId: string,
  entityType: "segment" | "stay",
  entityId: string,
): Promise<boolean> {
  const removed = await tx.query(
    `DELETE FROM payments p
      WHERE p.owner_id = $1
        AND EXISTS (
          SELECT 1 FROM payment_allocations a
           WHERE a.payment_id = p.id AND a.entity_type = $2 AND a.entity_id = $3)
        AND (SELECT count(*) FROM payment_allocations a WHERE a.payment_id = p.id) = 1
      RETURNING p.id`,
    [ownerId, entityType, entityId],
  );
  return removed.length > 0;
}

/** Every payment in the archive, keyed by the record it covers. */
export async function loadPayments(ownerId: string): Promise<Map<string, StoredPayment>> {
  const rows = await query<{
    id: string;
    amount_minor: string | null;
    currency: string | null;
    paid_on: string | null;
    miles: string | null;
    miles_program: string | null;
    note: string | null;
    entity_id: string;
    covers: string[];
  }>(
    `SELECT p.id, p.amount_minor, p.currency,
            to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on,
            p.miles, p.miles_program, p.note,
            a.entity_id,
            array_agg(a2.entity_id::text) AS covers
       FROM payments p
       JOIN payment_allocations a  ON a.payment_id  = p.id
       JOIN payment_allocations a2 ON a2.payment_id = p.id
      WHERE p.owner_id = $1
      GROUP BY p.id, a.entity_id`,
    [ownerId],
  );

  const byRecord = new Map<string, StoredPayment>();
  for (const row of rows) {
    byRecord.set(row.entity_id, {
      id: row.id,
      amountMinor: row.amount_minor === null ? null : Number(row.amount_minor),
      currency: row.currency,
      paidOn: row.paid_on,
      miles: row.miles === null ? null : Number(row.miles),
      milesProgram: row.miles_program,
      note: row.note,
      coversRecordIds: row.covers.filter((id) => id !== row.entity_id),
    });
  }
  return byRecord;
}

/**
 * The rate for a currency on a day, or the last one published before it.
 *
 * The ECB does not publish at weekends or on TARGET holidays, so a Saturday purchase has
 * no rate of its own. Reaching back to Friday is the right answer and the honest one, and
 * `approximate` says so rather than pretending Saturday had a fixing.
 */
type DatedRate = Rate & { approximate: boolean };

/**
 * Rates already looked up during one request.
 *
 * Without it, pricing an archive was twelve queries per payment — two for the payment's
 * own currency and two for each of five targets — so a hundred priced records cost twelve
 * hundred round trips on every screen load. Most of those are the same question: today's
 * euro rate is identical for every payment, and a trip's records were usually paid for on
 * the same day. Remembering the answer turns that into roughly one query per distinct
 * currency and day.
 *
 * Per request, never global. A rate for a past day never changes, but "today" does, and a
 * cache that outlives the request would eventually answer yesterday's question.
 */
export class RateBook {
  private readonly seen = new Map<string, Promise<DatedRate | null>>();

  lookup(currency: string, day: string): Promise<DatedRate | null> {
    const key = `${currency.toUpperCase()}|${day}`;
    let pending = this.seen.get(key);
    if (!pending) {
      pending = fetchRate(currency, day);
      this.seen.set(key, pending);
    }
    return pending;
  }
}

export async function rateOn(
  currency: string,
  day: string,
  book?: RateBook,
): Promise<DatedRate | null> {
  return book ? book.lookup(currency, day) : fetchRate(currency, day);
}

async function fetchRate(currency: string, day: string): Promise<DatedRate | null> {
  if (currency.toUpperCase() === "EUR") {
    return { ...EUR_RATE, day, approximate: false };
  }
  const rows = await query<{ rate: string; day: string }>(
    `SELECT rate, to_char(day, 'YYYY-MM-DD') AS day
       FROM fx_rates
      WHERE currency = $1 AND day <= $2::date
      ORDER BY day DESC
      LIMIT 1`,
    [currency.toUpperCase(), day],
  );
  const row = rows[0];
  if (!row) return null;
  return { rate: Number(row.rate), day: row.day, approximate: row.day !== day };
}

export interface ValuedPayment extends StoredPayment {
  /** What it was worth on the day it was paid. */
  then: Conversion[];
  /** What the same amount is worth today. */
  now: Conversion[];
  /** True when the purchase day had no published rate and an earlier one was used. */
  approximate: boolean;
}

/**
 * Price one payment in a set of currencies, twice over.
 *
 * Both halves come from the same table, which is why this costs one query per currency
 * and no network at all.
 */
export async function valuePayment(
  payment: StoredPayment,
  into: readonly string[],
  book: RateBook = new RateBook(),
): Promise<ValuedPayment> {
  if (payment.amountMinor === null || !payment.currency || !payment.paidOn) {
    return { ...payment, then: [], now: [], approximate: false };
  }

  const today = new Date().toISOString().slice(0, 10);
  const sourceThen = await rateOn(payment.currency, payment.paidOn, book);
  const sourceNow = await rateOn(payment.currency, today, book);
  if (!sourceThen || !sourceNow) {
    return { ...payment, then: [], now: [], approximate: false };
  }

  const then: Conversion[] = [];
  const now: Conversion[] = [];

  for (const target of into) {
    if (target.toUpperCase() === payment.currency) continue;

    const targetThen = await rateOn(target, payment.paidOn, book);
    const targetNow = await rateOn(target, today, book);
    if (!targetThen || !targetNow) continue;

    then.push({
      ...convert(payment.amountMinor, payment.currency, sourceThen, target, targetThen),
      asOf: payment.paidOn,
      approximate: sourceThen.approximate || targetThen.approximate,
    });
    now.push({
      ...convert(payment.amountMinor, payment.currency, sourceNow, target, targetNow),
      asOf: sourceNow.day,
      approximate: false,
    });
  }

  return { ...payment, then, now, approximate: sourceThen.approximate };
}
