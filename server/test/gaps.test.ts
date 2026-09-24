import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyseTimeline,
  greatCircleKm,
  type PlaceRef,
  type TimelineItem,
} from "../src/domain/gaps.ts";

const place = (id: string, city: string, code: string | null, lat: number, lon: number): PlaceRef => ({
  id,
  city,
  code,
  latitude: lat,
  longitude: lon,
});

const IST = place("ist", "Istanbul", "IST", 41.2753, 28.7519);
const CDG = place("cdg", "Paris", "CDG", 49.0097, 2.5479);
const PNO = place("pno", "Paris", "PNO", 48.8809, 2.3553);
const ASD = place("asd", "Amsterdam", "ASD", 52.3791, 4.9003);
const BCN = place("bcn", "Barcelona", "BCN", 41.2974, 2.0833);

function segment(
  id: string,
  origin: PlaceRef,
  destination: PlaceRef,
  startsAt: string,
  endsAt: string,
  mode: TimelineItem["mode"] = "flight",
): TimelineItem {
  return {
    id,
    kind: "segment",
    mode,
    origin,
    destination,
    startsAt: new Date(startsAt),
    endsAt: new Date(endsAt),
  };
}

function stay(id: string, at: PlaceRef, checkIn: string, checkOut: string): TimelineItem {
  return {
    id,
    kind: "stay",
    mode: "stay",
    origin: at,
    destination: at,
    startsAt: new Date(checkIn),
    endsAt: new Date(checkOut),
  };
}

test("flags a leg that was never recorded", () => {
  // Lands in Paris, next record starts in Amsterdam. Something happened in between.
  const { gaps } = analyseTimeline([
    segment("a", IST, CDG, "2026-10-18T09:15:00Z", "2026-10-18T12:05:00Z"),
    segment("b", ASD, IST, "2026-10-24T18:40:00Z", "2026-10-24T23:55:00Z"),
  ]);

  assert.equal(gaps.length, 1);
  const gap = gaps[0]!;
  assert.equal(gap.afterItemId, "a");
  assert.equal(gap.beforeItemId, "b");
  assert.equal(gap.from.city, "Paris");
  assert.equal(gap.to.city, "Amsterdam");
  // Paris to Amsterdam is roughly 400 km great-circle.
  assert.ok(gap.greatCircleKm !== null && gap.greatCircleKm > 350 && gap.greatCircleKm < 470,
    `got ${gap.greatCircleKm}`);
  // Six days is enough time for any mode.
  assert.ok(gap.likelyModes.includes("train"));
  assert.equal(gap.likelyModes[0], "train", "rail should lead at this distance");
});

test("an airport and a city station are the same place", () => {
  // Landing at CDG and departing from Paris Nord is not a missing leg.
  const { gaps } = analyseTimeline([
    segment("a", IST, CDG, "2026-10-18T09:15:00Z", "2026-10-18T12:05:00Z"),
    segment("b", PNO, ASD, "2026-10-18T16:25:00Z", "2026-10-18T19:52:00Z", "train"),
  ]);
  assert.equal(gaps.length, 0);
});

test("a stay in the arrival city closes the timeline", () => {
  const { gaps } = analyseTimeline([
    segment("a", IST, CDG, "2026-10-18T09:15:00Z", "2026-10-18T12:05:00Z"),
    stay("h", PNO, "2026-10-18T00:00:00Z", "2026-10-21T00:00:00Z"),
    segment("b", PNO, ASD, "2026-10-21T13:25:00Z", "2026-10-21T16:52:00Z", "train"),
  ]);
  assert.equal(gaps.length, 0);
});

test("a stay checking in at midnight still sorts after the flight that arrives that day", () => {
  // The hotel's check-in is a calendar date. Ordered naively it lands at 00:00 and jumps
  // above the 09:15 flight, which would report a phantom gap out of the arrival city.
  const { gaps } = analyseTimeline([
    stay("h", PNO, "2026-10-18T00:00:00Z", "2026-10-21T00:00:00Z"),
    segment("a", IST, CDG, "2026-10-18T09:15:00Z", "2026-10-18T12:05:00Z"),
  ]);
  assert.equal(gaps.length, 0, "midnight check-in must not reorder above the arrival");
});

test("overlapping records are reported as a conflict, not a gap", () => {
  // A person cannot be on two flights at once. Asking them to fill a negative-length
  // window would be nonsense; this is a data problem to resolve.
  const { gaps, overlaps } = analyseTimeline([
    segment("a", IST, CDG, "2026-10-18T09:15:00Z", "2026-10-18T14:00:00Z"),
    segment("b", BCN, IST, "2026-10-18T11:00:00Z", "2026-10-18T15:00:00Z"),
  ]);
  assert.equal(gaps.length, 0);
  assert.equal(overlaps.length, 1);
  assert.equal(overlaps[0]!.overlapMinutes, 180);
});

test("a window too short for any mode yields no suggestions", () => {
  // Istanbul to Barcelona in 40 minutes is not happening by any means we model.
  const { gaps } = analyseTimeline([
    segment("a", CDG, IST, "2026-10-18T06:00:00Z", "2026-10-18T10:00:00Z"),
    segment("b", BCN, CDG, "2026-10-18T10:40:00Z", "2026-10-18T12:40:00Z"),
  ]);
  assert.equal(gaps.length, 1);
  assert.deepEqual(gaps[0]!.likelyModes, [], "nothing covers 2200 km in 40 minutes");
});

test("a short connection is not treated as a journey", () => {
  const near = place("orly", "Paris", "ORY", 48.7262, 2.3652);
  const { gaps } = analyseTimeline([
    segment("a", IST, CDG, "2026-10-18T09:15:00Z", "2026-10-18T12:05:00Z"),
    segment("b", near, BCN, "2026-10-18T12:20:00Z", "2026-10-18T14:00:00Z"),
  ]);
  assert.equal(gaps.length, 0, "same metro area, 15 minutes apart");
});

test("great-circle distance is right to within a percent", () => {
  // Istanbul to Paris is about 2250 km.
  const km = greatCircleKm(IST, CDG);
  assert.ok(km !== null && km > 2200 && km < 2320, `got ${km}`);
});

test("an empty or single-item timeline has nothing to report", () => {
  assert.deepEqual(analyseTimeline([]), { gaps: [], overlaps: [] });
  const single = analyseTimeline([segment("a", IST, CDG, "2026-10-18T09:15:00Z", "2026-10-18T12:05:00Z")]);
  assert.deepEqual(single, { gaps: [], overlaps: [] });
});

test("a hotel stay overlapping a flight is normal, not a conflict", () => {
  // You keep the room while you take a day trip. Flagging this would bury the real
  // conflicts in noise.
  const { overlaps } = analyseTimeline([
    stay("h", PNO, "2026-10-18T00:00:00Z", "2026-10-21T00:00:00Z"),
    segment("a", PNO, BCN, "2026-10-19T08:00:00Z", "2026-10-19T10:00:00Z"),
  ]);
  assert.deepEqual(overlaps, [], "a stay may overlap anything");
});

test("a stay runs to late morning on the checkout day, not midnight", () => {
  // Checking out on the 21st and boarding a 13:25 train that day is not a gap in time.
  const { gaps, overlaps } = analyseTimeline([
    stay("h", PNO, "2026-10-18T00:00:00Z", "2026-10-21T00:00:00Z"),
    segment("b", PNO, ASD, "2026-10-21T13:25:00Z", "2026-10-21T16:52:00Z", "train"),
  ]);
  assert.deepEqual(overlaps, []);
  assert.equal(gaps.length, 0, "same city, so no missing leg");
});

test("the reported window matches the reported minutes", () => {
  const { gaps } = analyseTimeline([
    stay("h", PNO, "2026-10-18T00:00:00Z", "2026-10-21T00:00:00Z"),
    stay("h2", ASD, "2026-10-21T00:00:00Z", "2026-10-24T00:00:00Z"),
  ]);
  assert.equal(gaps.length, 1);
  const gap = gaps[0]!;
  const derived = Math.round((gap.closesAt.getTime() - gap.opensAt.getTime()) / 60_000);
  assert.equal(derived, gap.availableMinutes);
  // Checkout 11:00 to check-in 15:00 on the same day is a four-hour window.
  assert.equal(gap.availableMinutes, 240);
});

test("a place we could not locate still produces a question, but no invented distance", () => {
  // The gazetteer does not know "Gare de Lyon". Reporting 0 km — or a distance measured
  // from 0,0 in the Gulf of Guinea — would be worse than reporting nothing.
  const unlocated: PlaceRef = {
    id: "unknown",
    city: "Sarajevo",
    code: null,
    latitude: null,
    longitude: null,
  };

  const { gaps } = analyseTimeline([
    segment("a", IST, unlocated, "2026-10-18T09:15:00Z", "2026-10-18T12:05:00Z"),
    segment("b", CDG, IST, "2026-10-20T18:40:00Z", "2026-10-20T23:55:00Z"),
  ]);

  assert.equal(gaps.length, 1);
  assert.equal(gaps[0]!.greatCircleKm, null, "unknown distance must not become a number");
  assert.deepEqual(gaps[0]!.likelyModes, [], "no distance means no mode suggestion");
  assert.equal(gaps[0]!.from.city, "Sarajevo");
});

test("identical unlocated place names are one place", () => {
  const a: PlaceRef = { id: "a", city: "Sarajevo", code: null, latitude: null, longitude: null };
  const b: PlaceRef = { id: "b", city: "sarajevo ", code: null, latitude: null, longitude: null };

  const { gaps } = analyseTimeline([
    segment("x", IST, a, "2026-10-18T09:15:00Z", "2026-10-18T12:05:00Z"),
    segment("y", b, IST, "2026-10-20T18:40:00Z", "2026-10-20T23:55:00Z"),
  ]);
  assert.equal(gaps.length, 0, "case and spacing must not split one city in two");
});

test("KNOWN LIMIT: unlocated cities spelled differently look like two places", () => {
  // "Milano" and "Milan" are the same city, and comparing normalised strings cannot know
  // that — nor could it know "Wien" is "Vienna". The fix is a gazetteer with alternate
  // names, not a cleverer string comparison, so this is pinned as a known shortfall
  // rather than papered over. The cost is one dismissable prompt, never a wrong record.
  const a: PlaceRef = { id: "a", city: "Milano", code: null, latitude: null, longitude: null };
  const b: PlaceRef = { id: "b", city: "Milan", code: null, latitude: null, longitude: null };

  const { gaps } = analyseTimeline([
    segment("x", IST, a, "2026-10-18T09:15:00Z", "2026-10-18T12:05:00Z"),
    segment("y", b, IST, "2026-10-20T18:40:00Z", "2026-10-20T23:55:00Z"),
  ]);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0]!.greatCircleKm, null);
});
