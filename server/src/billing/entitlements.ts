/**
 * Turning store events into an entitlement.
 *
 * Store webhooks are not a tidy sequence. They arrive out of order, they arrive twice, and
 * a refund can land before the renewal it refunds. Anything that treats arrival order as
 * truth will eventually leave a paying customer locked out, or a refunded one still on a
 * paid plan.
 *
 * Two rules make that survivable, and both are enforced here rather than left to callers:
 *
 *  1. **Order by the store's own timestamp, never by arrival.** An older event never
 *     overwrites the state a newer one already set.
 *  2. **Some states are terminal.** A refund or a revocation is a decision about money
 *     that a late-arriving renewal must not undo.
 */

import { REFERRAL_STORE } from "../domain/referrals.ts";

/**
 * Purchases made in Apple's sandbox — App Review, TestFlight, a build from Xcode.
 *
 * Kept apart from real ones because nobody paid for them, and they reach the production
 * server all the same: App Review buys in the sandbox against the live API, and has to
 * see the plan it bought. Sandbox subscriptions renew every few minutes while somebody is
 * testing, so they end exactly on their date like a month we granted ourselves, rather
 * than getting a paid plan's week of grace — which would have handed every TestFlight
 * tester a free week of 777 per tap.
 */
export const SANDBOX_STORE = "apple_sandbox";

/** Which store a verified Apple transaction belongs to, by the environment it names. */
export function appleStore(environment: string | undefined): string {
  return environment === "Sandbox" ? SANDBOX_STORE : "apple";
}

/** Stores whose entitlements end on their date exactly: nobody paid for a late renewal. */
const EXACT_STORES: readonly string[] = [REFERRAL_STORE, SANDBOX_STORE];

export const ENTITLEMENT_STATES = [
  "active",
  "grace_period",
  "billing_retry",
  "expired",
  "refunded",
  "revoked",
] as const;
export type EntitlementState = (typeof ENTITLEMENT_STATES)[number];

/** States that grant access. Everything else does not, including `grace_period`'s sibling. */
const GRANTING = new Set<EntitlementState>(["active", "grace_period", "billing_retry"]);

/**
 * `billing_retry` still grants access on purpose.
 *
 * Apple keeps retrying a failed payment for up to 60 days. Cutting someone off on the
 * first failed charge punishes an expired card, and the recovery rate over that window is
 * high enough that the goodwill is worth far more than the few weeks of service.
 */
export function grantsAccess(state: EntitlementState): boolean {
  return GRANTING.has(state);
}

/** Money decisions. A late renewal event must not resurrect one of these. */
const TERMINAL = new Set<EntitlementState>(["refunded", "revoked"]);

export function isTerminal(state: EntitlementState): boolean {
  return TERMINAL.has(state);
}

export interface StoreEvent {
  /** Apple's `notificationType`, or the equivalent from another store. */
  type: string;
  subtype?: string | null;
  /** The store's own timestamp for the event. Ordering comes from this, never from arrival. */
  occurredAt: Date;
  productId: string;
  transactionId: string;
  originalTransactionId: string;
  expiresAt: Date | null;
}

export interface EntitlementSnapshot {
  state: EntitlementState;
  productId: string;
  validUntil: Date | null;
  lastEventAt: Date | null;
}

export interface Decision {
  /** Null when the event should be recorded but change nothing. */
  next: EntitlementSnapshot | null;
  reason: string;
}

/**
 * What an event does to the entitlement we already hold.
 */
export function apply(current: EntitlementSnapshot | null, event: StoreEvent): Decision {
  const state = stateFor(event);
  if (!state) {
    return { next: null, reason: `unhandled event type: ${event.type}/${event.subtype ?? "-"}` };
  }

  if (!current) {
    return {
      next: {
        state,
        productId: event.productId,
        validUntil: event.expiresAt,
        lastEventAt: event.occurredAt,
      },
      reason: "first event for this subscription",
    };
  }

  // Strictly older events are dropped. Equal timestamps are allowed through because a
  // duplicate delivery of the same event is harmless — it computes the same state.
  if (current.lastEventAt && event.occurredAt < current.lastEventAt) {
    return { next: null, reason: "event is older than the state we already hold" };
  }

  if (isTerminal(current.state) && !isTerminal(state)) {
    return {
      next: null,
      reason: `${current.state} is terminal; a later ${state} event will not reopen it`,
    };
  }

  return {
    next: {
      state,
      productId: event.productId,
      validUntil: event.expiresAt,
      lastEventAt: event.occurredAt,
    },
    reason: `${current.state} -> ${state}`,
  };
}

/**
 * Apple's notification vocabulary, mapped to ours.
 *
 * The one that catches people out is `DID_CHANGE_RENEWAL_STATUS` with subtype
 * `AUTO_RENEW_DISABLED`: the user cancelled, but they have already paid through the end of
 * the period. Marking that `expired` takes away service they are owed. It changes nothing
 * here — the existing `validUntil` runs out on its own.
 */
function stateFor(event: StoreEvent): EntitlementState | null {
  switch (event.type) {
    case "SUBSCRIBED":
    case "DID_RENEW":
    case "OFFER_REDEEMED":
    case "DID_CHANGE_RENEWAL_PREF":
      return "active";

    case "DID_FAIL_TO_RENEW":
      return event.subtype === "GRACE_PERIOD" ? "grace_period" : "billing_retry";

    // The grace period ran out with the payment still failing. Apple keeps retrying, so
    // this is billing retry, not an expiry — the `EXPIRED` comes if the retries give up.
    case "GRACE_PERIOD_EXPIRED":
      return "billing_retry";

    case "EXPIRED":
      return "expired";

    case "REFUND":
      return "refunded";

    case "REVOKE":
      return "revoked";

    // The user turned auto-renew off. They keep what they paid for until it runs out.
    case "DID_CHANGE_RENEWAL_STATUS":
      return null;

    default:
      return null;
  }
}

// ---------------------------------------------------------------- liveness

/**
 * How long past its paid-through date a store subscription is still honoured while no
 * store event has said otherwise.
 *
 * The webhook is what normally ends a subscription, and it is not reliable enough to be
 * the only thing that does. A notification URL left unset, a certificate misconfigured
 * for a week, an outage longer than Apple keeps retrying — any of those leaves a row
 * saying `active` for somebody who stopped paying, and without a date check it says so
 * for ever. So the date ends it too, just not the moment it passes:
 *
 *  - `active`: a renewal is charged up to a day early, but its notification can arrive
 *    late — Apple retries for about six and a half days. A week covers that, so somebody
 *    who renewed is never briefly downgraded because we heard late.
 *  - `grace_period`: the longest billing grace period Apple offers is 28 days.
 *  - `billing_retry`: Apple's own retry window is 60 days, and this state is kept on
 *    purpose (see `grantsAccess`).
 *
 * At worst somebody who stopped paying keeps their plan for a week longer. Reading costs
 * cents a month, so that week costs next to nothing.
 */
export const LAPSE_ALLOWANCE_DAYS = {
  active: 7,
  grace_period: 28,
  billing_retry: 60,
} as const satisfies Record<"active" | "grace_period" | "billing_retry", number>;

const DAY_MS = 86_400_000;

export interface LivenessInput {
  state: EntitlementState;
  validUntil: Date | null;
  /** Omitted for a store subscription. */
  store?: string;
}

/**
 * Whether an entitlement is still live *right now*.
 *
 * Separate from the stored state because state alone is not enough: an `active` row whose
 * `validUntil` passed long ago is not active, it is just a row nobody has updated. Reading
 * this rather than the raw state is what stops a missed webhook from granting free service
 * for ever.
 *
 * `liveEntitlementSql` is the same rule for queries. The two are built from the same
 * constants and tested against each other, because this function being right was never
 * enough on its own: plan resolution ran its own copy in SQL, and that copy never checked
 * the date.
 */
export function isLive(entry: LivenessInput, now: Date = new Date()): boolean {
  if (!grantsAccess(entry.state)) return false;
  // A month we granted ourselves has no webhook coming, so nothing else will end it —
  // and nobody paid for a late renewal to be protected. It ends on its date, exactly.
  if (entry.store !== undefined && EXACT_STORES.includes(entry.store)) {
    return entry.validUntil !== null && entry.validUntil > now;
  }
  if (!entry.validUntil) return true;
  const allowance = LAPSE_ALLOWANCE_DAYS[entry.state as keyof typeof LAPSE_ALLOWANCE_DAYS] * DAY_MS;
  return entry.validUntil.getTime() + allowance > now.getTime();
}

/**
 * `isLive` as a SQL condition over the `entitlements` row aliased `alias`.
 *
 * Generated from the same constants rather than written out, so the two cannot drift
 * apart: a state added to `GRANTING` or an allowance changed above changes both. Every
 * value interpolated here is a constant in this file, never input.
 */
export function liveEntitlementSql(alias: string): string {
  const granting = [...GRANTING].map((s) => `'${s}'`).join(", ");
  const allowances = Object.entries(LAPSE_ALLOWANCE_DAYS)
    .map(([state, days]) => `WHEN '${state}' THEN ${days}`)
    .join(" ");
  return `(${alias}.state IN (${granting})
    AND CASE
      WHEN ${alias}.store IN (${EXACT_STORES.map((store) => `'${store}'`).join(", ")}) THEN ${alias}.valid_until > now()
      WHEN ${alias}.valid_until IS NULL THEN true
      ELSE ${alias}.valid_until > now() - make_interval(days => CASE ${alias}.state ${allowances} END)
    END)`;
}
