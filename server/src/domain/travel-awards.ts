/**
 * Turning travel into status, and keeping it honest afterwards.
 *
 * The rules — what a journey is worth — live in `tiers.ts`. This is the bookkeeping: when
 * a journey earns, what it earns against, and what happens when the journey changes after
 * it has been paid.
 *
 * **Awards are reconciled, not accumulated.** Every pass works out what each journey
 * should be worth right now and writes the difference. A trip that is deleted gives its
 * points back. A trip whose destination is edited by hand drops to self-reported and
 * gives them back too — because a record we can no longer stand behind earns nothing,
 * and that has to stay true after the points were first handed out, not only before. A
 * trip whose ticket arrives later earns then. The ledger stays append-only: corrections
 * are new rows, so the history of every point is reconstructible.
 *
 * **Only verified records count, including towards the multi-mode bonus.** A real flight
 * plus a typed-in bus is not a two-mode trip for status purposes — otherwise the cheapest
 * way to fifteen extra points would be inventing a bus on every journey.
 *
 * **Points are dated when the travel happened.** The window is "the last twelve months of
 * travel", so a trip from 2019 imported today earns points dated 2019, outside the window.
 * Dating them today would let anybody backfill a decade of old tickets into this year's
 * status.
 *
 * **The plan multiplier is frozen at first award.** Status should reflect the plan you
 * travelled on. Recomputing with today's plan would let somebody buy 777 for one month and
 * double every trip they have ever taken.
 */
import { query, transaction } from "../db.ts";
import {
  awardFor, PLAN_MULTIPLIER, pointsInWindow, standing, TIER_RULE_VERSION,
  type TierStanding,
} from "./tiers.ts";
import type { EvidenceLevel } from "./model.ts";
import type { Plan } from "./quota.ts";

const EVENT_TYPE = "journey.travelled";
const VERIFIED: readonly EvidenceLevel[] = ["document_supported", "provider_confirmed"];

interface JourneyState {
  id: string;
  deleted: boolean;
  endedAt: Date | null;
  /** Evidence and mode of every live record on the journey. */
  records: Array<{ evidence: EvidenceLevel; mode: string; kind: "segment" | "stay" }>;
}

interface LedgerEntry {
  journeyId: string;
  points: number;
  multiplier: number | null;
  sequence: number;
}

/**
 * What a journey is worth now, before the plan multiplier.
 *
 * Nothing until it has finished — status is for travel that happened, not travel that is
 * booked — and nothing if none of its records can be stood behind.
 */
function worth(journey: JourneyState, now: Date, multiplierPlan: Plan): number {
  if (journey.deleted || !journey.endedAt || journey.endedAt > now) return 0;

  const verified = journey.records.filter((r) => VERIFIED.includes(r.evidence));
  if (verified.length === 0) return 0;

  const best: EvidenceLevel = verified.some((r) => r.evidence === "provider_confirmed")
    ? "provider_confirmed" : "document_supported";
  const modes = new Set(verified.filter((r) => r.kind === "segment").map((r) => r.mode)).size;

  return awardFor({ evidence: best, modes, completed: true }, multiplierPlan).points;
}

/** The plan whose multiplier matches a stored one, so a frozen award recomputes exactly. */
function planForMultiplier(multiplier: number): Plan {
  const match = (Object.entries(PLAN_MULTIPLIER) as Array<[Plan, number]>)
    .find(([, value]) => value === multiplier);
  return match?.[0] ?? "member";
}

/**
 * Bring one person's travel awards in line with their archive.
 *
 * Idempotent: a second run with nothing changed writes nothing. Cheap enough to run
 * whenever the card is looked at, which is what keeps the card current without anything
 * having to fire at the moment a flight lands.
 */
export async function reconcileTravelAwards(
  userId: string,
  currentPlan: Plan,
  now: Date = new Date(),
): Promise<number> {
  const journeys = await loadJourneys(userId);
  const ledger = await loadLedger(userId);

  let written = 0;
  await transaction(async (tx) => {
    for (const journey of journeys) {
      const entries = ledger.filter((e) => e.journeyId === journey.id);
      const paid = entries.reduce((sum, e) => sum + e.points, 0);

      // The multiplier the first award was made at, for ever after. A journey never paid
      // before takes today's plan, which is the plan it is being completed under.
      const frozen = entries.find((e) => e.multiplier !== null)?.multiplier;
      const plan = frozen !== undefined && frozen !== null ? planForMultiplier(frozen) : currentPlan;

      const due = worth(journey, now, plan);
      if (due === paid) continue;

      const sequence = entries.reduce((max, e) => Math.max(max, e.sequence), 0) + 1;
      const inserted = await tx.query(
        `INSERT INTO membership_events
           (user_id, event_type, source_event_id, rule_version, points, evidence_snapshot, awarded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (user_id, source_event_id, rule_version) DO NOTHING
         RETURNING id`,
        [
          userId,
          EVENT_TYPE,
          `journey:${journey.id}:${sequence}`,
          TIER_RULE_VERSION,
          due - paid,
          JSON.stringify({
            journeyId: journey.id,
            multiplier: PLAN_MULTIPLIER[plan],
            due,
            previously: paid,
            reason: journey.deleted ? "deleted"
              : paid === 0 ? "completed"
              : due === 0 ? "no_longer_verified"
              : "changed",
          }),
          // Dated at the travel, not at the bookkeeping. See the note at the top.
          journey.endedAt ?? now,
        ],
      );
      // A concurrent pass may have written the same correction first; the unique key
      // turns the second into a no-op, and the next pass sees the right sum either way.
      written += inserted.length;
    }
  });
  return written;
}

/** Where somebody stands, from what they have been awarded in the last twelve months. */
export async function travelStanding(userId: string, now: Date = new Date()): Promise<TierStanding> {
  const rows = await query<{ points: number; awarded_at: string }>(
    `SELECT points, awarded_at FROM membership_events
      WHERE user_id = $1 AND rule_version = $2`,
    [userId, TIER_RULE_VERSION],
  );
  const total = pointsInWindow(
    rows.map((r) => ({ points: Number(r.points), awardedAt: new Date(r.awarded_at) })),
    now,
  );
  // A negative window total can only come from a correction whose original award has
  // already aged out. Status never goes below the first rung.
  return standing(Math.max(total, 0));
}

async function loadJourneys(userId: string): Promise<JourneyState[]> {
  const rows = await query<{
    journey_id: string;
    deleted: boolean;
    ended_at: string | null;
    evidence: EvidenceLevel | null;
    mode: string | null;
    kind: "segment" | "stay" | null;
  }>(
    `WITH records AS (
       SELECT journey_id, evidence::text AS evidence, mode::text AS mode, 'segment' AS kind,
              scheduled_arrival AS ends
         FROM segments WHERE owner_id = $1 AND deleted_at IS NULL
       UNION ALL
       SELECT journey_id, evidence::text, 'stay', 'stay', (check_out::timestamp AT TIME ZONE 'UTC')
         FROM stays WHERE owner_id = $1 AND deleted_at IS NULL
     )
     SELECT j.id AS journey_id,
            (j.deleted_at IS NOT NULL) AS deleted,
            max(r.ends) OVER (PARTITION BY j.id) AS ended_at,
            r.evidence, r.mode, r.kind
       FROM journeys j
       LEFT JOIN records r ON r.journey_id = j.id
      WHERE j.owner_id = $1`,
    [userId],
  );

  const byId = new Map<string, JourneyState>();
  for (const row of rows) {
    const journey = byId.get(row.journey_id) ?? {
      id: row.journey_id,
      deleted: row.deleted,
      endedAt: row.ended_at ? new Date(row.ended_at) : null,
      records: [],
    };
    if (row.evidence && row.mode && row.kind) {
      journey.records.push({ evidence: row.evidence, mode: row.mode, kind: row.kind });
    }
    byId.set(row.journey_id, journey);
  }
  return [...byId.values()];
}

async function loadLedger(userId: string): Promise<LedgerEntry[]> {
  const rows = await query<{
    source_event_id: string;
    points: number;
    multiplier: string | null;
  }>(
    `SELECT source_event_id, points, evidence_snapshot->>'multiplier' AS multiplier
       FROM membership_events
      WHERE user_id = $1 AND event_type = $2 AND rule_version = $3`,
    [userId, EVENT_TYPE, TIER_RULE_VERSION],
  );
  return rows.map((row) => {
    const [, journeyId, sequence] = row.source_event_id.split(":");
    return {
      journeyId: journeyId!,
      points: Number(row.points),
      multiplier: row.multiplier === null ? null : Number(row.multiplier),
      sequence: Number(sequence),
    };
  });
}
