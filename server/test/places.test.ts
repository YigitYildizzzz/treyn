import { test } from "node:test";
import assert from "node:assert/strict";
import { searchPlaces, resolvePlace, CITY_NAMES, CITY_DISPLAY } from "../src/domain/places.ts";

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

// ---------------------------------------------------------------- names on tickets

test("a city is found by the name its tickets print, never a namesake abroad", () => {
  const at = (city: string) => resolvePlace({ city, code: null });
  // Each of these used to land somewhere else: Florida, South Carolina, Queensland.
  assert.equal(at("Florence")?.code, "FLR");
  assert.equal(at("Venice")?.code, "VCE");
  assert.equal(at("Naples")?.code, "NAP");
  assert.equal(at("Roma")?.code, "FCO");
  assert.equal(at("Birmingham")?.country, "United Kingdom");
  // And these used to be nowhere at all.
  for (const [name, code] of [["Milano", "MXP"], ["München", "MUC"], ["Wien", "VIE"], ["Praha", "PRG"],
    ["Lisboa", "LIS"], ["Marseille", "MRS"], ["Kraków", "KRK"], ["Wroclaw", "WRO"], ["İzmir", "ADB"]] as const) {
    assert.equal(at(name)?.code, code, name);
  }
});

test("a station's name finds its city, but only a city we know by name", () => {
  const at = (city: string) => resolvePlace({ city, code: null });
  assert.equal(at("Roma Termini")?.code, "FCO");
  assert.equal(at("Firenze S.M.N.")?.code, "FLR");
  assert.equal(at("München Hbf")?.code, "MUC");
  assert.equal(at("Paris Gare de Lyon")?.code, "CDG");
  assert.equal(at("New York Penn Station")?.code, "JFK");
  // Shortened, this is Santa Cruz in Bolivia. Whole, it is the town in the Canaries.
  assert.equal(at("Santa Cruz de Tenerife")?.country, "Spain");
});

test("places are called what the city is called, not the town the airport is in", () => {
  assert.equal(resolvePlace({ city: null, code: "ADB" })?.city, "Izmir");
  assert.equal(resolvePlace({ city: null, code: "MRS" })?.city, "Marseille");
  assert.equal(resolvePlace({ city: "Firenze", code: null })?.city, "Florence");
  assert.equal(searchPlaces("firenze", "city")[0]?.city, "Florence");
  assert.equal(searchPlaces("gaziemir", "city")[0]?.city, "Izmir", "the old name still finds it");
});

test("every city in the name table is an airport the gazetteer has", () => {
  for (const [code] of CITY_NAMES) assert.ok(CITY_DISPLAY.has(code), `${code} is not in the gazetteer`);
});

test("an airport two towns share is found by either name, as the airline prints it", () => {
  const at = (city: string) => resolvePlace({ city, code: null });
  // How a Turkish Airlines email names Bodrum's airport, with no code beside it.
  assert.deepEqual([at("MILAS/BODRUM")?.city, at("MILAS/BODRUM")?.code], ["Bodrum", "BJV"]);
  assert.equal(at("Milas/Bodrum")?.timezone, "Europe/Istanbul");
});

test("a town with no airport is found, placed and timed: where most hotels are", () => {
  const at = (city: string) => resolvePlace({ city, code: null });
  for (const [name, country, zone] of [
    ["Göreme", "Türkiye", "Europe/Istanbul"], ["Alaçatı", "Türkiye", "Europe/Istanbul"],
    ["Zermatt", "Switzerland", "Europe/Zurich"], ["Hallstatt", "Austria", "Europe/Vienna"],
  ] as const) {
    const place = at(name);
    assert.equal(place?.located, true, name);
    assert.equal(place?.country, country, `${name}: one country, named as its airports name it`);
    assert.equal(place?.timezone, zone, name);
    assert.equal(place?.code, null, `${name} has no airport code`);
  }
  // Spelled with its marks it is the town in Türkiye, not a larger Kas elsewhere.
  assert.equal(at("Kaş")?.country, "Türkiye");
  // As addresses print them: a province after a comma, a postcode before the town.
  assert.equal(at("Göreme, Nevşehir")?.city, "Göreme");
  assert.equal(at("3920 Zermatt")?.city, "Zermatt");
  // A region a hotel names itself after is its nearest airport's city, not a namesake village.
  assert.equal(at("Cappadocia")?.code, "NAV");
});

test("a town is suggested for a stay, after the airport city of the same name", () => {
  const kas = searchPlaces("Kaş", "city");
  assert.deepEqual(kas[0], { city: "Kaş", code: "", country: "Türkiye" });
  const bodrum = searchPlaces("Bodrum", "city").filter((p) => p.city === "Bodrum");
  assert.equal(bodrum.length, 1, "one Bodrum, not the airport city and the town twice");
  assert.equal(bodrum[0]!.code, "BJV");
  assert.ok(!searchPlaces("Göreme", "airport").some((p) => p.city === "Göreme"), "never offered as an airport");
});
