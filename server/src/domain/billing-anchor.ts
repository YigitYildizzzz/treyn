/**
 * Which day of the month a person's allowance resets on.
 *
 * This was a hardcoded 14 with a note to come back to it, which meant everybody's quota
 * reset on the same day regardless of when they subscribed — so somebody who paid on the
 * 20th got six days of the next month's allowance for free, and somebody who paid on the
 * 10th lost four days of what they bought.
 *
 * The anchor is not stored anywhere directly, but it is recoverable: a subscription's
 * `valid_until` falls on its renewal day, which is the day it was bought. For an account
 * with no subscription there is nothing to renew, so the allowance runs from the day the
 * account was made.
 */
import { effectiveEntitlement, type LiveEntitlement } from "../auth.ts";
import { liveEntitlementSql } from "../billing/entitlements.ts";
import { query, queryOne } from "../db.ts";

export async function billingAnchorDay(userId: string): Promise<number> {
  // The same rule plan resolution uses, for the same reason: nothing sweeps a lapsed grant
  // back to 'expired', so without it a referral month that ended in March keeps deciding
  // when somebody's allowance resets for ever. And the same choice among several — the
  // entitlement that decides the plan — so a month of Plus earned by a 777 member does not
  // move the day their 777 allowance resets. The day is read by Postgres, as it always was,
  // so the answer does not shift with the time zone this process happens to run in.
  const live = await query<LiveEntitlement & { day: number }>(
    `SELECT en.product_id, en.store, en.valid_until, EXTRACT(DAY FROM en.valid_until)::int AS day
       FROM entitlements en
      WHERE en.user_id = $1
        AND en.valid_until IS NOT NULL
        AND ${liveEntitlementSql("en")}`,
    [userId],
  );

  const renewal = effectiveEntitlement(live);
  const row = renewal
    ? { anchor: renewal.day }
    : await queryOne<{ anchor: number }>(
        `SELECT EXTRACT(DAY FROM created_at)::int AS anchor FROM users WHERE id = $1`,
        [userId],
      );

  const anchor = Number(row?.anchor);
  // A day outside 1–31 cannot come from a date, but a missing user can produce NaN and
  // that would silently become an invalid period key rather than an error anybody sees.
  return Number.isInteger(anchor) && anchor >= 1 && anchor <= 31 ? anchor : 1;
}
