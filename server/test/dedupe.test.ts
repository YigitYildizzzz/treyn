import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decideSameLeg,
  decideSameStay,
  findMatches,
  isAutoMergeable,
  normaliseCity,
  type MatchCandidate,
  type StoredLeg,
} from "../src/domain/dedupe.ts";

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

// ---------------------------------------------------------------- stored twice

const stored = (over: Partial<StoredLeg> = {}): StoredLeg => ({
  evidence: "document_supported",
  source: "forwarded_email",
  serviceCode: "TK1343",
  secondsApart: 0,
  timeApproximate: false,
  ...over,
});
const booking = { evidence: "document_supported" as const, serviceCode: "TK1343", timeApproximate: false };
const typed = { evidence: "self_reported" as const, serviceCode: null, timeApproximate: false };

test("a leg typed in by hand is upgraded by its booking, not copied", () => {
  const manual = stored({ evidence: "self_reported", source: "manual", serviceCode: null, secondsApart: 45 * 60 });
  assert.equal(decideSameLeg(manual, booking), "upgrade");
});

test("a remembered time hours off still meets its booking when marked approximate", () => {
  const vague = stored({ evidence: "self_reported", source: "manual", serviceCode: null, secondsApart: 9 * 3600, timeApproximate: true });
  assert.equal(decideSameLeg(vague, booking), "upgrade");
  const exact = stored({ evidence: "self_reported", source: "manual", serviceCode: null, secondsApart: 9 * 3600 });
  assert.equal(decideSameLeg(exact, booking), "insert", "an exact time nine hours out is another leg");
});

test("typing in a leg the archive already has adds nothing", () => {
  assert.equal(decideSameLeg(stored({ secondsApart: 30 * 60 }), typed), "duplicate");
});

test("the same booking forwarded twice is one leg", () => {
  assert.equal(decideSameLeg(stored(), booking), "duplicate");
  assert.equal(decideSameLeg(stored({ serviceCode: "TK 1343" }), { ...booking, serviceCode: "tk1343" }), "duplicate");
});

test("two flights on one route in one day are two flights", () => {
  assert.equal(decideSameLeg(stored({ serviceCode: "TK1345", secondsApart: 6 * 3600 }), booking), "insert");
  assert.equal(
    decideSameLeg(stored({ serviceCode: null, secondsApart: 40 * 60 }), { ...booking, serviceCode: null }),
    "insert",
    "without numbers, only minutes apart is the same departure",
  );
});

test("a correction survives the document it corrected being forwarded again", () => {
  // Parsed, then fixed by hand: self-reported, but not manual.
  const corrected = stored({ evidence: "self_reported", source: "forwarded_email", secondsApart: 2 * 3600 });
  assert.equal(decideSameLeg(corrected, booking), "duplicate");
});

test("a provider's confirmation outranks a document of the same leg", () => {
  assert.equal(decideSameLeg(stored(), { ...booking, evidence: "provider_confirmed" }), "upgrade");
});

test("stays: typed in by hand, upgraded by the booking whatever the hotel was called", () => {
  const manual = { evidence: "self_reported" as const, source: "manual", property: "our hotel" };
  assert.equal(decideSameStay(manual, { evidence: "document_supported", property: "Hilton Edinburgh Carlton" }), "upgrade");
});

test("stays: the same booking twice is one stay, two hotels the same night are two", () => {
  const hilton = { evidence: "document_supported" as const, source: "forwarded_email", property: "Hilton Edinburgh Carlton" };
  assert.equal(decideSameStay(hilton, { evidence: "document_supported", property: "Hilton Edinburgh Carlton" }), "duplicate");
  assert.equal(decideSameStay(hilton, { evidence: "document_supported", property: "Balmoral" }), "insert");
  assert.equal(decideSameStay(hilton, { evidence: "self_reported", property: "Hilton" }), "duplicate", "typing the one already there");
});
