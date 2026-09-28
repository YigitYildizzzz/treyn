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

// ---------------------------------------------------------------- the same record, stored twice

export type Evidence = "self_reported" | "document_supported" | "provider_confirmed";

const EVIDENCE_RANK: Record<Evidence, number> = {
  self_reported: 0,
  document_supported: 1,
  provider_confirmed: 2,
};

/** What to do with an incoming record the archive may already hold. */
export type StoreDecision = "insert" | "upgrade" | "duplicate";

/** The closest leg already stored on the same route, the same local day. */
export interface StoredLeg {
  evidence: Evidence;
  /** How it was first recorded — `manual` for a leg typed in by hand. */
  source: string;
  serviceCode: string | null;
  /** Between its departure and the incoming one. */
  secondsApart: number;
  /** Its departure time was typed as approximate. */
  timeApproximate: boolean;
}

export interface IncomingLeg {
  evidence: Evidence;
  serviceCode: string | null;
  timeApproximate: boolean;
}

/** Two bookings this close, on one route, are one departure. */
const SAME_DEPARTURE_SECONDS = 5 * 60;
/** How far out a time typed from memory can be and still mean the same leg. */
const REMEMBERED_DEPARTURE_SECONDS = 3 * 60 * 60;

/**
 * Whether an incoming leg is new, a better-backed copy of one already stored, or the same
 * one again.
 *
 * Unlike the suggestions above, these are acted on without asking, so each rule is
 * narrow enough to be safe unattended:
 *
 *  - **A leg typed in by hand is one leg with its booking.** Manual entry promises that
 *    forwarding the ticket later upgrades the record rather than adding a second copy.
 *    Remembered times drift, so this matches on the route and the day, and on the time
 *    only when both were given exactly.
 *  - **Two bookings are one leg only on the same service or a departure minutes apart.**
 *    Two flights on one route in one day are two flights.
 *  - **Nothing overwrites a correction.** A parsed leg the person corrected by hand reads
 *    as self-reported; the document it corrected, forwarded again, must not undo that.
 */
export function decideSameLeg(existing: StoredLeg | null, incoming: IncomingLeg): StoreDecision {
  if (!existing) return "insert";

  if (existing.source === "manual" || incoming.evidence === "self_reported") {
    const vague = existing.timeApproximate || incoming.timeApproximate;
    if (!vague && existing.secondsApart > REMEMBERED_DEPARTURE_SECONDS) return "insert";
    // Typing in a leg the archive already has adds nothing.
    if (incoming.evidence === "self_reported") return "duplicate";
    // The booking for a leg typed in by hand: the document's version replaces the memory.
    return "upgrade";
  }

  const bothNumbered = Boolean(existing.serviceCode && incoming.serviceCode);
  const sameLeg = bothNumbered
    ? sameServiceCode(existing.serviceCode!, incoming.serviceCode!)
    : existing.secondsApart <= SAME_DEPARTURE_SECONDS;
  if (!sameLeg) return "insert";

  return outranks(incoming.evidence, existing.evidence) ? "upgrade" : "duplicate";
}

/** A stay already stored in the same place, checking in the same day. */
export interface StoredStay {
  evidence: Evidence;
  source: string;
  property: string;
}

/**
 * The same rules for a stay: same place, same check-in day. Two bookings are one stay
 * only at the same property; a stay typed in by hand is upgraded by its booking whatever
 * the person called the hotel, because nobody books two hotels in one city for the same
 * night and a remembered name is rarely the printed one.
 */
export function decideSameStay(
  existing: StoredStay | null,
  incoming: { evidence: Evidence; property: string },
): StoreDecision {
  if (!existing) return "insert";
  if (existing.source === "manual") {
    return incoming.evidence === "self_reported"
      ? sameProperty(existing.property, incoming.property) ? "duplicate" : "insert"
      : "upgrade";
  }
  if (!sameProperty(existing.property, incoming.property)) return "insert";
  if (incoming.evidence === "self_reported") return "duplicate";
  return outranks(incoming.evidence, existing.evidence) ? "upgrade" : "duplicate";
}

/** Strictly better-backed, and never over a record somebody corrected by hand. */
function outranks(incoming: Evidence, existing: Evidence): boolean {
  return existing !== "self_reported" && EVIDENCE_RANK[incoming] > EVIDENCE_RANK[existing];
}

/** "TK 1343", "tk1343" and "TK-1343" are one flight. */
function sameServiceCode(a: string, b: string): boolean {
  const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return norm(a) === norm(b);
}

/** "Hilton" and "Hilton Edinburgh Carlton" are one hotel as far as a memory goes. */
function sameProperty(a: string, b: string): boolean {
  const x = normaliseCity(a);
  const y = normaliseCity(b);
  if (!x || !y) return false;
  return x.includes(y) || y.includes(x);
}
