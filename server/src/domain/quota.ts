/**
 * Automatic-document quota.
 *
 * The rule that matters: a unit is charged once, when a document is *accepted for
 * processing*, and never for a system failure or for re-sending something we already
 * hold. A user who hits an outage and loses three of their thirty documents will not
 * trust the counter again, and the counter is the thing they are paying for.
 */

export const PLANS = ["member", "plus", "tier777"] as const;
export type Plan = (typeof PLANS)[number];

export const MONTHLY_ALLOWANCE: Record<Plan, number> = {
  member: 5,
  plus: 30,
  tier777: 100,
};

/**
 * 777's first month: bulk history import.
 *
 * A decade of forwarded bookings arrives at once, and at the monthly allowance it would take
 * a year to read. So the first month on 777 reads up to this many — once per account, and
 * one pool for a family like every other month (docs/economics.md). The cost is bounded:
 * about $3.50 of reading, once.
 */
export const FIRST_MONTH_777_ALLOWANCE = 500;

/** How many documents a month this plan reads, in the first month on 777 or any other. */
export function allowanceFor(plan: Plan, firstMonthOf777 = false): number {
  return plan === "tier777" && firstMonthOf777 ? FIRST_MONTH_777_ALLOWANCE : MONTHLY_ALLOWANCE[plan];
}

export interface QuotaState {
  plan: Plan;
  periodStart: string; // YYYY-MM-DD
  used: number;
  allowance: number;
  remaining: number;
}

export interface QuotaDecision {
  allowed: boolean;
  reason?: "quota_exhausted";
  state: QuotaState;
}

/**
 * The billing period starts on the user's anchor day — the day of the month they
 * subscribed — not on the 1st. Clamped for short months so an anchor of the 31st does not
 * skip February entirely.
 */
export function periodStart(now: Date, anchorDay: number): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const clamp = (y: number, m: number) => Math.min(anchorDay, daysInMonth(y, m));

  const thisMonthStart = clamp(year, month);
  if (now.getUTCDate() >= thisMonthStart) {
    return isoDate(year, month, thisMonthStart);
  }
  const prevMonth = month === 0 ? 11 : month - 1;
  const prevYear = month === 0 ? year - 1 : year;
  return isoDate(prevYear, prevMonth, clamp(prevYear, prevMonth));
}

/**
 * The day the next allowance begins — what "read on the 22nd" means.
 *
 * One month on from the current period's start, clamped the same way, so an anchor of
 * the 31st resets on 28 February and not on 3 March.
 */
export function nextPeriodStart(now: Date, anchorDay: number): string {
  const [year, month] = periodStart(now, anchorDay).split("-").map(Number) as [number, number];
  // `month` is 1-based, which makes it the next month's 0-based index.
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 0 : month;
  return isoDate(nextYear, nextMonth, Math.min(anchorDay, daysInMonth(nextYear, nextMonth)));
}

export function evaluate(params: {
  plan: Plan;
  used: number;
  periodStart: string;
  /** When it is not the plan's usual monthly figure — 777's first month. */
  allowance?: number;
}): QuotaDecision {
  const allowance = params.allowance ?? MONTHLY_ALLOWANCE[params.plan];
  const remaining = Math.max(0, allowance - params.used);
  const state: QuotaState = {
    plan: params.plan,
    periodStart: params.periodStart,
    used: params.used,
    allowance,
    remaining,
  };
  return remaining > 0
    ? { allowed: true, state }
    : { allowed: false, reason: "quota_exhausted", state };
}

/**
 * Whether this import should consume a unit.
 *
 * Manual entry is free — the user did the work. A retry of a job that already charged is
 * free. A duplicate of a document we already hold is free. Everything else costs one.
 */
export function shouldCharge(params: {
  source: "manual" | "document" | "forwarded_email" | "connected_account";
  alreadyCharged: boolean;
  isDuplicateDocument: boolean;
}): boolean {
  if (params.source === "manual") return false;
  if (params.alreadyCharged) return false;
  if (params.isDuplicateDocument) return false;
  return true;
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function isoDate(year: number, monthIndex: number, day: number): string {
  const m = String(monthIndex + 1).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${year}-${m}-${d}`;
}
