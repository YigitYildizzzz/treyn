/**
 * Build the airport gazetteer from public-domain data.
 *
 * The hand-written list this replaces held about ninety airports. That is fine until
 * somebody flies to Edinburgh, and then the record lands with no coordinates and no
 * timezone: no line on the atlas, and an arrival time rendered in the wrong zone. Both of
 * those were one missing row.
 *
 * Sources, both usable commercially without conditions:
 *   - OurAirports (https://ourairports.com/data/) — public domain. Codes, names,
 *     coordinates, country.
 *   - tz-lookup (CC0) — turns a coordinate into an IANA zone. Used here at build time
 *     only, so the server ships data rather than a dependency.
 *
 * Run: node scripts/build-gazetteer.ts <airports.csv> <countries.csv>
 * Output: src/domain/gazetteer.json
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import tzlookup from "tz-lookup";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, "..", "src", "domain", "gazetteer.json");

/** A CSV reader that understands quoted fields. Airport names are full of commas. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (ch !== "\r") field += ch;
  }
  if (field || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

function indexed(rows: string[][]): Array<Record<string, string>> {
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

const [airportsPath, countriesPath] = process.argv.slice(2);
if (!airportsPath || !countriesPath) {
  console.error("usage: build-gazetteer.ts <airports.csv> <countries.csv>");
  process.exit(64);
}

const COUNTRY_RENAME: Record<string, string> = { TR: "Türkiye" };

const countries = new Map<string, string>();
for (const row of indexed(parseCsv(await readFile(countriesPath, "utf8")))) {
  if (row.code && row.name) countries.set(row.code, row.name);
}

/**
 * Which airport a bare city name should resolve to.
 *
 * "London" is five airports. Sorting the file so the biggest comes first means the
 * city index, which keeps the first match, keeps Heathrow rather than whichever row the
 * source happened to list first.
 */
const RANK: Record<string, number> = {
  large_airport: 0,
  medium_airport: 1,
  small_airport: 2,
};

/**
 * Which airport a city's name means, where the data cannot say.
 *
 * Four hundred and fifty cities in this file have more than one airport, and the source
 * carries no passenger numbers to rank them by — so "London" resolved to Gatwick and
 * "Rome" to Ciampino purely because G sorts before H and C before F. These are the cities
 * where that answer would be visibly wrong. Everywhere else the size ranking is enough.
 *
 * Only reached when a document gives a city name and no code, which airline confirmations
 * never do. Worth getting right anyway: it is the case where we are already guessing.
 */
const PRIMARY_AIRPORT: Record<string, string> = {
  london: "LHR", paris: "CDG", rome: "FCO", milan: "MXP", "new york": "JFK",
  tokyo: "HND", osaka: "KIX", moscow: "SVO", istanbul: "IST", berlin: "BER",
  stockholm: "ARN", oslo: "OSL", chicago: "ORD", washington: "IAD", houston: "IAH",
  "sao paulo": "GRU", "são paulo": "GRU", "buenos aires": "EZE", seoul: "ICN",
  shanghai: "PVG", beijing: "PEK", jakarta: "CGK", bangkok: "BKK", dubai: "DXB",
  toronto: "YYZ", montreal: "YUL", belfast: "BFS", glasgow: "GLA", tehran: "IKA",
  "rio de janeiro": "GIG", bucharest: "OTP", kyiv: "KBP", taipei: "TPE",
};

/**
 * The handful of airports whose municipality is the village they sit in.
 *
 * Checked against sixty-odd of the world's busiest airports, the source gets the city
 * right almost every time — including where the airport is named after a person, so
 * Accra's Kotoka and Lagos's Murtala Muhammed both resolve correctly without help. These
 * are the ones left over, where the field holds a suburb and a card would otherwise say
 * a traveller flew to Ferno.
 *
 * Deliberately short. It is a list of known exceptions, not a second gazetteer: anything
 * long enough to need maintaining belongs in the data, not here.
 */
const METRO_CITY: Record<string, string> = {
  MXP: "Milan", LIN: "Milan", BGY: "Milan",
  BRU: "Brussels",
  NRT: "Tokyo",
  IAD: "Washington",
  OTP: "Bucharest",
  ATH: "Athens",
  FRA: "Frankfurt",
};

/**
 * Municipality is not always the city.
 *
 * The source writes both "Birmingham, West Midlands" (city, then county) and
 * "Ingliston, Edinburgh" (district, then city) — the same punctuation meaning opposite
 * things, so neither half is reliably the answer. The airport's own name settles it:
 * "Edinburgh Airport" and "Birmingham Airport" each name their city, and that is the half
 * to keep.
 */
function cityFrom(municipality: string, airportName: string): string {
  // "Paris (Roissy-en-France, Val-d'Oise)" — the parenthetical is never the city.
  const withoutParens = municipality.replace(/\s*\([^)]*\)/g, "").trim();
  if (!withoutParens.includes(",")) return withoutParens;

  const parts = withoutParens.split(",").map((p) => p.trim()).filter(Boolean);
  const name = airportName.toLowerCase();
  const named = parts.find((p) => p.length > 2 && name.includes(p.toLowerCase()));
  return named ?? parts[0] ?? withoutParens;
}

interface Entry {
  code: string;
  city: string;
  country: string;
  latitude: number;
  longitude: number;
  timezone: string;
}

const entries: Entry[] = [];
let noTimezone = 0;

const airports = indexed(parseCsv(await readFile(airportsPath, "utf8")));
const ranked = airports
  .filter((a) => a.iata_code && a.iata_code.length === 3 && a.latitude_deg && a.longitude_deg)
  .sort((a, b) => {
    const rank = (RANK[a.type!] ?? 3) - (RANK[b.type!] ?? 3);
    if (rank !== 0) return rank;
    // A scheduled airport beats an unscheduled one of the same size: bookings come from
    // airlines, and airlines fly to the scheduled ones.
    const scheduled = (b.scheduled_service === "yes" ? 1 : 0) - (a.scheduled_service === "yes" ? 1 : 0);
    if (scheduled !== 0) return scheduled;
    return a.iata_code!.localeCompare(b.iata_code!);
  });

const seenCodes = new Set<string>();
for (const a of ranked) {
  const code = a.iata_code!.toUpperCase();
  // IATA codes are meant to be unique. Where the source disagrees, the higher-ranked row
  // came first, so keeping the first is keeping the airport people actually fly to.
  if (seenCodes.has(code)) continue;

  const latitude = Number(a.latitude_deg);
  const longitude = Number(a.longitude_deg);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;

  let timezone: string;
  try {
    timezone = tzlookup(latitude, longitude);
  } catch {
    // Almost always a coordinate in the sea. Dropped rather than guessed: a place with
    // the wrong zone reports the wrong departure time, which is worse than not knowing.
    noTimezone++;
    continue;
  }

  seenCodes.add(code);
  entries.push({
    code,
    // Municipality is the city; the airport name is the fallback for the handful of rows
    // that have none. Neither is ever blank in the output.
    city: METRO_CITY[code] ?? (cityFrom(a.municipality || "", a.name || "") || a.name || code),
    // The source still writes "Turkey". The list this replaces used the country's own
    // name, and dropping that would be a regression dressed up as a data upgrade.
    country: COUNTRY_RENAME[a.iso_country!] ?? countries.get(a.iso_country!) ?? a.iso_country ?? "",
    latitude: Number(latitude.toFixed(4)),
    longitude: Number(longitude.toFixed(4)),
    timezone,
  });
}

// Promote each curated primary to the front of its city, so the city index — which keeps
// the first match — lands on it.
for (const [city, code] of Object.entries(PRIMARY_AIRPORT)) {
  const index = entries.findIndex((e) => e.code === code);
  if (index < 0) {
    console.warn(`curated primary ${code} for "${city}" is not in the data`);
    continue;
  }
  const [entry] = entries.splice(index, 1);
  const firstOfCity = entries.findIndex((e) => e.city.toLowerCase() === entry!.city.toLowerCase());
  entries.splice(firstOfCity < 0 ? entries.length : firstOfCity, 0, entry!);
}

await writeFile(OUT, JSON.stringify(entries) + "\n", "utf8");

const bytes = JSON.stringify(entries).length;
console.log(
  `wrote ${entries.length} airports to ${path.relative(process.cwd(), OUT)} ` +
    `(${(bytes / 1024 / 1024).toFixed(2)} MB)` +
    (noTimezone > 0 ? `, skipped ${noTimezone} without a resolvable timezone` : ""),
);

// A build that silently produced a tenth of the expected rows would look like a success
// and ship a gazetteer worse than the one it replaced.
if (entries.length < 5000) {
  console.error(`only ${entries.length} airports — the source file looks wrong`);
  process.exit(1);
}
