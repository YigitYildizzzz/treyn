import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_REWARDED_PER_YEAR,
  REFERRAL_POINTS,
  REFERRALS_PER_FREE_MONTH,
  emailIdentity,
  formatInviteCode,
  monthsEarned,
  normaliseInviteCode,
  qualify,
  towardsNextMonth,
  type QualificationFacts,
} from "../src/domain/referrals.ts";
import { normaliseTravellerName } from "../src/lib/crypto.ts";

/** A referral that should be paid. Each test breaks exactly one thing. */
function valid(overrides: Partial<QualificationFacts> = {}): QualificationFacts {
  return {
    inviterId: "inviter",
    inviteeId: "invitee",
    inviterMailbox: "ayse@example.com",
    inviteeMailbox: "mehmet@example.net",
    travellerNameHmac: "hash-of-mehmet",
    locatorHmac: "hash-of-TK7Q2X",
    travellerAlreadyCounted: false,
    locatorAlreadyClaimed: false,
    rewardedInLastYear: 0,
    ...overrides,
  };
}

test("a real friend with a real first booking qualifies", () => {
  assert.deepEqual(qualify(valid()), { ok: true });
});

// ---------------------------------------------------------------- the ways it is gamed

test("an account cannot invite itself", () => {
  const verdict = qualify(valid({ inviterId: "same", inviteeId: "same" }));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.ok === false && verdict.reason, "self_referral");
});

test("a second address on the same mailbox does not count", () => {
  const verdict = qualify(
    valid({ inviterMailbox: "ayse@gmail.com", inviteeMailbox: "ayse@gmail.com" }),
  );
  assert.equal(verdict.ok, false);
  assert.equal(verdict.ok === false && verdict.reason, "same_mailbox");
});

test("a first record with no booking reference earns nothing", () => {
  // This is the rule the whole scheme rests on. Without it, the reward is paid for
  // typing, and typing is free.
  const verdict = qualify(valid({ locatorHmac: null }));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.ok === false && verdict.reason, "no_booking_evidence");
});

test("one booking cannot be sold to two inviters", () => {
  const verdict = qualify(valid({ locatorAlreadyClaimed: true }));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.ok === false && verdict.reason, "locator_already_claimed");
});

test("the same traveller cannot be counted twice by one inviter", () => {
  const verdict = qualify(valid({ travellerAlreadyCounted: true }));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.ok === false && verdict.reason, "same_traveller");
});

test("a record naming nobody earns nothing", () => {
  const verdict = qualify(valid({ travellerNameHmac: null }));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.ok === false && verdict.reason, "no_booking_evidence");
});

test("the yearly cap holds", () => {
  assert.equal(qualify(valid({ rewardedInLastYear: MAX_REWARDED_PER_YEAR - 1 })).ok, true);
  const verdict = qualify(valid({ rewardedInLastYear: MAX_REWARDED_PER_YEAR }));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.ok === false && verdict.reason, "yearly_cap");
});

test("every refusal carries a reason a person could be told", () => {
  const verdict = qualify(valid({ locatorHmac: null }));
  assert.equal(verdict.ok, false);
  if (verdict.ok === false) {
    assert.ok(verdict.explanation.length > 20);
    assert.ok(!verdict.explanation.includes("_"), "reads as a sentence, not a code");
  }
});

// ---------------------------------------------------------------- mailbox collapsing

test("gmail dots and plus-addressing collapse to one mailbox", () => {
  const canonical = "yigityildiz@gmail.com";
  assert.equal(emailIdentity("yigityildiz@gmail.com"), canonical);
  assert.equal(emailIdentity("y.i.g.i.t.yildiz@gmail.com"), canonical);
  assert.equal(emailIdentity("yigityildiz+treyn1@gmail.com"), canonical);
  assert.equal(emailIdentity("Y.IGITYILDIZ+a.b@googlemail.com"), canonical);
});

test("dots are significant outside gmail", () => {
  // Collapsing these would refuse two colleagues at the same company, which is a worse
  // failure than letting one determined person through.
  assert.notEqual(emailIdentity("a.b@fastmail.com"), emailIdentity("ab@fastmail.com"));
});

test("plus-addressing collapses everywhere", () => {
  assert.equal(emailIdentity("ayse+travel@fastmail.com"), "ayse@fastmail.com");
});

test("a malformed address is returned rather than thrown on", () => {
  assert.equal(emailIdentity("  NotAnAddress "), "notanaddress");
});

// ---------------------------------------------------------------- traveller names

test("an airline's passenger format matches a hotel's", () => {
  assert.equal(
    normaliseTravellerName("YILDIZ/YIGIT MR"),
    normaliseTravellerName("Yigit Yildiz"),
  );
});

test("accents and titles do not make two people out of one", () => {
  assert.equal(
    normaliseTravellerName("GÖKÇE ŞAHİN"),
    normaliseTravellerName("Gokce Sahin"),
  );
  assert.equal(normaliseTravellerName("Dr Ayse Kaya"), normaliseTravellerName("AYSE KAYA"));
});

test("different people stay different", () => {
  assert.notEqual(normaliseTravellerName("Ayse Kaya"), normaliseTravellerName("Ayse Koya"));
});

// ---------------------------------------------------------------- progress

test("a free month lands on each completed set", () => {
  assert.equal(monthsEarned(0), 0);
  assert.equal(monthsEarned(REFERRALS_PER_FREE_MONTH - 1), 0);
  assert.equal(monthsEarned(REFERRALS_PER_FREE_MONTH), 1);
  assert.equal(monthsEarned(REFERRALS_PER_FREE_MONTH * 3), 3);
});

test("progress resets after each granted month", () => {
  assert.deepEqual(towardsNextMonth(REFERRALS_PER_FREE_MONTH), {
    have: 0,
    need: REFERRALS_PER_FREE_MONTH,
  });
  assert.deepEqual(towardsNextMonth(REFERRALS_PER_FREE_MONTH + 1), {
    have: 1,
    need: REFERRALS_PER_FREE_MONTH,
  });
});

test("invitations alone cannot reach the upper tiers", () => {
  // Status is meant to be earned by travelling. A year of maximum recruitment has to fall
  // short of the third threshold, or the ladder measures the wrong thing.
  const mostPointsAYearOfInvitingCanEarn = REFERRAL_POINTS * MAX_REWARDED_PER_YEAR;
  assert.ok(
    mostPointsAYearOfInvitingCanEarn < 500,
    `${mostPointsAYearOfInvitingCanEarn} points would buy a tier`,
  );
});

// ---------------------------------------------------------------- invite codes

test("invite codes leave out the characters people mistype", () => {
  const code = formatInviteCode(Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]));
  assert.equal(code.length, 8);
  assert.match(code, /^[A-HJ-NP-Z2-9]+$/, "no O, I, L, 0 or 1");
});

test("a code is accepted however it was typed", () => {
  assert.equal(normaliseInviteCode(" ab2d-3f4h "), "AB2D3F4H");
});
