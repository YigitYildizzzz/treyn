import type { Context, MiddlewareHandler } from "hono";
import { liveEntitlementSql } from "./billing/entitlements.ts";
import { query, queryOne } from "./db.ts";
import { hashSessionToken } from "./lib/crypto.ts";

/**
 * Session authentication.
 *
 * Only the hash of a token is stored, so a database dump does not hand out live sessions.
 * Every authenticated route reads the user id from here — never from a request body or a
 * path parameter, which the caller controls.
 */

export interface AuthedUser {
  id: string;
  email: string;
  plan: "member" | "plus" | "tier777";
}

declare module "hono" {
  interface ContextVariableMap {
    user: AuthedUser;
  }
}

export const requireAuth: MiddlewareHandler = async (c, next) => {
  const header = c.req.header("authorization");
  if (!header?.startsWith("Bearer ")) {
    return c.json({ error: "unauthorized" }, 401);
  }

  const user = await resolveSession(header.slice("Bearer ".length).trim());
  if (!user) {
    return c.json({ error: "unauthorized" }, 401);
  }

  c.set("user", user);
  await next();
};

export async function resolveSession(token: string): Promise<AuthedUser | null> {
  if (!token) return null;

  // Every live entitlement, not the first one: which of them decides the plan is a rule
  // about plans, and it lives in `effectiveEntitlement` rather than in an ORDER BY.
  const row = await queryOne<{ id: string; email: string; entitlements: LiveEntitlement[] | null }>(
    `SELECT u.id, u.email, e.entitlements
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN LATERAL (
         SELECT json_agg(json_build_object(
                  'product_id', en.product_id, 'store', en.store, 'valid_until', en.valid_until
                )) AS entitlements
           FROM entitlements en
          WHERE en.user_id = u.id
            AND ${liveEntitlementSql("en")}
       ) e ON true
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
        AND u.deleted_at IS NULL`,
    [hashSessionToken(token)],
  );

  if (!row) return null;
  const effective = effectiveEntitlement(row.entitlements ?? []);
  return { id: row.id, email: row.email, plan: planFor(effective?.product_id ?? null) };
}

/** An entitlement that `liveEntitlementSql` let through, as the plan rules need it. */
export type LiveEntitlement = {
  product_id: string;
  store: string;
  /** A timestamp string from `json_agg`, a Date from a plain query. */
  valid_until: string | Date | null;
};

/** Every entitlement of this person's that is live right now. */
export async function liveEntitlements(userId: string): Promise<LiveEntitlement[]> {
  return query<LiveEntitlement>(
    `SELECT en.product_id, en.store, en.valid_until
       FROM entitlements en
      WHERE en.user_id = $1
        AND ${liveEntitlementSql("en")}`,
    [userId],
  );
}

/**
 * The plan somebody is on, for work that arrives without a session — a forwarded email,
 * a store notification. Decided exactly as a signed-in request decides it.
 */
export async function planForUser(userId: string): Promise<AuthedUser["plan"]> {
  return planFor(effectiveEntitlement(await liveEntitlements(userId))?.product_id ?? null);
}

const PLAN_RANK: Record<AuthedUser["plan"], number> = { member: 0, plus: 1, tier777: 2 };

/**
 * The entitlement that decides somebody's plan, when they hold more than one.
 *
 * The best plan wins, not the one that runs longest. Somebody on 777 who also earned a
 * month of Plus by inviting friends is on 777 — including the fortnight when their 777
 * renews sooner than the Plus month ends, which is exactly when ordering by end date used
 * to hand a paying 777 member the Plus allowance. Between two entitlements to the same
 * plan, the later end date is the one that says when it renews; no end date is latest.
 */
export function effectiveEntitlement<T extends LiveEntitlement>(entries: readonly T[]): T | null {
  const end = (e: T) => (e.valid_until === null ? Infinity : new Date(e.valid_until).getTime());
  let best: T | null = null;
  for (const entry of entries) {
    if (!best) {
      best = entry;
      continue;
    }
    const rank = PLAN_RANK[planFor(entry.product_id)] - PLAN_RANK[planFor(best.product_id)];
    if (rank > 0 || (rank === 0 && end(entry) > end(best))) best = entry;
  }
  return best;
}

/**
 * Store product ids map to plans here and nowhere else.
 *
 * An unknown product falls back to `member` rather than to a paid tier: if the mapping is
 * ever wrong, the failure should be a user who is under-served and complains, not one who
 * silently gets a plan nobody billed for.
 */
export function planFor(productId: string | null): AuthedUser["plan"] {
  switch (productId) {
    case "plus_monthly":
    case "plus_yearly":
    // Earned by inviting friends who went on to archive a real trip. Identical to a paid
    // month in what it unlocks: a reward that is visibly worse than the thing it stands in
    // for is not a reward.
    case "plus_referral":
      return "plus";
    case "tier777_monthly":
    case "tier777_yearly":
      return "tier777";
    default:
      return "member";
  }
}

export function currentUser(c: Context): AuthedUser {
  return c.get("user");
}
