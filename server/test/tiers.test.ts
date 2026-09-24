import { test } from "node:test";
import assert from "node:assert/strict";
import {
  awardFor,
  nextTier,
  PLAN_MULTIPLIER,
  pointsInWindow,
  QUALIFYING_WINDOW_DAYS,
  standing,
  TIER_CARD,
  TIER_THRESHOLD,
  TIERS,
  tierFor,
} from "../src/domain/tiers.ts";

test("the ladder is ordered and every rung has a distinct card", () => {
  const thresholds = TIERS.map((t) => TIER_THRESHOLD[t]);
  assert.deepEqual(thresholds, [...thresholds].sort((a, b) => a - b));
  assert.equal(new Set(thresholds).size, thresholds.length);

  const bases = TIERS.map((t) => TIER_CARD[t].base);
  assert.equal(new Set(bases).size, TIERS.length, "two tiers share a card colour");
});

test("a plan on its own earns nothing", () => {
  // The whole integrity claim in one assertion: no travel, no points, at any price.
  for (const plan of ["member", "plus", "tier777"] as const) {
    const award = awardFor({ evidence: "provider_confirmed", modes: 3, completed: false }, plan);
    assert.equal(award.points, 0);
  }
});

test("evidence is what earns, not the act of claiming", () => {
  const journey = { modes: 1, completed: true } as const;
  const self = awardFor({ ...journey, evidence: "self_reported" }, "member");
  const doc = awardFor({ ...journey, evidence: "document_supported" }, "member");
  const provider = awardFor({ ...journey, evidence: "provider_confirmed" }, "member");

  assert.ok(self.points < doc.points && doc.points < provider.points);
  // Nothing, not a little. A record we cannot stand behind must not buy status, because
  // status is what a lounge partner is eventually asked to honour — and a tier anybody can
  // type their way into is one no partner can accept.
  assert.equal(self.points, 0);
  assert.equal(provider.points, 40);
});

test("a typed-in trip earns nothing however many modes it claims", () => {
  // The multi-mode bonus must not become the back door the base rule just closed.
  const award = awardFor(
    { evidence: "self_reported", modes: 3, completed: true }, "tier777",
  );
  assert.equal(award.points, 0);
  assert.equal(award.bonus, 0);
});

test("a hundred typed-in trips still clear no rung", () => {
  const each = awardFor({ evidence: "self_reported", modes: 2, completed: true }, "tier777");
  assert.equal(each.points * 100, 0, "there is no volume of claiming that earns a tier");
});

test("a trip that mixes modes is worth more than one that does not", () => {
  const one = awardFor({ evidence: "document_supported", modes: 1, completed: true }, "member");
  const two = awardFor({ evidence: "document_supported", modes: 2, completed: true }, "member");
  assert.equal(two.points - one.points, 15);
});

test("the plan multiplies travel rather than replacing it", () => {
  const journey = { evidence: "document_supported", modes: 2, completed: true } as const;
  const member = awardFor(journey, "member");
  const plus = awardFor(journey, "plus");
  const seven = awardFor(journey, "tier777");

  assert.equal(member.points, 40);
  assert.equal(plus.points, 60);
  assert.equal(seven.points, 80);
  assert.equal(plus.multiplier, PLAN_MULTIPLIER.plus);
});

test("points are floored, so a multiplier cannot invent one by rounding", () => {
  // 25 * 1.5 = 37.5 and must not be shown or stored as 38.
  const award = awardFor({ evidence: "document_supported", modes: 1, completed: true }, "plus");
  assert.equal(award.points, 37);
  assert.equal(Number.isInteger(award.points), true);
});

test("every award records the rule that produced it", () => {
  const award = awardFor({ evidence: "self_reported", modes: 1, completed: true }, "member");
  assert.equal(award.ruleVersion, "tier.v1");
});

test("a total sits in the highest rung it has cleared", () => {
  assert.equal(tierFor(0), "passenger");
  assert.equal(tierFor(149), "passenger");
  assert.equal(tierFor(150), "explorer");
  assert.equal(tierFor(499), "explorer");
  assert.equal(tierFor(500), "cartographer");
  assert.equal(tierFor(1199), "cartographer");
  assert.equal(tierFor(1200), "archivist");
  assert.equal(tierFor(99999), "archivist");
});

test("the top rung has no next, and nothing sits above it", () => {
  assert.equal(nextTier("archivist"), null);
  const top = standing(5000);
  assert.equal(top.tier, "archivist");
  assert.equal(top.pointsToNext, null);
  assert.equal(top.progress, 1);
});

test("progress is measured across the current rung, not from zero", () => {
  // Halfway from explorer (150) to cartographer (500) is 325.
  const half = standing(325);
  assert.equal(half.tier, "explorer");
  assert.equal(half.next, "cartographer");
  assert.equal(half.pointsToNext, 175);
  assert.ok(Math.abs(half.progress - 0.5) < 0.001);
});

test("progress never escapes 0..1", () => {
  for (const points of [-50, 0, 149, 150, 1199, 1200, 10_000]) {
    const s = standing(points);
    assert.ok(s.progress >= 0 && s.progress <= 1, `progress out of range at ${points}`);
  }
});

test("status is about recent travel, so old awards stop counting", () => {
  const now = new Date("2026-09-21T00:00:00Z");
  const day = 24 * 60 * 60 * 1000;
  const awards = [
    { points: 100, awardedAt: new Date(now.getTime() - 10 * day) },
    { points: 100, awardedAt: new Date(now.getTime() - (QUALIFYING_WINDOW_DAYS - 1) * day) },
    { points: 500, awardedAt: new Date(now.getTime() - (QUALIFYING_WINDOW_DAYS + 1) * day) },
  ];
  assert.equal(pointsInWindow(awards, now), 200);
});

test("an award exactly on the window edge still counts", () => {
  const now = new Date("2026-09-21T00:00:00Z");
  const edge = new Date(now.getTime() - QUALIFYING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  assert.equal(pointsInWindow([{ points: 7, awardedAt: edge }], now), 7);
});

test("a realistic year of travel lands where the plan copy promises", () => {
  // Eight documented multi-mode journeys: the traveller the product is written for.
  const journey = { evidence: "document_supported", modes: 2, completed: true } as const;
  const year = (plan: "member" | "plus" | "tier777") =>
    Array.from({ length: 8 }, () => awardFor(journey, plan).points).reduce((a, b) => a + b, 0);

  assert.equal(tierFor(year("member")), "explorer");
  assert.equal(tierFor(year("plus")), "explorer");
  assert.equal(tierFor(year("tier777")), "cartographer");

  // Archivist has to stay rare, or the top of the ladder means nothing.
  assert.ok(year("tier777") < TIER_THRESHOLD.archivist);
});
