/**
 * The shared travel vocabulary.
 *
 * These names match the iOS model and the SQL enums one to one. When a mode or an
 * evidence level is added, it has to change in all three places — that friction is
 * intentional, because a value that exists in only two of them is a bug waiting to ship.
 */

export const TRANSPORT_MODES = ["flight", "train", "bus", "ferry", "stay"] as const;
export type TransportMode = (typeof TRANSPORT_MODES)[number];

/**
 * How strongly a record is backed up. The central discipline of the whole product: a
 * booking is not proof that a journey happened, and nothing may promote one into the
 * other implicitly.
 *
 * - `self_reported`      the user typed it
 * - `document_supported` a document we parsed says so
 * - `provider_confirmed` the provider's own system says so
 *
 * Even `provider_confirmed` only ever means the provider confirmed *what it confirmed* —
 * usually that a booking exists, not that a person boarded.
 */
export const EVIDENCE_LEVELS = [
  "self_reported",
  "document_supported",
  "provider_confirmed",
] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

export const EVIDENCE_RANK: Record<EvidenceLevel, number> = {
  self_reported: 0,
  document_supported: 1,
  provider_confirmed: 2,
};

export const IMPORT_SOURCES = [
  "manual",
  "document",
  "forwarded_email",
  "connected_account",
] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

export const IMPORT_STATES = [
  "received",
  "scanning",
  "extracting",
  "draft_ready",
  "confirmed",
  "rejected",
  "failed",
] as const;
export type ImportState = (typeof IMPORT_STATES)[number];

/**
 * A journey is only as well-evidenced as its weakest record. Anything spending real money
 * against a journey must read this, not the best item in it.
 */
export function weakestEvidence(levels: readonly EvidenceLevel[]): EvidenceLevel {
  if (levels.length === 0) return "self_reported";
  return levels.reduce((worst, level) =>
    EVIDENCE_RANK[level] < EVIDENCE_RANK[worst] ? level : worst,
  );
}

export function meetsEvidence(actual: EvidenceLevel, required: EvidenceLevel): boolean {
  return EVIDENCE_RANK[actual] >= EVIDENCE_RANK[required];
}
