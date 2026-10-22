/**
 * Fetch the stations and ports `build-stations.ts` turns into a gazetteer.
 *
 * Source: Wikidata (https://query.wikidata.org), CC0 — free to use with no conditions,
 * though the privacy page credits it anyway.
 *
 * Which ones: every railway station in China and Japan; in Europe, any that Wikipedia
 * writes about in two languages; elsewhere, in four — a station people travel between
 * rather than a halt on a branch line. Every station on a high-speed line, whatever its
 * fame. Every bus station, every ferry terminal, and the ports Wikipedia writes about in
 * two languages. None that has closed.
 *
 * In two passes, because the query service gives up after a minute: first where each
 * one is and how well known, one kind at a time, which is cheap; then, for the ones
 * chosen, their names in English and in their own country's languages, a few thousand
 * at a time.
 *
 * Run: node scripts/fetch-stations.ts <directory>
 * Output: CSV files in that directory, read by build-stations.ts and then thrown away. A
 * file already there is not fetched again.
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

const [outDir] = process.argv.slice(2);
if (!outDir) {
  console.error("usage: fetch-stations.ts <directory>");
  process.exit(64);
}
await mkdir(outDir, { recursive: true });
/** Run again after an interruption, it picks up where it stopped. */
const done = new Set(await readdir(outDir));

const ENDPOINT = "https://query.wikidata.org/sparql";
const AGENT = "TREYN-stations/1.0 (https://www.treyn.app; privacy@treyn.app)";
const ENTITY = "http://www.wikidata.org/entity/";

/** Railway stations, and the kinds of railway station Wikidata files them under. */
const RAIL = [
  "Q55488", // railway station
  "Q4312270", // railway station above ground
  "Q22808404", // station located on surface
  "Q11670533", // elevated station
  "Q4346602", // passenger railway station
  "Q1147171", // interchange station
  "Q11606300", // last station
  "Q55491", // underground railway station
  "Q55485", // dead-end railway station
  "Q27996466", // Bahnhof
  "Q2451577", // junction station
  "Q1402443", // border train station
  "Q1335652", // airport railway station
  "Q85882206", // unmanned station
  "Q125695092", // car-train station: the Channel Tunnel shuttle
];
const BUS = ["Q494829", "Q2920759", "Q16963757", "Q113666281"];
const FERRY_TERMINAL = "Q1478783";
const PORTS = ["Q44782", "Q15310171"];
const FORMER_STATION = "Q4663385";
const HIGH_SPEED_LINE = "Q858485";

const EUROPE = new Set([
  "Q40", "Q31", "Q219", "Q224", "Q229", "Q213", "Q35", "Q191", "Q33", "Q142", "Q183", "Q41",
  "Q28", "Q27", "Q38", "Q211", "Q37", "Q32", "Q233", "Q55", "Q36", "Q45", "Q218", "Q214",
  "Q215", "Q29", "Q34", "Q145", "Q39", "Q20", "Q189", "Q347", "Q43", "Q403", "Q225", "Q236",
  "Q221", "Q222", "Q217", "Q212", "Q184", "Q228", "Q235", "Q238", "Q1246",
]);
const IN_FULL = new Set(["Q148", "Q17"]); // China, Japan

/** Languages Wikidata does not record as a country's own, but its stations are named in. */
const SPOKEN = new Map([
  ["Q17", ["ja"]], ["Q148", ["zh", "zh-hans", "zh-cn"]], ["Q865", ["zh", "zh-hant", "zh-tw"]],
  ["Q8646", ["zh", "zh-hant", "zh-hk"]], ["Q884", ["ko"]], ["Q145", ["en", "cy", "gd"]],
  ["Q31", ["nl", "fr", "de"]], ["Q39", ["de", "fr", "it"]],
]);

async function run(name: string, query: string): Promise<string> {
  const file = path.join(outDir!, `${name}.csv`);
  if (done.has(`${name}.csv`)) return readFile(file, "utf8");
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/csv",
        "user-agent": AGENT,
      },
      body: new URLSearchParams({ query }),
    });
    if (response.ok) {
      const text = await response.text();
      await writeFile(file, text);
      console.log(`${name}: ${text.split("\n").length - 2} rows`);
      // One query at a time, with a breath between: the service is shared.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return text;
    }
    if (attempt >= 4) throw new Error(`${name}: HTTP ${response.status}`);
    // The service asks for patience when busy; a timeout is worth a slower try too.
    const wait = Number(response.headers.get("retry-after")) || 10 * attempt;
    console.log(`${name}: HTTP ${response.status}, again in ${wait}s`);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
}

/** The rows of a CSV with no quoted commas: identifiers, numbers and points only. */
function rows(csv: string): string[][] {
  return csv.split("\n").slice(1).filter(Boolean).map((line) => line.trim().split(","));
}
const id = (uri: string) => uri.replace(ENTITY, "");

// ---------------------------------------------------------------- where, and how well known

type Kind = "rail" | "bus" | "ferry";
interface Candidate { kind: Kind; country: string; fame: number }
const candidates = new Map<string, Candidate>();

/** Each one of a kind, with its country and fame. Closed ones are left out here. */
async function list(kind: Kind, cls: string): Promise<Set<string>> {
  const csv = await run(`list-${cls}`, `
    SELECT ?s ?sl ?c WHERE {
      ?s wdt:P31 wd:${cls} ; wdt:P625 [] ; wikibase:sitelinks ?sl .
      OPTIONAL { ?s wdt:P17 ?c }
      OPTIONAL { ?s wdt:P576 ?gone } OPTIONAL { ?s wdt:P3999 ?closed }
      FILTER(!BOUND(?gone) && !BOUND(?closed))
    }`);
  const keys = new Set<string>();
  for (const [s, sl, c] of rows(csv)) {
    const key = id(s!);
    keys.add(key);
    // A station that is also a bus station stays a railway station; the first kind wins.
    if (!candidates.has(key)) candidates.set(key, { kind, country: id(c ?? ""), fame: Number(sl) || 0 });
  }
  return keys;
}

for (const cls of RAIL) await list("rail", cls);
for (const cls of BUS) await list("bus", cls);
const ferryTerminals = await list("ferry", FERRY_TERMINAL);
for (const cls of PORTS) await list("ferry", cls);

const former = new Set(rows(await run("former", `
  SELECT ?s WHERE { ?s wdt:P31 wd:${FORMER_STATION} }`)).map(([s]) => id(s!)));
const highSpeed = new Set(rows(await run("high-speed", `
  SELECT DISTINCT ?s WHERE {
    ?line wdt:P31/wdt:P279* wd:${HIGH_SPEED_LINE} .
    ?s wdt:P81 ?line .
  }`)).map(([s]) => id(s!)));

const chosen = new Map<string, Candidate>();
for (const [key, station] of candidates) {
  if (former.has(key)) continue;
  const keep = station.kind === "rail"
    ? highSpeed.has(key) || station.fame >= (IN_FULL.has(station.country) ? 0 : EUROPE.has(station.country) ? 2 : 4)
    : station.kind === "bus" || ferryTerminals.has(key) || station.fame >= 2;
  if (keep) chosen.set(key, station);
}
console.log(`${chosen.size} of ${candidates.size} chosen`);

// ---------------------------------------------------------------- names

const official = new Map<string, string[]>();
for (const [c, code] of rows(await run("languages", `
  SELECT ?c ?code WHERE { ?c wdt:P297 [] ; wdt:P37 ?l . ?l wdt:P424 ?code }`))) {
  const list = official.get(id(c!)) ?? [];
  list.push(code!);
  official.set(id(c!), list);
}

const byCountry = new Map<string, string[]>();
for (const [key, station] of chosen) {
  const list = byCountry.get(station.country) ?? [];
  list.push(key);
  byCountry.set(station.country, list);
}

const BATCH = 2500;
for (const [country, keys] of [...byCountry].sort((a, b) => a[0].localeCompare(b[0]))) {
  const languages = new Set(["en", "mul", ...(official.get(country) ?? []), ...(SPOKEN.get(country) ?? [])]);
  const wanted = [...languages].map((l) => `"${l}"`).join(",");
  for (let start = 0; start < keys.length; start += BATCH) {
    const batch = keys.slice(start, start + BATCH);
    await run(`names-${country || "none"}-${start / BATCH}`, `
      SELECT ?s ?coord ?label ?lang ?main WHERE {
        VALUES ?s { ${batch.map((k) => `wd:${k}`).join(" ")} }
        ?s wdt:P625 ?coord .
        { ?s rdfs:label ?label BIND(1 AS ?main) } UNION { ?s skos:altLabel ?label BIND(0 AS ?main) }
        BIND(lang(?label) AS ?lang)
        FILTER(?lang IN (${wanted}))
      }`);
  }
}

// What the build needs to know about each that the names do not say: kind and fame.
await writeFile(path.join(outDir, "chosen.json"), JSON.stringify(
  Object.fromEntries([...chosen].map(([key, s]) => [key, [s.kind, s.fame, highSpeed.has(key) ? 1 : 0]])),
));
console.log("done");
