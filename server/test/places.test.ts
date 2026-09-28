import { test } from "node:test";
import assert from "node:assert/strict";
import { searchPlaces } from "../src/domain/places.ts";

/** Suggestions for a place typed in by hand. */

test("an airport code finds its airport first", () => {
  const [first] = searchPlaces("edi", "airport");
  assert.equal(first?.code, "EDI");
  assert.equal(first?.city, "Edinburgh");
});

test("a city lists its airports for a flight, and itself once for anything else", () => {
  const airports = searchPlaces("London", "airport");
  assert.ok(airports.filter((p) => p.city === "London").length > 1, "several London airports");
  const cities = searchPlaces("London", "city");
  assert.equal(cities.filter((p) => p.city === "London" && p.country === cities[0]!.country).length, 1);
});

test("accents and case do not matter, and nothing is offered for nothing", () => {
  assert.equal(searchPlaces("zurich", "city")[0]?.city, searchPlaces("Zürich", "city")[0]?.city);
  assert.deepEqual(searchPlaces("  ", "city"), []);
});

test("a later word of a name matches, the middle of a word does not", () => {
  const cities = searchPlaces("glas", "city").map((p) => p.city);
  assert.ok(cities.includes("Glasgow"));
  assert.ok(!cities.some((c) => /douglas/i.test(c)), "Douglas is not a Glasgow");
  assert.ok(searchPlaces("janeiro", "city").some((p) => p.city === "Rio de Janeiro"));
});
