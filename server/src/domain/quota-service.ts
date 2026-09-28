/**
 * Spending the monthly allowance, against the database.
 *
 * `quota.ts` holds the rules; this is where they meet concurrent requests. Two forwarded
 * emails landing in the same second both read "one left" if the check and the charge are
 * separate statements, and both get read. So the charge *is* the check: one conditional
 * increment that either takes a unit or reports there was none to take.
 */
import { resolvePlan, type PlanHolder } from "../auth.ts";
import { emit, queryOne, transaction, type Tx } from "../db.ts";
import { billingAnchorDay } from "./billing-anchor.ts";
import { allowanceFor, nextPeriodStart, periodStart, type Plan } from "./quota.ts";

export interface QuotaPeriod {
  plan: Plan;
  /**
   * Whose allowance this is: the person's own, or — on a family's 777 — the owner's, which
   * the whole family spends together.
   */
  accountId: string;
  /** YYYY-MM-DD: the key usage is counted under. */
  period: string;
  allowance: number;
  /** YYYY-MM-DD: when the next allowance begins. */
  resetsOn: string;
  /** The day of the month the allowance resets on. */
  anchorDay: number;
  /** 777's first month, which reads more: see `FIRST_MONTH_777_ALLOWANCE`. */
  firstMonth: boolean;
}

/**
 * Which allowance applies to this person now, whose it is, and how large.
 *
 * Takes the person as a session resolved them where there is one, so a request does not
 * decide the plan twice; anything that arrives without a session passes the id.
 */
export async function quotaPeriodFor(who: string | PlanHolder, now: Date = new Date()): Promise<QuotaPeriod> {
  const holder = typeof who === "string" ? await resolvePlan(who) : who;
  const accountId = holder.familyOwnerId ?? holder.id;
  // The pool resets on the owner's day, for everybody in it: one allowance has one period.
  const anchorDay = await billingAnchorDay(accountId);
  const period = periodStart(now, anchorDay);
  const firstMonth = holder.plan === "tier777" && (await historyImportPeriod(accountId, period)) === period;
  return {
    plan: holder.plan,
    accountId,
    period,
    allowance: allowanceFor(holder.plan, firstMonth),
    resetsOn: nextPeriodStart(now, anchorDay),
    anchorDay,
    firstMonth,
  };
}

/**
 * The period this account's first month on 777 fell in, fixing it now if this is the
 * first time the account is seen on 777.
 *
 * Written once and never moved. Nearly every call is a read: the update only matches
 * while the column is still empty, so the answer costs a write exactly once per account.
 */
async function historyImportPeriod(accountId: string, period: string): Promise<string | null> {
  const row = await queryOne<{ period: string | null }>(
    `WITH fixed AS (
       UPDATE users SET history_import_period = $2
        WHERE id = $1 AND history_import_period IS NULL
        RETURNING history_import_period
     )
     SELECT to_char(COALESCE(
              (SELECT history_import_period FROM fixed),
              (SELECT history_import_period FROM users WHERE id = $1)
            ), 'YYYY-MM-DD') AS period`,
    [accountId, period],
  );
  return row?.period ?? null;
}

/**
 * Take one unit of the allowance if one is left. True if it was taken.
 *
 * A single statement, so it holds under concurrency: the row lock taken by the upsert
 * serialises two charges for the same period, and the second sees the first's count —
 * which is what keeps a family of six forwarding at once inside one pool.
 */
export async function chargeOne(tx: Tx, quota: QuotaPeriod): Promise<boolean> {
  const row = await tx.queryOne<{ used: number }>(
    `INSERT INTO quota_usage (user_id, period_start, used)
     SELECT $1, $2, 1 WHERE $3::int > 0
     ON CONFLICT (user_id, period_start) DO UPDATE SET used = quota_usage.used + 1
      WHERE quota_usage.used < $3::int
     RETURNING used`,
    [quota.accountId, quota.period, quota.allowance],
  );
  return row !== null;
}

/** What has been spent from this allowance so far. */
export async function usedIn(quota: QuotaPeriod): Promise<number> {
  const row = await queryOne<{ used: number }>(
    `SELECT used FROM quota_usage WHERE user_id = $1 AND period_start = $2`,
    [quota.accountId, quota.period],
  );
  return row?.used ?? 0;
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

  // Released means read, and reading needs permission. Held bookings of somebody who has
  // withdrawn it stay where they are.
  const permitted = await queryOne<{ granted: boolean }>(
    `SELECT ai_consent_at IS NOT NULL AS granted FROM users WHERE id = $1`,
    [userId],
  );
  if (!permitted?.granted) return 0;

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
      if (!(await chargeOne(tx, quota))) break;
      await tx.query(
        `UPDATE import_jobs
            SET state = 'received', quota_charged = true, quota_period = $2,
                quota_account_id = $3, updated_at = now()
          WHERE id = $1`,
        [job.id, quota.period, quota.accountId],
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
