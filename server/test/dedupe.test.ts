import { test } from "node:test";
import assert from "node:assert/strict";
import { findMatches, isAutoMergeable, normaliseCity, type MatchCandidate } from "../src/domain/dedupe.ts";

const base: MatchCandidate = {
  id: "incoming",
  mode: "flight",
  locatorHmac: null,
  carrier: "Turkish Airlines",
  serviceCode: "TK 1827",
  originCode: "IST",
  originCity: "Istanbul",
  destinationCode: "CDG",
  destinationCity: "Paris",
  departure: new Date("2026-10-18T09:15:00Z"),
  travellerName: "Y. Yildiz",
};

const candidate = (over: Partial<MatchCandidate>): MatchCandidate => ({ ...base, ...over });

test("the same booking reference from the same operator is decisive", () => {
  const incoming = candidate({ id: "incoming", locatorHmac: "abc123" });
  const existing = candidate({
    id: "existing",
    locatorHmac: "abc123",
    // The PDF of the same booking prints the time slightly differently.
    departure: new Date("2026-10-18T09:20:00Z"),
    serviceCode: null,
  });

  const [match] = findMatches(incoming, [existing]);
  assert.ok(match);
  assert.equal(match.confidence, "exact");
  assert.ok(isAutoMergeable(match));
});

test("same reference but a different operator is not the same booking", () => {
  const incoming = candidate({ id: "incoming", locatorHmac: "abc123" });
  const existing = candidate({
    id: "existing",
    locatorHmac: "abc123",
    carrier: "Pegasus",
    serviceCode: null,
    departure: new Date("2026-10-18T19:00:00Z"),
  });

  const matches = findMatches(incoming, [existing]);
  assert.notEqual(matches[0]?.confidence, "exact");
});

test("same route, same day, same service number is probable — and never auto-merged", () => {
  const existing = candidate({ id: "existing", departure: new Date("2026-10-18T09:15:00Z") });
  const [match] = findMatches(candidate({}), [existing]);
  assert.ok(match);
  assert.equal(match.confidence, "probable");
  assert.equal(isAutoMergeable(match), false, "a fuzzy match must be confirmed by the user");
  assert.ok(match.reasons.includes("same service number"));
});

test("the same commute twice in one day is offered, not merged", () => {
  // Out in the morning, back in the evening, same route. Auto-merging would eat a real trip.
  const existing = candidate({
    id: "existing",
    serviceCode: "TK 1990",
    departure: new Date("2026-10-18T19:40:00Z"),
  });
  const [match] = findMatches(candidate({}), [existing]);
  assert.ok(match);
  assert.equal(match.confidence, "possible");
  assert.equal(isAutoMergeable(match), false);
});

test("different days never match", () => {
  const existing = candidate({ id: "existing", departure: new Date("2026-10-19T09:15:00Z") });
  assert.deepEqual(findMatches(candidate({}), [existing]), []);
});

test("different modes never match", () => {
  const existing = candidate({ id: "existing", mode: "train" });
  assert.deepEqual(findMatches(candidate({}), [existing]), []);
});

test("city names match across spelling and case when there are no codes", () => {
  const incoming = candidate({
    id: "incoming",
    originCode: null,
    destinationCode: null,
    originCity: "Zürich",
    destinationCity: "MILAN",
  });
  const existing = candidate({
    id: "existing",
    originCode: null,
    destinationCode: null,
    originCity: "zurich",
    destinationCity: "Milan",
  });
  const [match] = findMatches(incoming, [existing]);
  assert.ok(match, "diacritics and case must not split one city into two");
});

test("codes win over city names", () => {
  // Both call the city "Paris", but one is CDG and the other Orly — different places.
  const incoming = candidate({ id: "incoming", destinationCode: "CDG" });
  const existing = candidate({ id: "existing", destinationCode: "ORY" });
  assert.deepEqual(findMatches(incoming, [existing]), []);
});

test("normaliseCity strips diacritics and punctuation", () => {
  assert.equal(normaliseCity("Zürich"), "zurich");
  assert.equal(normaliseCity("St. Petersburg"), "stpetersburg");
  assert.equal(normaliseCity("İstanbul"), normaliseCity("Istanbul"));
});

test("a record never matches itself", () => {
  const self = candidate({ id: "same", locatorHmac: "abc" });
  assert.deepEqual(findMatches(self, [self]), []);
});
