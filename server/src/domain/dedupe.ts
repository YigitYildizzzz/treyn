/**
 * Recognising the same reservation arriving twice.
 *
 * The same trip reaches us as a confirmation email, as a PDF the user saves from that
 * email, and again as a change notice a week later. All three describe one journey. If
 * they land as three records the archive is wrong in a way the user has to clean up by
 * hand, which is exactly the chore the product exists to remove.
 *
 * Matching is tiered, and only the top tier acts on its own:
 *
 *  - An exact provider locator match is decisive: same operator, same booking reference.
 *  - Everything below that produces a *suggestion*. The user confirms the merge.
 *
 * Auto-merging on a fuzzy match would eventually eat a real second trip — someone who
 * flies the same commute twice in a week is not a duplicate, and losing one of those is
 * far worse than showing a merge prompt.
 */

import type { TransportMode } from "./model.ts";

export interface MatchCandidate {
  id: string;
  mode: TransportMode;
  /** Locator HMAC, when the source gave a booking reference. */
  locatorHmac: string | null;
  carrier: string | null;
  serviceCode: string | null;
  originCode: string | null;
  originCity: string;
  destinationCode: string | null;
  destinationCity: string;
  departure: Date;
  travellerName: string | null;
}

export type MatchConfidence = "exact" | "probable" | "possible";

export interface Match {
  candidateId: string;
  confidence: MatchConfidence;
  /** Why it matched, for the merge prompt — people accept a merge they understand. */
  reasons: string[];
}

/** Two departures this far apart can still be the same leg reported differently. */
const SAME_DEPARTURE_MINUTES = 90;

export function findMatches(
  incoming: MatchCandidate,
  existing: readonly MatchCandidate[],
): Match[] {
  const matches: Match[] = [];

  for (const candidate of existing) {
    if (candidate.id === incoming.id) continue;
    if (candidate.mode !== incoming.mode) continue;

    // Tier 1 — the provider told us. Same carrier, same booking reference.
    if (
      incoming.locatorHmac &&
      candidate.locatorHmac &&
      incoming.locatorHmac === candidate.locatorHmac &&
      sameText(incoming.carrier, candidate.carrier)
    ) {
      matches.push({
        candidateId: candidate.id,
        confidence: "exact",
        reasons: ["same booking reference", "same operator"],
      });
      continue;
    }

    const reasons: string[] = [];
    const sameDay = onSameUtcDay(incoming.departure, candidate.departure);
    if (!sameDay) continue;
    reasons.push("same day");

    const closeInTime =
      Math.abs(incoming.departure.getTime() - candidate.departure.getTime()) <=
      SAME_DEPARTURE_MINUTES * 60_000;

    const sameRoute =
      samePlace(incoming.originCode, incoming.originCity, candidate.originCode, candidate.originCity) &&
      samePlace(
        incoming.destinationCode,
        incoming.destinationCity,
        candidate.destinationCode,
        candidate.destinationCity,
      );
    if (!sameRoute) continue;
    reasons.push("same route");

    const sameService =
      sameText(incoming.serviceCode, candidate.serviceCode) && incoming.serviceCode !== null;
    if (sameService) reasons.push("same service number");

    if (closeInTime) reasons.push("departure within 90 minutes");

    // Tier 2 — same route, same day, and either the exact service or a near-identical
    // departure. Strong enough to put in front of the user as "is this the same trip?".
    if (sameService || closeInTime) {
      matches.push({ candidateId: candidate.id, confidence: "probable", reasons });
      continue;
    }

    // Tier 3 — same route on the same day but hours apart. Plausibly a return leg or a
    // genuine second trip, so it is offered quietly and never acted on.
    matches.push({ candidateId: candidate.id, confidence: "possible", reasons });
  }

  return matches.sort((a, b) => rank(a.confidence) - rank(b.confidence));
}

/** True when a match may be applied without asking. Only ever the top tier. */
export function isAutoMergeable(match: Match): boolean {
  return match.confidence === "exact";
}

function rank(confidence: MatchConfidence): number {
  return confidence === "exact" ? 0 : confidence === "probable" ? 1 : 2;
}

/**
 * Station and airport codes are authoritative when both sides have one. City names are
 * the fallback, normalised because the same city arrives as "Zürich", "Zurich" and
 * "ZURICH" depending on who printed the ticket.
 */
function samePlace(
  codeA: string | null,
  cityA: string,
  codeB: string | null,
  cityB: string,
): boolean {
  if (codeA && codeB) return codeA.toUpperCase() === codeB.toUpperCase();
  return normaliseCity(cityA) === normaliseCity(cityB);
}

export function normaliseCity(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{Letter}\p{Number}]/gu, "")
    .toLowerCase();
}

function sameText(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function onSameUtcDay(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}
