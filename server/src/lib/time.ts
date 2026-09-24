/**
 * Local wall time to UTC.
 *
 * Documents print local time: "departs 08:23". Storing that as an instant needs the zone
 * it was written in, and getting it wrong shifts a departure by hours — the single most
 * visible way a travel app can be wrong.
 *
 * `Temporal` would make this three lines, but it is not in Node yet, so this is the
 * standard `Intl` round trip: format a guessed instant in the target zone, measure how far
 * the formatted wall time drifted from what we wanted, and correct by that much. Two
 * passes, because the first correction can itself cross a DST boundary.
 */

export interface ZonedResult {
  utc: Date;
  /** The wall time as written, unchanged. Kept so the original is never lost. */
  local: string;
  timeZone: string;
  /** Set when the wall time does not exist or is ambiguous — a DST transition. */
  anomaly: "skipped" | "ambiguous" | null;
}

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function zonedTimeToUtc(local: string, timeZone: string): ZonedResult {
  const match = LOCAL_PATTERN.exec(local);
  if (!match) throw new TypeError(`Not a local date-time: ${local}`);

  const [, y, mo, d, h, mi] = match.map(Number) as unknown as number[];
  const wanted = Date.UTC(y!, mo! - 1, d!, h!, mi!);

  // First guess: pretend the wall time is already UTC, then correct by the zone's offset
  // at that moment.
  let guess = wanted - offsetAt(new Date(wanted), timeZone);
  // Second pass catches the case where the first correction moved us across a DST change.
  guess = wanted - offsetAt(new Date(guess), timeZone);

  const utc = new Date(guess);
  return { utc, local, timeZone, anomaly: detectAnomaly(wanted, utc, timeZone) };
}

/**
 * How far `timeZone` is ahead of UTC at a given instant, in milliseconds.
 */
export function offsetAt(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);

  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  // `hour12: false` renders midnight as 24 in some ICU versions.
  const hour = get("hour") % 24;

  const asIfUtc = Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second"));
  return asIfUtc - instant.getTime();
}

/**
 * DST transitions make some wall times impossible and others ambiguous.
 *
 * On the spring-forward night 02:30 simply does not exist; on the autumn one it happens
 * twice. Either way the stored instant is a choice rather than a fact, so it is flagged
 * and the user is asked instead of being told a time we are not sure about.
 */
function detectAnomaly(wanted: number, resolved: Date, timeZone: string): ZonedResult["anomaly"] {
  // Round-trip: does the instant we picked actually display as the wall time we were given?
  const roundTrip = resolved.getTime() + offsetAt(resolved, timeZone);
  if (roundTrip !== wanted) return "skipped";

  // An hour earlier resolving to the same wall time means the clock repeated it.
  const hourBefore = new Date(resolved.getTime() - 3_600_000);
  if (hourBefore.getTime() + offsetAt(hourBefore, timeZone) === wanted) return "ambiguous";

  return null;
}

/** "2026-11-03T08:23" from a Date, in the given zone. */
export function utcToZonedLocal(instant: Date, timeZone: string): string {
  const shifted = new Date(instant.getTime() + offsetAt(instant, timeZone));
  return shifted.toISOString().slice(0, 16);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}
