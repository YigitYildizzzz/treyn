/**
 * Spending the monthly allowance, against the database.
 *
 * `quota.ts` holds the rules; this is where they meet concurrent requests. Two forwarded
 * emails landing in the same second both read "one left" if the check and the charge are
 * separate statements, and both get read. So the charge *is* the check: one conditional
 * increment that either takes a unit or reports there was none to take.
 */
import { planForUser } from "../auth.ts";
import { emit, queryOne, transaction, type Tx } from "../db.ts";
import { billingAnchorDay } from "./billing-anchor.ts";
import { MONTHLY_ALLOWANCE, nextPeriodStart, periodStart, type Plan } from "./quota.ts";

export interface QuotaPeriod {
  plan: Plan;
  /** YYYY-MM-DD: the key usage is counted under. */
  period: string;
  allowance: number;
  /** YYYY-MM-DD: when the next allowance begins. */
  resetsOn: string;
}

/** Which period's allowance applies to this person now, and how large it is. */
export async function quotaPeriodFor(userId: string, plan?: Plan, now: Date = new Date()): Promise<QuotaPeriod> {
  const [resolvedPlan, anchor] = await Promise.all([
    plan ?? planForUser(userId),
    billingAnchorDay(userId),
  ]);
  return {
    plan: resolvedPlan,
    period: periodStart(now, anchor),
    allowance: MONTHLY_ALLOWANCE[resolvedPlan],
    resetsOn: nextPeriodStart(now, anchor),
  };
}

/**
 * Take one unit of the allowance if one is left. True if it was taken.
 *
 * A single statement, so it holds under concurrency: the row lock taken by the upsert
 * serialises two charges for the same period, and the second sees the first's count.
 */
export async function chargeOne(tx: Tx, userId: string, quota: QuotaPeriod): Promise<boolean> {
  const row = await tx.queryOne<{ used: number }>(
    `INSERT INTO quota_usage (user_id, period_start, used)
     SELECT $1, $2, 1 WHERE $3::int > 0
     ON CONFLICT (user_id, period_start) DO UPDATE SET used = quota_usage.used + 1
      WHERE quota_usage.used < $3::int
     RETURNING used`,
    [userId, quota.period, quota.allowance],
  );
  return row !== null;
}

/**
 * Read what was held back, oldest first, for as long as the allowance lasts.
 *
 * Called wherever allowance may have appeared since the documents arrived: when the list
 * is fetched (a new period may have begun) and when a plan is bought. Idempotent, and safe
 * to run twice at once — each held job is claimed under a row lock, and a job one caller
 * is releasing is skipped by the other rather than read twice.
 */
export async function releaseHeldImports(userId: string, known?: QuotaPeriod): Promise<number> {
  // Nearly everybody has nothing held. That answer should cost one indexed lookup, not a
  // plan resolution, on every refresh of the archive.
  const any = await queryOne(
    `SELECT 1 FROM import_jobs WHERE user_id = $1 AND state = 'held' LIMIT 1`,
    [userId],
  );
  if (!any) return 0;

  const quota = known ?? (await quotaPeriodFor(userId));

  return transaction(async (tx) => {
    const held = await tx.query<{ id: string; source: string }>(
      `SELECT id, source FROM import_jobs
        WHERE user_id = $1 AND state = 'held'
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED`,
      [userId],
    );

    let released = 0;
    for (const job of held) {
      if (!(await chargeOne(tx, userId, quota))) break;
      await tx.query(
        `UPDATE import_jobs
            SET state = 'received', quota_charged = true, quota_period = $2, updated_at = now()
          WHERE id = $1`,
        [job.id, quota.period],
      );
      // In the same transaction as the state change, so the worker is only ever woken for
      // a job that really was released.
      await emit(tx, {
        aggregateId: job.id,
        type: "import.received",
        payload: { userId, source: job.source, released: true },
      });
      released += 1;
    }
    return released;
  });
}
