/**
 * AeroDataBox, for what the archive cannot answer itself: which flight a number was on a
 * given day, and what an aircraft is and where it has been.
 *
 * Paid per call, so it is asked only when the archive has no answer, its answers are kept
 * (`flight_data_cache`), and `flight-lookup.ts` caps how often anyone may ask. Without
 * AERODATABOX_KEY it is never called and every lookup stays with the archive.
 *
 * Reached through API.Market by default; AERODATABOX_VIA=rapidapi uses RapidAPI instead.
 * The paths are the same on both.
 */
const VIA = {
  apimarket: {
    base: "https://prod.api.market/api/v1/aedbx/aerodatabox",
    headers: (key: string): Record<string, string> => ({ "x-api-market-key": key }),
  },
  rapidapi: {
    base: "https://aerodatabox.p.rapidapi.com",
    headers: (key: string): Record<string, string> => ({
      "x-rapidapi-key": key, "x-rapidapi-host": "aerodatabox.p.rapidapi.com",
    }),
  },
} as const;

export function aeroDataBoxConfigured(): boolean {
  return Boolean(process.env.AERODATABOX_KEY);
}

/** One call. Null when the service has nothing (204, 404) or is unreachable. */
async function call(path: string): Promise<unknown> {
  const key = process.env.AERODATABOX_KEY;
  if (!key) return null;
  const via = VIA[process.env.AERODATABOX_VIA === "rapidapi" ? "rapidapi" : "apimarket"];
  try {
    const response = await fetch(`${via.base}${path}`, {
      headers: { accept: "application/json", ...via.headers(key) },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 204 || response.status === 404) return null;
    if (!response.ok) {
      console.warn(`aerodatabox: ${path.split("/").slice(0, 3).join("/")} answered ${response.status}`);
      return null;
    }
    return await response.json();
  } catch (error) {
    console.warn(`aerodatabox: ${(error as Error).name}`);
    return null;
  }
}

interface Movement {
  airport?: { iata?: string | null; municipalityName?: string | null; name?: string | null; shortName?: string | null };
  scheduledTime?: { local?: string | null } | null;
}
interface Flight {
  number?: string;
  isCargo?: boolean;
  codeshareStatus?: string;
  departure?: Movement;
  arrival?: Movement;
  airline?: { name?: string | null; iata?: string | null } | null;
  aircraft?: { reg?: string | null; model?: string | null } | null;
}

export interface ProviderFlight {
  number: string;
  airline: string | null;
  from: { code: string | null; city: string | null };
  to: { code: string | null; city: string | null };
  /** Wall time where each end is: "2026-11-02T07:15". */
  departureLocal: string | null;
  arrivalLocal: string | null;
  aircraft: { registration: string | null; model: string | null } | null;
}

/** "2026-11-02 07:15+03:00" as the wall time it names. */
function wallTime(value: string | null | undefined): string | null {
  const match = value?.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  return match ? `${match[1]}T${match[2]}` : null;
}

function toFlight(f: Flight): ProviderFlight {
  const end = (m: Movement | undefined) => ({
    code: m?.airport?.iata ?? null,
    city: m?.airport?.municipalityName ?? m?.airport?.shortName ?? m?.airport?.name ?? null,
  });
  return {
    number: (f.number ?? "").replace(/\s+/g, ""),
    airline: f.airline?.name ?? null,
    from: end(f.departure),
    to: end(f.arrival),
    departureLocal: wallTime(f.departure?.scheduledTime?.local),
    arrivalLocal: wallTime(f.arrival?.scheduledTime?.local),
    aircraft: f.aircraft ? { registration: f.aircraft.reg ?? null, model: f.aircraft.model ?? null } : null,
  };
}

/** The passenger flights a number was on a local day: usually one. */
export async function flightsByNumber(number: string, day: string): Promise<ProviderFlight[] | null> {
  const body = await call(`/flights/number/${encodeURIComponent(number)}/${day}?dateLocalRole=Departure`);
  if (!Array.isArray(body)) return body === null ? null : [];
  return (body as Flight[]).filter((f) => !f.isCargo).map(toFlight);
}

export interface ProviderAircraft {
  registration: string;
  model: string | null;
  typeName: string | null;
  airline: string | null;
  ageYears: number | null;
  firstFlight: string | null;
  seats: number | null;
}

export async function aircraftByRegistration(registration: string): Promise<ProviderAircraft | null> {
  const body = await call(`/aircrafts/reg/${encodeURIComponent(registration)}`) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return null;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    registration: text(body.reg) ?? registration,
    model: text(body.model),
    typeName: text(body.typeName),
    airline: text(body.airlineName),
    ageYears: typeof body.ageYears === "number" ? Math.round(body.ageYears * 10) / 10 : null,
    firstFlight: text(body.firstFlightDate)?.slice(0, 10) ?? null,
    seats: typeof body.numSeats === "number" ? body.numSeats : null,
  };
}

/** Where an aircraft flew between two local days, a week at most. */
export async function flightsByRegistration(registration: string, from: string, to: string): Promise<ProviderFlight[] | null> {
  const body = await call(`/flights/reg/${encodeURIComponent(registration)}/${from}/${to}?dateLocalRole=Departure`);
  if (!Array.isArray(body)) return body === null ? null : [];
  return (body as Flight[]).map(toFlight);
}
