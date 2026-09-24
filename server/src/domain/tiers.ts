/**
 * Membership tiers.
 *
 * Two axes that must never be collapsed into one:
 *
 *   plan  - what you pay for (member / plus / tier777). Buys features, quota and a
 *           multiplier on what travel earns.
 *   tier  - what you travelled (passenger -> archivist). Buys nothing. It is earned.
 *
 * A tier777 subscriber who never travels stays a Passenger. That is the point: if money
 * could buy the tier, the tier would mean nothing, and the card would be decoration.
 *
 * The plan multiplier is the one place the two axes touch, and it is deliberately a
 * multiplier rather than a grant: a plan on its own still awards zero, because zero
 * qualifying travel times any multiplier is zero. `membership_events` is still only
 * written when a journey qualifies, which is what the schema comment on that table
 * requires.
 *
 * Points are scored on EVIDENCE, not just distance. A journey you documented is worth
 * more than one you typed in from memory. No airline programme can do this, because the
 * airline already owns the record; here the user is the one who brings it, so rewarding
 * the bringing is both fair and exactly the behaviour the product needs.
 */

import { EVIDENCE_LEVELS, type EvidenceLevel } from "./model.ts";
import { PLANS, type Plan } from "./quota.ts";

/**
 * Bump this whenever any number below changes. Awards are stored with the version that
 * produced them, so a new rule never silently rewrites what someone already earned;
 * `membership_events` is keyed on (user, source_event, rule_version).
 */
export const TIER_RULE_VERSION = "tier.v1";

export const TIERS = ["passenger", "explorer", "cartographer", "archivist"] as const;
export type Tier = (typeof TIERS)[number];

/** Points needed within the rolling window. Index matches TIERS. */
export const TIER_THRESHOLD: Record<Tier, number> = {
  passenger: 0,
  explorer: 150,
  cartographer: 500,
  archivist: 1200,
};

/** Qualification looks back this far. Status is a statement about recent travel. */
export const QUALIFYING_WINDOW_DAYS = 365;

/**
 * Card colours, one per tier. The ladder runs paper -> forest -> navy -> graphite, with
 * brass constant throughout, so the progression reads without a legend and every value
 * is already a brand colour rather than a new one invented for a loyalty chart.
 */
export const TIER_CARD: Record<Tier, { base: string; ink: string; accent: string }> = {
  passenger:    { base: "#EFE9DD", ink: "#17191C", accent: "#8A5F22" },
  explorer:     { base: "#123328", ink: "#F4F0E9", accent: "#D9A65C" },
  cartographer: { base: "#17365E", ink: "#F4F0E9", accent: "#D9A65C" },
  archivist:    { base: "#1A1C20", ink: "#F4F0E9", accent: "#D9A65C" },
};

/** What a single qualifying journey is worth before the plan multiplier. */
/**
 * Status is earned by travel we can stand behind.
 *
 * A self-reported record is worth **nothing** here, and that is the whole anti-fraud
 * design. It is not a judgement about the traveller — most people typing in a trip from
 * 2015 are remembering it honestly — it is that we have no way to tell them apart from
 * somebody typing in Tokyo because the card looks better with Tokyo on it.
 *
 * The record still exists. It sits in the archive, it draws a line on the atlas, it
 * counts in "journeys" and "countries" — because it is that person's own history and we
 * are not the arbiter of it. What it does not do is buy status, and status is what a
 * lounge partner is eventually asked to honour. A tier anybody can type their way into is
 * a tier no partner can accept, which would cost us the thing the whole membership rests
 * on.
 *
 * This is also why blocking edits was not the answer on its own: manual entry opens the
 * same door far wider, and closing one while leaving the other is a rule that only stops
 * honest people.
 */
export const EVIDENCE_POINTS: Record<EvidenceLevel, number> = {
  self_reported: 0,
  document_supported: 25,
  provider_confirmed: 40,
};

/**
 * TREYN's whole claim is that a journey is rarely one flight. A trip that actually mixes
 * modes is the trip no airline programme would have counted, so it earns more here.
 */
export const MULTIMODE_BONUS = 15;

/** Paid plans multiply what travel earns. They never award on their own. */
export const PLAN_MULTIPLIER: Record<Plan, number> = {
  member: 1,
  plus: 1.5,
  tier777: 2,
};

export interface QualifyingJourney {
  /** Best evidence level across the journey's own records. */
  evidence: EvidenceLevel;
  /** Distinct transport modes actually used (flight, rail, bus, ferry...). */
  modes: number;
  /** True once the journey has finished. Future travel earns nothing yet. */
  completed: boolean;
}

export interface Award {
  points: number;
  base: number;
  bonus: number;
  multiplier: number;
  ruleVersion: string;
}

/**
 * Score one journey.
 *
 * Rounding is floor, so the number shown can never be larger than the number stored, and
 * a multiplier can never invent a point out of rounding.
 */
export function awardFor(journey: QualifyingJourney, plan: Plan): Award {
  const multiplier = PLAN_MULTIPLIER[plan];
  if (!journey.completed) {
    return { points: 0, base: 0, bonus: 0, multiplier, ruleVersion: TIER_RULE_VERSION };
  }

  const base = EVIDENCE_POINTS[journey.evidence];
  // The bonus rides on the base rather than beside it. Otherwise a typed-in trip with two
  // legs would earn fifteen points for being unverifiable in two different ways, and the
  // door this rule exists to close would still be open a crack.
  const bonus = base > 0 && journey.modes >= 2 ? MULTIMODE_BONUS : 0;
  const points = Math.floor((base + bonus) * multiplier);

  return { points, base, bonus, multiplier, ruleVersion: TIER_RULE_VERSION };
}

/** The tier a points total sits in. */
export function tierFor(points: number): Tier {
  let held: Tier = "passenger";
  for (const tier of TIERS) {
    if (points >= TIER_THRESHOLD[tier]) held = tier;
  }
  return held;
}

/** The next rung, or null at the top. */
export function nextTier(current: Tier): Tier | null {
  const i = TIERS.indexOf(current);
  return (i >= 0 ? TIERS[i + 1] : undefined) ?? null;
}

export interface TierStanding {
  tier: Tier;
  points: number;
  next: Tier | null;
  pointsToNext: number | null;
  /** 0..1 through the current rung, for a progress bar. */
  progress: number;
}

export function standing(points: number): TierStanding {
  const tier = tierFor(points);
  const next = nextTier(tier);
  if (!next) {
    return { tier, points, next: null, pointsToNext: null, progress: 1 };
  }

  const floor = TIER_THRESHOLD[tier];
  const ceiling = TIER_THRESHOLD[next];
  const span = ceiling - floor;

  return {
    tier,
    points,
    next,
    pointsToNext: ceiling - points,
    progress: span > 0 ? Math.min(1, Math.max(0, (points - floor) / span)) : 1,
  };
}

/**
 * Sum awards that fall inside the rolling window.
 *
 * Status is not a trophy cabinet: an award that has aged out of the window stops
 * counting, which is why the row is kept rather than deleted.
 */
export function pointsInWindow(
  awards: readonly { points: number; awardedAt: Date }[],
  now: Date,
): number {
  const cutoff = now.getTime() - QUALIFYING_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return awards.reduce((sum, a) => (a.awardedAt.getTime() >= cutoff ? sum + a.points : sum), 0);
}

/** Guards so a bad string from the wire cannot become a tier or a plan. */
export function isTier(value: string): value is Tier {
  return (TIERS as readonly string[]).includes(value);
}
export function isPlan(value: string): value is Plan {
  return (PLANS as readonly string[]).includes(value);
}
export function isEvidenceLevel(value: string): value is EvidenceLevel {
  return (EVIDENCE_LEVELS as readonly string[]).includes(value);
}
