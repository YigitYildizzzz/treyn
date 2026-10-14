/**
 * Build the towns gazetteer: every populated place in the world, airport or not.
 *
 * The airport gazetteer knows a town only if it has an airport, and a hotel is very often
 * somewhere that does not: Göreme, Kaş, Alaçatı, Zermatt, Hallstatt. A booking for one of
 * those was read with a town the archive had never heard of — no map, no time zone — and
 * a stay typed in by hand could not find it at all.
 *
 * Source: GeoNames cities500 (https://download.geonames.org/export/dump/) — every place
 * with more than 500 people, licensed CC BY 4.0. The licence asks for credit, which the
 * privacy page and the app's About carry: "Place data: GeoNames".
 *
 * Run: node scripts/build-towns.ts <cities500.txt> <countryInfo.txt>
 * Output: src/domain/towns.json.gz — one column per field rather than one object per town,
 * largest town first, gzipped: what the server keeps in memory is a few typed arrays, not
 * 225,000 small objects.
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { gzipSync } from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, "..", "src", "domain", "towns.json.gz");

/** Places that are not a place to stay in: parts of a city, ruins, abandoned villages. */
const SKIPPED = new Set(["PPLX", "PPLH", "PPLQ", "PPLW", "PPLCH"]);

const [citiesPath, countriesPath] = process.argv.slice(2);
if (!citiesPath || !countriesPath) {
  console.error("usage: build-towns.ts <cities500.txt> <countryInfo.txt>");
  process.exit(64);
}

const countries = new Map<string, string>();
for (const line of (await readFile(countriesPath, "utf8")).split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const cols = line.split("\t");
  countries.set(cols[0]!, cols[4]!);
}

const towns: Array<[string, string, number, number, string, number]> = [];
for (const line of (await readFile(citiesPath, "utf8")).split("\n")) {
  if (!line) continue;
  const cols = line.split("\t");
  const [, name, , , lat, lon, , featureCode, countryCode] = cols;
  const population = Number(cols[14] ?? 0);
  const timezone = cols[17];
  if (!name || !timezone || SKIPPED.has(featureCode!)) continue;
  const country = countries.get(countryCode!);
  if (!country) continue;
  towns.push([
    name, country,
    Math.round(Number(lat) * 1e4) / 1e4,
    Math.round(Number(lon) * 1e4) / 1e4,
    timezone, population,
  ]);
}

// Countries by the names the airport gazetteer uses, so a town and an airport in the same
// country count as one: GeoNames says "Turkey", the airports say "Türkiye". Each GeoNames
// country takes the name its own airports carry — an airport and a town of the same name
// within a degree of each other are the same place, and their countries vote.
const gazetteer = JSON.parse(
  await readFile(path.join(here, "..", "src", "domain", "gazetteer.json"), "utf8"),
) as Array<{ city: string; country: string; latitude: number; longitude: number }>;
const key = (name: string) => name.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const byName = new Map<string, Array<(typeof towns)[number]>>();
for (const town of towns) {
  const list = byName.get(key(town[0])) ?? [];
  list.push(town);
  byName.set(key(town[0]), list);
}
const votes = new Map<string, Map<string, number>>();
for (const airport of gazetteer) {
  for (const town of byName.get(key(airport.city)) ?? []) {
    if (Math.abs(town[2] - airport.latitude) > 1 || Math.abs(town[3] - airport.longitude) > 1) continue;
    const tally = votes.get(town[1]) ?? new Map<string, number>();
    tally.set(airport.country, (tally.get(airport.country) ?? 0) + 1);
    votes.set(town[1], tally);
  }
}
let renamed = 0;
for (const town of towns) {
  const tally = votes.get(town[1]);
  if (!tally) continue;
  const [best] = [...tally.entries()].sort((a, b) => b[1] - a[1]);
  if (best && best[0] !== town[1]) {
    town[1] = best[0];
    renamed++;
  }
}
console.log(`countries named as the airports name them: ${renamed} towns renamed`);

// Largest first, so the first town found under a name is the one most people mean.
towns.sort((a, b) => b[5] - a[5]);

const countryNames = [...new Set(towns.map((t) => t[1]))];
const zoneNames = [...new Set(towns.map((t) => t[4]))];
const countryIndex = new Map(countryNames.map((c, i) => [c, i]));
const zoneIndex = new Map(zoneNames.map((z, i) => [z, i]));
await writeFile(OUT, gzipSync(JSON.stringify({
  names: towns.map((t) => t[0]),
  countries: countryNames,
  country: towns.map((t) => countryIndex.get(t[1])),
  latitude: towns.map((t) => t[2]),
  longitude: towns.map((t) => t[3]),
  zones: zoneNames,
  zone: towns.map((t) => zoneIndex.get(t[4])),
}), { level: 9 }));
console.log(`towns: ${towns.length} written to ${path.relative(process.cwd(), OUT)}`);
