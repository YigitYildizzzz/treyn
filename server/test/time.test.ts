import { test } from "node:test";
import assert from "node:assert/strict";
import { offsetAt, utcToZonedLocal, zonedTimeToUtc } from "../src/lib/time.ts";

test("an ordinary winter time converts correctly", () => {
  // Paris is UTC+1 in November.
  const { utc, anomaly } = zonedTimeToUtc("2026-11-03T08:23", "Europe/Paris");
  assert.equal(utc.toISOString(), "2026-11-03T07:23:00.000Z");
  assert.equal(anomaly, null);
});

test("an ordinary summer time converts correctly", () => {
  // Paris is UTC+2 in July.
  const { utc } = zonedTimeToUtc("2026-07-14T08:23", "Europe/Paris");
  assert.equal(utc.toISOString(), "2026-07-14T06:23:00.000Z");
});

test("Istanbul has no DST and stays at UTC+3 all year", () => {
  assert.equal(
    zonedTimeToUtc("2026-01-15T09:15", "Europe/Istanbul").utc.toISOString(),
    "2026-01-15T06:15:00.000Z",
  );
  assert.equal(
    zonedTimeToUtc("2026-07-15T09:15", "Europe/Istanbul").utc.toISOString(),
    "2026-07-15T06:15:00.000Z",
  );
});

test("a wall time skipped by spring forward is flagged, not silently moved", () => {
  // EU clocks jump 02:00 to 03:00 on 29 March 2026. 02:30 never happens in Paris.
  const { anomaly } = zonedTimeToUtc("2026-03-29T02:30", "Europe/Paris");
  assert.equal(anomaly, "skipped");
});

test("a wall time that happens twice on autumn fall-back is flagged", () => {
  // EU clocks fall back 03:00 to 02:00 on 25 October 2026, so 02:30 occurs twice.
  const { anomaly } = zonedTimeToUtc("2026-10-25T02:30", "Europe/Paris");
  assert.equal(anomaly, "ambiguous");
});

test("a midnight departure lands on the right day", () => {
  // The classic off-by-one-day bug: 00:05 local in a +13 zone is the previous day in UTC.
  const { utc } = zonedTimeToUtc("2026-06-15T00:05", "Pacific/Auckland");
  assert.equal(utc.toISOString(), "2026-06-14T12:05:00.000Z");
});

test("a zone west of UTC converts the other way", () => {
  const { utc } = zonedTimeToUtc("2026-01-15T22:30", "America/New_York");
  assert.equal(utc.toISOString(), "2026-01-16T03:30:00.000Z");
});

test("a half-hour zone is handled", () => {
  const { utc } = zonedTimeToUtc("2026-01-15T10:00", "Asia/Kolkata");
  assert.equal(utc.toISOString(), "2026-01-15T04:30:00.000Z");
});

test("round trip returns the original wall time", () => {
  for (const [local, zone] of [
    ["2026-11-03T08:23", "Europe/Paris"],
    ["2026-07-14T23:59", "Europe/Istanbul"],
    ["2026-01-15T00:00", "America/New_York"],
    ["2026-06-15T12:00", "Asia/Kolkata"],
  ] as const) {
    const { utc } = zonedTimeToUtc(local, zone);
    assert.equal(utcToZonedLocal(utc, zone), local, `${local} in ${zone}`);
  }
});

test("offsetAt reports the zone's real offset", () => {
  const hours = (ms: number) => ms / 3_600_000;
  assert.equal(hours(offsetAt(new Date("2026-01-15T12:00:00Z"), "Europe/Paris")), 1);
  assert.equal(hours(offsetAt(new Date("2026-07-15T12:00:00Z"), "Europe/Paris")), 2);
  assert.equal(hours(offsetAt(new Date("2026-01-15T12:00:00Z"), "UTC")), 0);
});

test("a malformed wall time is rejected rather than guessed at", () => {
  assert.throws(() => zonedTimeToUtc("2026-11-03", "Europe/Paris"), TypeError);
  assert.throws(() => zonedTimeToUtc("tomorrow", "Europe/Paris"), TypeError);
});
