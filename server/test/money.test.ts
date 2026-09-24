import { test } from "node:test";
import assert from "node:assert/strict";
import {
  convert, EUR_RATE, exponentFor, fromMinor, isCurrencyCode, toMinor,
} from "../src/domain/money.ts";

/**
 * Money arithmetic.
 *
 * The failure this guards against is not a crash. It is a number that looks completely
 * plausible and is wrong by a factor of a hundred, sitting in somebody's archive for
 * years — which is exactly what happens the first time the yen goes through code that
 * assumes two decimal places.
 */

test("not every currency has hundredths", () => {
  assert.equal(exponentFor("TRY"), 2);
  assert.equal(exponentFor("EUR"), 2);
  // The yen has no subunit. ¥10,000 is ten thousand minor units, not a million.
  assert.equal(exponentFor("JPY"), 0);
  assert.equal(exponentFor("KRW"), 0);
  // Kuwait's dinar has three.
  assert.equal(exponentFor("KWD"), 3);
});

test("an unknown currency is assumed to have two places, not none", () => {
  // Wrong by a factor of a hundred is a worse guess than wrong by nothing: two decimals
  // covers all but a handful of currencies.
  assert.equal(exponentFor("XYZ"), 2);
});

test("minor units survive a round trip", () => {
  assert.equal(toMinor(10000, "TRY"), 1_000_000);
  assert.equal(fromMinor(1_000_000, "TRY"), 10000);
  assert.equal(toMinor(10000, "JPY"), 10000);
  assert.equal(fromMinor(10000, "JPY"), 10000);
  assert.equal(toMinor(12.345, "KWD"), 12345);
});

test("a fractional minor unit is rounded, never truncated", () => {
  // 0.005 lost on every record is a bill that never reconciles.
  assert.equal(toMinor(10.005, "EUR"), 1001);
  assert.equal(toMinor(10.004, "EUR"), 1000);
});

// ---------------------------------------------------------------- conversion

/** Real ECB rates for 1 January 2025 — the day in the example this was built from. */
const TRY_2025 = { rate: 36.7372, day: "2025-01-01" };
const JPY_2025 = { rate: 163.06, day: "2025-01-01" };
const USD_2025 = { rate: 1.0389, day: "2025-01-01" };

test("a lira price converts to euro at the day's rate", () => {
  // 10.000 ₺ on 1 January 2025. 10000 / 36.7372 = 272.20.
  const result = convert(toMinor(10000, "TRY"), "TRY", TRY_2025, "EUR", EUR_RATE);
  assert.equal(result.currency, "EUR");
  assert.equal(result.amountMinor, 27220);
  assert.equal(fromMinor(result.amountMinor, "EUR").toFixed(2), "272.20");
});

test("a cross rate goes through the euro and lands right", () => {
  // 10.000 ₺ -> yen. 10000 / 36.7372 = €272.20365, x 163.06 = ¥44,385.53. The yen has no
  // subunit, so the result must be whole yen and not a hundredth of one.
  const result = convert(toMinor(10000, "TRY"), "TRY", TRY_2025, "JPY", JPY_2025);
  assert.equal(result.currency, "JPY");
  assert.equal(result.amountMinor, 44386);
  assert.equal(fromMinor(result.amountMinor, "JPY"), 44386);
});

test("converting to the same currency changes nothing", () => {
  const minor = toMinor(10000, "TRY");
  const result = convert(minor, "TRY", TRY_2025, "TRY", TRY_2025);
  assert.equal(result.amountMinor, minor);
});

test("a conversion carries the day it was priced on", () => {
  const result = convert(toMinor(500, "USD"), "USD", USD_2025, "EUR", EUR_RATE);
  // Without this the number is just a number, and the whole point is that it is a number
  // from a particular day.
  assert.equal(result.asOf, "2025-01-01");
});

test("what the same money is worth now is a different sum", () => {
  // The lira moved. Converting the same 10.000 ₺ at a later rate gives less euro, and
  // that gap is the most interesting thing on the screen for anybody paid in lira.
  const later = { rate: 48.0, day: "2026-09-22" };
  const then = convert(toMinor(10000, "TRY"), "TRY", TRY_2025, "EUR", EUR_RATE);
  const now = convert(toMinor(10000, "TRY"), "TRY", later, "EUR", EUR_RATE);

  assert.ok(now.amountMinor < then.amountMinor);
  assert.equal(fromMinor(now.amountMinor, "EUR").toFixed(2), "208.33");
});

test("currency codes are three letters", () => {
  assert.ok(isCurrencyCode("TRY"));
  assert.ok(!isCurrencyCode("try"));
  assert.ok(!isCurrencyCode("EURO"));
  assert.ok(!isCurrencyCode(""));
});
