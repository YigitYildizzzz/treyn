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

// ---------------------------------------------------------------- stations

const onTheGround = (city: string, mode: string) => resolvePlace({ city, code: null, mode });

test("a station on a ticket is that station, in the town it serves", () => {
  const termini = onTheGround("Roma Termini", "train")!;
  assert.equal(termini.station, "Roma Termini");
  assert.equal(termini.city, "Rome");
  assert.equal(termini.timezone, "Europe/Rome");

  // Named after a district, not the city: Hakata is Fukuoka.
  const hakata = onTheGround("Hakata", "train")!;
  assert.equal(hakata.city, "Fukuoka");
  assert.match(hakata.station ?? "", /Hakata/);

  // In the language the ticket was printed in.
  assert.equal(onTheGround("新大阪駅", "train")?.city, "Osaka");
  assert.equal(onTheGround("北京南站", "train")?.city, "Beijing");
  assert.equal(onTheGround("Shanghai Hongqiao", "train")?.city, "Shanghai");
  // And the city is the one the archive already calls it, not the town's own spelling.
  assert.equal(onTheGround("Köln Hbf", "train")?.city, "Cologne");
});

test("the Channel Tunnel's stations are known", () => {
  assert.equal(onTheGround("St Pancras International", "train")?.city, "London");
  assert.equal(onTheGround("Lille Europe", "train")?.city, "Lille");
  assert.equal(onTheGround("Bruxelles-Midi", "train")?.city, "Brussels");
  assert.equal(onTheGround("Eurotunnel Folkestone Terminal", "train")?.city, "Folkestone");
});

test("a city on a ticket stays the city, and a flight never lands at a station", () => {
  const london = onTheGround("London", "train")!;
  assert.equal(london.station, null);
  assert.equal(london.country, "United Kingdom");
  assert.equal(onTheGround("Shin-Osaka", "flight")?.station, null);
  // A generic word in a station's name is not a town: Florence's station is in Florence.
  assert.equal(onTheGround("Firenze Santa Maria Novella", "train")?.city, "Florence");
});

test("a ferry from Dover sails from England, whichever Dover has the airport", () => {
  const dover = onTheGround("Dover", "ferry")!;
  assert.equal(dover.country, "United Kingdom");
  assert.equal(dover.timezone, "Europe/London");
  assert.equal(onTheGround("Port of Piraeus", "ferry")?.city, "Piraeus");
  assert.equal(onTheGround("Victoria Coach Station", "bus")?.city, "London");
});

test("stations are offered only when asked for by mode, after the city and before namesakes", () => {
  // An app from before stations reads every suggestion as a city.
  assert.ok(searchPlaces("Osaka", "city").every((s) => s.station === undefined));

  const osaka = searchPlaces("Osaka", "city", 10, "train");
  assert.equal(osaka[0]?.station, undefined, "the city first");
  assert.ok(osaka.some((s) => s.station?.startsWith("Shin-Ōsaka") && s.city === "Osaka"));

  const paris = searchPlaces("Paris", "city", 10, "train");
  const gareDuNord = paris.findIndex((s) => s.station === "Gare du Nord");
  assert.ok(gareDuNord > 0);
  assert.ok(paris.slice(0, gareDuNord).every((s) => s.country === "France" || s.code !== ""));

  // A bus is offered bus stations, not railway stations.
  const istanbul = searchPlaces("Istanbul", "city", 10, "bus");
  assert.ok(istanbul.some((s) => /Bus Terminal/.test(s.station ?? "")));
  assert.ok(searchPlaces("St Pancras", "city", 10, "bus").every((s) => !s.station));
});

test("a train ticket's station code is not taken for an airport's", () => {
  // ASD is Amsterdam Centraal to the Dutch railways, and Andros Town to the airlines.
  const amsterdam = resolvePlace({ city: "Amsterdam Centraal", code: "ASD", mode: "train" })!;
  assert.equal(amsterdam.city, "Amsterdam");
  assert.equal(amsterdam.code, null);
  // A flight's code is still the airport.
  assert.equal(resolvePlace({ city: "Andros Town", code: "ASD", mode: "flight" })?.country, "Bahamas");
});
