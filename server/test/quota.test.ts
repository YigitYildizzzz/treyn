import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, MONTHLY_ALLOWANCE, periodStart, shouldCharge } from "../src/domain/quota.ts";

test("allowances match the published plans", () => {
  assert.equal(MONTHLY_ALLOWANCE.member, 5);
  assert.equal(MONTHLY_ALLOWANCE.plus, 30);
  assert.equal(MONTHLY_ALLOWANCE.tier777, 100);
});

test("an exhausted quota is refused, not silently over-served", () => {
  const decision = evaluate({ plan: "plus", used: 30, periodStart: "2026-09-14" });
  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, "quota_exhausted");
  assert.equal(decision.state.remaining, 0);
});

test("remaining never goes negative", () => {
  const decision = evaluate({ plan: "member", used: 99, periodStart: "2026-09-14" });
  assert.equal(decision.state.remaining, 0);
});

test("a failed job does not consume a unit", () => {
  // The white paper's rule: the user pays for successful processing, not for our outages.
  assert.equal(
    shouldCharge({ source: "document", alreadyCharged: true, isDuplicateDocument: false }),
    false,
  );
});

test("re-sending the same document does not consume a second unit", () => {
  assert.equal(
    shouldCharge({ source: "forwarded_email", alreadyCharged: false, isDuplicateDocument: true }),
    false,
  );
});

test("manual entry is free", () => {
  assert.equal(
    shouldCharge({ source: "manual", alreadyCharged: false, isDuplicateDocument: false }),
    false,
  );
});

test("a fresh automatic document costs one unit", () => {
  assert.equal(
    shouldCharge({ source: "document", alreadyCharged: false, isDuplicateDocument: false }),
    true,
  );
});

test("the period runs from the subscription anchor, not the 1st", () => {
  assert.equal(periodStart(new Date("2026-09-20T10:00:00Z"), 14), "2026-09-14");
  // Before the anchor day, we are still inside last month's period.
  assert.equal(periodStart(new Date("2026-09-03T10:00:00Z"), 14), "2026-08-14");
  // On the anchor day itself, the new period has started.
  assert.equal(periodStart(new Date("2026-09-14T00:00:01Z"), 14), "2026-09-14");
});

test("an anchor past the end of a short month clamps instead of skipping it", () => {
  // Anchor on the 31st. February has no 31st; clamping to the 28th keeps the user's
  // allowance resetting every month instead of vanishing.
  assert.equal(periodStart(new Date("2026-02-28T12:00:00Z"), 31), "2026-02-28");
  assert.equal(periodStart(new Date("2026-02-10T12:00:00Z"), 31), "2026-01-31");
});

test("the period rolls back across a year boundary", () => {
  assert.equal(periodStart(new Date("2026-01-05T12:00:00Z"), 14), "2025-12-14");
});
