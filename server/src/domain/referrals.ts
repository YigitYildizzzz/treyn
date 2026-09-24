/**
 * Who earns a referral reward, and who does not.
 *
 * The economics only work one way round. An invited friend who becomes a real user is
 * worth far more than the reward costs; an invited friend who is the same person with a
 * second mailbox is pure loss, and loss that scales, because nothing stops them doing it
 * a hundred times. So every rule here exists to separate those two cases, and the reward
 * is deliberately hung on the one thing that cannot be manufactured for free: a real
 * booking, from a real provider, that nobody has claimed before.
 *
 * The rules are pure functions over facts the caller has already looked up. A fraud rule
 * that cannot be tested is not a fraud rule, and these have to keep working after somebody
 * refactors the query underneath them.
 */

export const REFERRAL_RULE_VERSION = "referral.v1";

/**
 * Worth about as much as one provider-confirmed flight.
 *
 * Status is meant to be earned by travelling, so a referral is priced as a good week
 * rather than a shortcut. With the yearly cap below, invitations alone top out at 400
 * points — short of the 500 the third tier needs and nowhere near the fourth. Nobody
 * recruits their way to the top of the ladder.
 */
export const REFERRAL_POINTS = 40;

/**
 * Three, not five.
 *
 * The cost either way is rounding error — a granted month is about thirteen cents of
 * parsing — so the number should be chosen for whether people actually reach it. Five is
 * a target most people abandon at two. Three is a target people finish, and a finished
 * referral is worth more to us than an abandoned one is cheap.
 */
export const REFERRALS_PER_FREE_MONTH = 3;

/**
 * Caps the blast radius of a scheme we have not thought of yet.
 *
 * Ten a year is far more than an enthusiastic user will ever reach and far less than a
 * farm needs to be worth running. It costs us at most three granted months a year per
 * account, and it means a hole in the rules above is a bounded loss rather than an open
 * tap.
 */
export const MAX_REWARDED_PER_YEAR = 10;

/** The entitlement a completed set grants. Not a store product; we issue it ourselves. */
export const REFERRAL_PRODUCT_ID = "plus_referral";
export const REFERRAL_STORE = "treyn";

export type RejectReason =
  | "self_referral"
  | "same_mailbox"
  | "same_traveller"
  | "locator_already_claimed"
  | "no_booking_evidence"
  | "yearly_cap";

/** What the rules need to know. Every field is looked up before `qualify` is called. */
export interface QualificationFacts {
  inviterId: string;
  inviteeId: string;
  /** Normalised mailboxes, from `emailIdentity`. */
  inviterMailbox: string;
  inviteeMailbox: string;
  /** From the invitee's first confirmed record. Null when the document named nobody. */
  travellerNameHmac: string | null;
  /** From the same record. Null when the document carried no booking reference. */
  locatorHmac: string | null;
  /** This inviter has already been paid for a record in this traveller's name. */
  travellerAlreadyCounted: boolean;
  /** Any inviter has already been paid for this exact booking. */
  locatorAlreadyClaimed: boolean;
  /** Rewards this inviter has earned in the last rolling year. */
  rewardedInLastYear: number;
}

export type Qualification =
  | { ok: true }
  | { ok: false; reason: RejectReason; explanation: string };

export function qualify(facts: QualificationFacts): Qualification {
  if (facts.inviterId === facts.inviteeId) {
    return refuse("self_referral", "An account cannot invite itself.");
  }

  // The cheapest attack there is: same inbox, second address. Gmail hands out infinite
  // aliases of one mailbox for free, which is exactly why `emailIdentity` collapses them
  // before this comparison rather than after.
  if (facts.inviterMailbox && facts.inviterMailbox === facts.inviteeMailbox) {
    return refuse("same_mailbox", "That account shares a mailbox with the inviter.");
  }

  // Without a booking reference there is nothing distinguishing a real first trip from a
  // typed-in one, and the whole scheme rests on that distinction.
  if (!facts.locatorHmac) {
    return refuse(
      "no_booking_evidence",
      "Their first record had no booking reference, so we cannot tell it apart from a manual entry.",
    );
  }

  if (facts.locatorAlreadyClaimed) {
    return refuse(
      "locator_already_claimed",
      "That booking has already counted towards a referral.",
    );
  }

  if (!facts.travellerNameHmac) {
    return refuse(
      "no_booking_evidence",
      "Their first record did not name a traveller.",
    );
  }

  // "A different friend each time" is the promise on the rewards screen. One person with
  // several addresses still books under one name.
  if (facts.travellerAlreadyCounted) {
    return refuse("same_traveller", "You have already been credited for this traveller.");
  }

  if (facts.rewardedInLastYear >= MAX_REWARDED_PER_YEAR) {
    return refuse(
      "yearly_cap",
      `Referral rewards are capped at ${MAX_REWARDED_PER_YEAR} a year.`,
    );
  }

  return { ok: true };
}

function refuse(reason: RejectReason, explanation: string): Qualification {
  return { ok: false, reason, explanation };
}

/**
 * Collapse an address to the mailbox it actually reaches.
 *
 * Gmail ignores dots and everything after a `+`, so one account owns unlimited distinct-
 * looking addresses at no cost. Most other providers honour the `+` convention too. This
 * is used to gate a reward and nothing else — never to decide whether two people are the
 * same person, because they might genuinely not be.
 */
export function emailIdentity(address: string): string {
  const trimmed = address.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return trimmed;

  let local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);

  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);

  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replaceAll(".", "");
    return `${local}@gmail.com`;
  }

  return `${local}@${domain}`;
}

/**
 * How many completed sets of invitations the inviter has earned, and how far into the
 * next one they are.
 *
 * Granted months are counted separately from qualified referrals so that raising
 * `REFERRALS_PER_FREE_MONTH` later cannot retroactively un-grant a month somebody already
 * has: the ledger of what was granted is the record, this is only the progress bar.
 */
export function monthsEarned(qualifiedCount: number): number {
  return Math.floor(qualifiedCount / REFERRALS_PER_FREE_MONTH);
}

export function towardsNextMonth(qualifiedCount: number): {
  have: number;
  need: number;
} {
  return {
    have: qualifiedCount % REFERRALS_PER_FREE_MONTH,
    need: REFERRALS_PER_FREE_MONTH,
  };
}

/**
 * Invite codes are read off a screen and typed by hand, so the alphabet leaves out the
 * characters people get wrong: no O/0, no I/1/L. Eight characters from a 31-letter
 * alphabet is about 40 bits — far too sparse to guess your way into somebody's credit.
 */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function formatInviteCode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

/** Accepts what a person typed: case and spacing are not part of the code. */
export function normaliseInviteCode(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase();
}
