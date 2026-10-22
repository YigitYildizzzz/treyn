/**
 * Build the stations gazetteer: railway stations, bus stations and ferry ports.
 *
 * A train ticket names stations, not towns: "Shin-Osaka", "Beijing South", "Paris Nord",
 * "Hakata". Resolved as towns, the first three landed in the right city only because the
 * city happens to be in the name, and Hakata — which is Fukuoka — not at all. Picking a
 * station by hand was not possible either: a train left from "Osaka", whichever of its
 * stations it was.
 *
 * Source: what `fetch-stations.ts` saved from Wikidata (CC0): the names of the stations it
 * chose, and `chosen.json` for what each one is. Each station is given the
 * town it serves from the towns gazetteer (`towns.json.gz`), so a station's country is
 * spelled the way the airports and towns spell it, and its time zone is the town's:
 *
 *   - a town within 30 km whose name is in the station's ("Shanghai Hongqiao" is Shanghai,
 *     never the nearer suburb), the largest if several are;
 *   - otherwise the largest town within 10 km (Hakata is Fukuoka);
 *   - otherwise the nearest within 50 km. A station further than that from any town is
 *     left out rather than placed in the wrong zone.
 *
 * Run: node scripts/build-stations.ts <directory from fetch-stations.ts>
 * Output: src/domain/stations.json.gz — columns, best-known station first.
 */
import { readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, "..", "src", "domain", "stations.json.gz");

const [sourceDir] = process.argv.slice(2);
if (!sourceDir) {
  console.error("usage: build-stations.ts <directory from fetch-stations.ts>");
  process.exit(64);
}

/** What a station is for; a station can be several. Kept as bits. */
const RAIL = 1;
const HIGH_SPEED = 2;
const BUS = 4;
const FERRY = 8;

// ---------------------------------------------------------------- towns

interface Towns {
  names: string[];
  countries: string[];
  country: number[];
  latitude: number[];
  longitude: number[];
  zones: string[];
  zone: number[];
}
const towns = JSON.parse(
  gunzipSync(await readFile(path.join(here, "..", "src", "domain", "towns.json.gz"))).toString("utf8"),
) as Towns;

/** Towns by quarter-degree cell, in the gazetteer's order: largest first. */
const CELL = 4;
const cellKey = (lat: number, lon: number) => `${Math.floor(lat * CELL)}|${Math.floor(lon * CELL)}`;
const grid = new Map<string, number[]>();
for (let i = 0; i < towns.names.length; i++) {
  const key = cellKey(towns.latitude[i]!, towns.longitude[i]!);
  const cell = grid.get(key);
  if (cell) cell.push(i);
  else grid.set(key, [i]);
}

function kilometres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/** Towns within `km`, largest first, with their distance. */
function townsNear(lat: number, lon: number, km: number): Array<{ town: number; km: number }> {
  const reach = Math.ceil((km / 111) * CELL) + 1;
  const row = Math.floor(lat * CELL);
  const col = Math.floor(lon * CELL);
  // A degree of longitude shrinks towards the poles; the cell count widens to match.
  const across = Math.min(Math.ceil(reach / Math.max(Math.cos((lat * Math.PI) / 180), 0.2)), 4 * 360);
  const found: Array<{ town: number; km: number }> = [];
  for (let r = row - reach; r <= row + reach; r++) {
    for (let c = col - across; c <= col + across; c++) {
      for (const town of grid.get(`${r}|${c}`) ?? []) {
        const distance = kilometres(lat, lon, towns.latitude[town]!, towns.longitude[town]!);
        if (distance <= km) found.push({ town, km: distance });
      }
    }
  }
  return found.sort((a, b) => a.town - b.town);
}

/**
 * Words that name what a place is rather than which: a hamlet called Stazione is near
 * Florence's station, whose Italian name contains the word, and must not take it over.
 */
const GENERIC = new Set([
  "station", "stazione", "stazzjon", "bahnhof", "gare", "estacion", "estacao", "estacio", "stacja",
  "statie", "stanice", "stanica", "postaja", "allomas", "asema", "stasjon", "stationen",
  "terminal", "terminus", "port", "porto", "puerto", "harbour", "harbor", "haven", "hafen",
  "havn", "hamn", "liman", "iskele", "otogar", "centrale", "central", "centraal", "centrum",
  "nord", "sud", "south", "north", "east", "west", "ferry", "pier", "quay", "docks",
]);

/** Lower case, no marks, words only — the same idea as `normalise` in places.ts. */
function wordsOf(value: string): string[] {
  return value
    .replace(/[łŁ]/g, "l").replace(/[øØ]/g, "o").replace(/[đĐ]/g, "d").replace(/ß/g, "ss")
    .replace(/[æÆ]/g, "ae").replace(/[œŒ]/g, "oe").replace(/ı/g, "i")
    .normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^\p{Letter}\p{Number}]+/u)
    .filter(Boolean);
}

function contains(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** The town a station serves; see the rules at the top. */
function townFor(lat: number, lon: number, names: string[]): number | undefined {
  const near = townsNear(lat, lon, 50);
  const spelled = names.map(wordsOf);
  const named = near.find(({ town, km }) => {
    const name = wordsOf(towns.names[town]!);
    if (km > 30 || (name.length === 1 && GENERIC.has(name[0]!))) return false;
    return spelled.some((words) => contains(words, name));
  });
  if (named) return named.town;
  const close = near.find(({ km }) => km <= 10);
  if (close) return close.town;
  return near.sort((a, b) => a.km - b.km)[0]?.town;
}

// ---------------------------------------------------------------- stations

/** RFC 4180, as the query service writes it: quoted fields may hold commas and newlines. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

interface Found {
  fame: number;
  latitude: number;
  longitude: number;
  kind: number;
  /** The main label in each language. */
  labels: Map<string, string>;
  /** Every other name. */
  aliases: Set<string>;
}

/** Kind and fame, by Wikidata id, as the fetch chose them. */
const chosen = JSON.parse(await readFile(path.join(sourceDir, "chosen.json"), "utf8")) as
  Record<string, [kind: "rail" | "bus" | "ferry", fame: number, highSpeed: 0 | 1]>;

const found = new Map<string, Found>();
const files = (await readdir(sourceDir)).filter((f) => f.startsWith("names-") && f.endsWith(".csv"));
for (const file of files) {
  const [header, ...rows] = parseCsv(await readFile(path.join(sourceDir, file), "utf8"));
  const at = (name: string) => header!.indexOf(name);
  const [S, COORD, LABEL, LANG, MAIN] = ["s", "coord", "label", "lang", "main"].map(at);
  for (const row of rows) {
    const id = row[S!]!.replace("http://www.wikidata.org/entity/", "");
    const known = chosen[id];
    const point = /^Point\(([-\d.eE]+) ([-\d.eE]+)\)$/.exec(row[COORD!] ?? "");
    if (!known || !point) continue;
    let station = found.get(id);
    if (!station) {
      const [kind, fame, highSpeed] = known;
      station = {
        fame,
        longitude: Math.round(Number(point[1]) * 1e4) / 1e4,
        latitude: Math.round(Number(point[2]) * 1e4) / 1e4,
        kind: kind === "rail" ? RAIL | (highSpeed ? HIGH_SPEED : 0) : kind === "bus" ? BUS : FERRY,
        labels: new Map(),
        aliases: new Set(),
      };
      found.set(id, station);
    }
    const label = row[LABEL!]?.trim();
    const lang = row[LANG!] ?? "";
    if (!label) continue;
    if (row[MAIN!] === "1" && !station.labels.has(lang)) station.labels.set(lang, label);
    else station.aliases.add(label);
  }
}
console.log(`read ${found.size} stations and ports from ${files.length} files`);

/** "London Bridge railway station" is "London Bridge"; "Tokyo Station" keeps its word. */
function display(name: string): string {
  return name
    .replace(/[\u2010\u2011]/g, "-")
    .replace(/\s+\((?:railway|train|bus|metro) station\)$/i, "")
    .replace(/\s+(?:railway station|train station|railway halt|rail station)$/i, "")
    .trim();
}

type Row = [name: string, aliases: string, kind: number, city: string, country: string,
  latitude: number, longitude: number, zone: string, fame: number];
const out: Row[] = [];
let unplaced = 0;
for (const station of found.values()) {
  const main = station.labels.get("en") ?? station.labels.get("mul") ?? [...station.labels.values()][0];
  if (!main) continue;
  const name = display(main);
  const every = [...station.labels.values(), ...station.aliases];
  const town = townFor(station.latitude, station.longitude, every);
  if (town === undefined) { unplaced++; continue; }
  // A ticket says "Hakata", the station is "Hakata Station"; "北京南" is 北京南站.
  const bare = every.map((n) => display(n).replace(/\s+station$/i, "").replace(/[駅站]$/u, "").trim());
  const aliases = [...new Set([...every.map(display), ...bare])]
    .filter((alias) => alias && alias !== name).slice(0, 16);
  out.push([
    name, aliases.join("|"), station.kind,
    towns.names[town]!, towns.countries[towns.country[town]!]!,
    station.latitude, station.longitude, towns.zones[towns.zone[town]!]!, station.fame,
  ]);
}
console.log(`${unplaced} left out: no town within 50 km`);

// Best known first, so the first station found under a name is the one most people mean.
out.sort((a, b) => b[8] - a[8] || a[0].localeCompare(b[0]));

const cityNames = [...new Set(out.map((r) => r[3]))];
const countryNames = [...new Set(out.map((r) => r[4]))];
const zoneNames = [...new Set(out.map((r) => r[7]))];
const cityIndex = new Map(cityNames.map((c, i) => [c, i]));
const countryIndex = new Map(countryNames.map((c, i) => [c, i]));
const zoneIndex = new Map(zoneNames.map((z, i) => [z, i]));
await writeFile(OUT, gzipSync(JSON.stringify({
  names: out.map((r) => r[0]),
  aliases: out.map((r) => r[1]),
  kind: out.map((r) => r[2]),
  cities: cityNames,
  city: out.map((r) => cityIndex.get(r[3])),
  countries: countryNames,
  country: out.map((r) => countryIndex.get(r[4])),
  latitude: out.map((r) => r[5]),
  longitude: out.map((r) => r[6]),
  zones: zoneNames,
  zone: out.map((r) => zoneIndex.get(r[7])),
}), { level: 9 }));

const count = (bit: number) => out.filter((r) => r[2] & bit).length;
console.log(
  `stations: ${out.length} written to ${path.relative(process.cwd(), OUT)} — `
  + `${count(RAIL)} rail (${count(HIGH_SPEED)} high-speed), ${count(BUS)} bus, ${count(FERRY)} ferry`,
);
