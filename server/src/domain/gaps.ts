/**
 * Finding the legs that aren't in the archive.
 *
 * If a flight lands in Paris and the next thing on the timeline starts in Amsterdam, some
 * journey happened in between that nobody recorded. That hole is worth surfacing: it is
 * the difference between an archive that is nearly right and one the user trusts.
 *
 * This is deliberately NOT a model call. "Did the previous item end where the next one
 * begins?" is a comparison, and a comparison should be code — it is exact, it costs
 * nothing, it works offline, it is unit-testable, and it cannot hallucinate a leg that
 * isn't there. The model earns its keep upstream, reading messy documents; it has no
 * business re-deriving arithmetic we already have the data for.
 *
 * What comes back is a question, never a conclusion. The user answers "yes I travelled
 * that" (and it becomes a self-reported segment) or "no" (and the gap is dismissed).
 */

import type { TransportMode } from "./model.ts";

export interface Coord {
  /** Null when the place is known by name but has not been located. */
  latitude: number | null;
  longitude: number | null;
}

export interface PlaceRef extends Coord {
  id: string;
  city: string;
  code: string | null;
}

/** One entry on a journey's timeline, already resolved from segments and stays. */
export interface TimelineItem {
  id: string;
  kind: "segment" | "stay";
  mode: TransportMode;
  /** For a stay, origin and destination are the same place. */
  origin: PlaceRef;
  destination: PlaceRef;
  startsAt: Date;
  endsAt: Date;
}

export interface Gap {
  afterItemId: string;
  beforeItemId: string;
  from: PlaceRef;
  to: PlaceRef;
  /** The window the missing leg has to fit inside. */
  opensAt: Date;
  closesAt: Date;
  availableMinutes: number;
  /** Null when either end is unlocated — an unknown distance, not a zero one. */
  greatCircleKm: number | null;
  /** Modes that could plausibly cover this distance in this window, most likely first. */
  likelyModes: TransportMode[];
}

export interface Overlap {
  itemAId: string;
  itemBId: string;
  /** How far the two records overlap. A person cannot be in two places at once. */
  overlapMinutes: number;
}

export interface TimelineAnalysis {
  gaps: Gap[];
  overlaps: Overlap[];
}

/**
 * Two records for the same city within this radius are treated as the same place, so a
 * flight into CDG followed by a train out of Paris Nord is not reported as a missing leg.
 * 60 km comfortably covers a city and its airports without merging neighbouring cities.
 */
const SAME_PLACE_RADIUS_KM = 60;

/** Below this the "gap" is somebody walking to a different platform, not a journey. */
const MIN_GAP_MINUTES = 20;

export function analyseTimeline(items: readonly TimelineItem[]): TimelineAnalysis {
  const ordered = [...items].sort(
    (a, b) => effectiveStart(a).getTime() - effectiveStart(b).getTime(),
  );

  const gaps: Gap[] = [];
  const overlaps: Overlap[] = [];

  for (let i = 0; i < ordered.length - 1; i++) {
    const current = ordered[i]!;
    const next = ordered[i + 1]!;

    const availableMinutes = minutesBetween(effectiveEnd(current), effectiveStart(next));

    if (availableMinutes < 0) {
      // Two segments cannot overlap — nobody is on two moving vehicles at once, so that
      // is a data conflict worth surfacing.
      //
      // A stay overlapping anything is perfectly ordinary: you keep the hotel room while
      // you take a day trip. Reporting that as a conflict would bury the real ones in
      // noise, which is how people learn to ignore a warning.
      if (current.kind === "segment" && next.kind === "segment") {
        overlaps.push({
          itemAId: current.id,
          itemBId: next.id,
          overlapMinutes: Math.abs(availableMinutes),
        });
      }
      continue;
    }

    const from = current.destination;
    const to = next.origin;

    if (isSamePlace(from, to)) continue;
    if (availableMinutes < MIN_GAP_MINUTES) continue;

    // An unlocated place still produces a useful question ("did you travel from Milan to
    // Zurich?"); what it cannot produce is a distance or a mode suggestion. Reporting a
    // made-up number there would be worse than reporting nothing.
    const distance = greatCircleKm(from, to);

    gaps.push({
      afterItemId: current.id,
      beforeItemId: next.id,
      from,
      to,
      // Report the same window the minutes were measured against, so a client rendering
      // "you had 2 days" cannot disagree with the timestamps beside it.
      opensAt: effectiveEnd(current),
      closesAt: effectiveStart(next),
      availableMinutes,
      greatCircleKm: distance === null ? null : Math.round(distance),
      likelyModes: distance === null ? [] : likelyModes(distance, availableMinutes),
    });
  }

  return { gaps, overlaps };
}

/**
 * When an item effectively begins and ends, for ordering and gap arithmetic only.
 *
 * A stay's check-in and check-out are calendar dates, and the model keeps them that way
 * on purpose. But arithmetic against midnight puts the hotel above the flight that
 * brought you to the city, and makes a three-night stay appear to end the moment the
 * checkout date starts. For comparison purposes only, a stay runs from mid-afternoon on
 * the check-in day to late morning on the checkout day — which is when hotels actually
 * hand over and take back a room. The stored dates are never modified.
 */
const CHECK_IN_HOUR = 15;
const CHECK_OUT_HOUR = 11;

export function effectiveStart(item: TimelineItem): Date {
  if (item.kind === "segment") return item.startsAt;
  return atHourIfMidnight(item.startsAt, CHECK_IN_HOUR);
}

export function effectiveEnd(item: TimelineItem): Date {
  if (item.kind === "segment") return item.endsAt;
  return atHourIfMidnight(item.endsAt, CHECK_OUT_HOUR);
}

/**
 * Only shifts a value that is exactly midnight UTC — the signature of a date-only field
 * widened to a timestamp. A stay that carries a real time from its source keeps it.
 */
function atHourIfMidnight(value: Date, hour: number): Date {
  if (value.getUTCHours() !== 0 || value.getUTCMinutes() !== 0) return value;
  const shifted = new Date(value);
  shifted.setUTCHours(hour);
  return shifted;
}

/**
 * Which modes could actually cover this distance in this window.
 *
 * Speeds are deliberately generous door-to-door averages rather than vehicle top speeds:
 * the point is to rule out the impossible, not to publish a timetable. A mode survives
 * only if it is both in range and fast enough for the window.
 */
function likelyModes(distanceKm: number, availableMinutes: number): TransportMode[] {
  const candidates: Array<{ mode: TransportMode; maxKm: number; kmPerHour: number }> = [
    // Blended door-to-door averages for European corridors. 110 km/h was conventional
    // rail and wrongly ruled out high-speed services: Paris–Amsterdam is 428 km and
    // Eurostar covers it in about 3h30, which a 110 km/h estimate calls impossible.
    { mode: "train", maxKm: 1000, kmPerHour: 145 },
    { mode: "bus", maxKm: 700, kmPerHour: 70 },
    { mode: "ferry", maxKm: 500, kmPerHour: 40 },
    { mode: "flight", maxKm: 15000, kmPerHour: 550 },
  ];

  return candidates
    .filter((c) => distanceKm <= c.maxKm)
    // Flights carry a fixed airport overhead that dwarfs the flying time on short hops.
    .filter((c) => {
      const overhead = c.mode === "flight" ? 180 : 20;
      return (distanceKm / c.kmPerHour) * 60 + overhead <= availableMinutes;
    })
    .sort((a, b) => scoreMode(a.mode, distanceKm) - scoreMode(b.mode, distanceKm))
    .map((c) => c.mode);
}

/** Lower sorts first. Short hops favour rail; long ones favour flying. */
function scoreMode(mode: TransportMode, distanceKm: number): number {
  switch (mode) {
    case "train":
      return distanceKm <= 800 ? 0 : 3;
    case "bus":
      return distanceKm <= 400 ? 1 : 4;
    case "flight":
      return distanceKm > 800 ? 0 : 2;
    case "ferry":
      return 5;
    default:
      return 9;
  }
}

/**
 * Whether two references describe the same place.
 *
 * With coordinates, proximity decides — that is what makes CDG and Paris Nord one place.
 * Without them, the normalised city name is all we have, and it is better than nothing:
 * "Milan" and "Milano" off two different tickets are not two cities.
 */
function isSamePlace(a: PlaceRef, b: PlaceRef): boolean {
  const distance = greatCircleKm(a, b);
  if (distance !== null) return distance <= SAME_PLACE_RADIUS_KM;
  return normaliseCityName(a.city) === normaliseCityName(b.city);
}

function normaliseCityName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{Letter}\p{Number}]/gu, "")
    .toLowerCase();
}

export function minutesBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / 60_000);
}

const EARTH_RADIUS_KM = 6371.0088;

/**
 * Great-circle distance. Everything that displays a number derived from this has to say
 * it is great-circle: rail and road distance are materially longer, and presenting the
 * two as one figure is a small, compounding lie.
 */
export function greatCircleKm(a: Coord, b: Coord): number | null {
  if (a.latitude === null || a.longitude === null) return null;
  if (b.latitude === null || b.longitude === null) return null;

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);

  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
