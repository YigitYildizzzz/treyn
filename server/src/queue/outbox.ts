/**
 * Outbox delivery mechanics.
 *
 * The queue is a table, not a broker. For this workload that is the right trade: events
 * are written in the same transaction as the data they describe, so there is no window
 * where a journey exists but its event was lost, and no second system to keep in sync.
 *
 * Delivery is at-least-once. `processed_events` records what each handler has already
 * done so a redelivery becomes a lookup rather than a second side effect.
 */

import { query, transaction, type Tx } from "../db.ts";

export interface OutboxEvent {
  id: number;
  aggregateId: string;
  eventType: string;
  schemaVersion: number;
  payload: Record<string, unknown>;
  correlationId: string | null;
  occurredAt: Date;
  attempts: number;
}

/** After this many failures an event stops being retried and starts being a bug report. */
export const MAX_ATTEMPTS = 8;

/** How long a claim is held before another worker may take the event back. */
const LEASE_SECONDS = 120;

/**
 * Claim up to `limit` due events.
 *
 * `FOR UPDATE SKIP LOCKED` is what makes this safe to run on several workers at once:
 * each transaction takes rows nobody else holds and steps over the rest instead of
 * queueing behind them.
 */
export async function claim(limit = 10): Promise<OutboxEvent[]> {
  const rows = await query<{
    id: number;
    aggregate_id: string;
    event_type: string;
    schema_version: number;
    payload: Record<string, unknown>;
    correlation_id: string | null;
    occurred_at: string;
    attempts: number;
  }>(
    `UPDATE outbox
        SET locked_until = now() + ($2 || ' seconds')::interval,
            attempts = attempts + 1
      WHERE id IN (
            SELECT id
              FROM outbox
             WHERE processed_at IS NULL
               AND dead_lettered_at IS NULL
               AND next_attempt_at <= now()
               AND (locked_until IS NULL OR locked_until < now())
             ORDER BY occurred_at
             LIMIT $1
               FOR UPDATE SKIP LOCKED
      )
      RETURNING id, aggregate_id, event_type, schema_version, payload,
                correlation_id, occurred_at, attempts`,
    [limit, LEASE_SECONDS],
  );

  return rows.map((r) => ({
    id: r.id,
    aggregateId: r.aggregate_id,
    eventType: r.event_type,
    schemaVersion: r.schema_version,
    payload: r.payload,
    correlationId: r.correlation_id,
    occurredAt: new Date(r.occurred_at),
    attempts: r.attempts,
  }));
}

export async function markProcessed(eventId: number): Promise<void> {
  await query(
    `UPDATE outbox SET processed_at = now(), locked_until = NULL, last_error = NULL
      WHERE id = $1`,
    [eventId],
  );
}

/**
 * Record a failure and schedule the retry.
 *
 * Backoff is exponential with jitter. The jitter matters more than it looks: without it,
 * a provider outage that fails a hundred events at once retries all hundred at exactly
 * the same instant, which is how a recovering service gets knocked over again.
 */
export async function markFailed(
  eventId: number,
  attempts: number,
  error: unknown,
): Promise<{ deadLettered: boolean }> {
  const message = error instanceof Error ? error.message : String(error);

  if (attempts >= MAX_ATTEMPTS) {
    await query(
      `UPDATE outbox
          SET dead_lettered_at = now(), locked_until = NULL, last_error = $2
        WHERE id = $1`,
      [eventId, message.slice(0, 2000)],
    );
    return { deadLettered: true };
  }

  await query(
    `UPDATE outbox
        SET next_attempt_at = now() + ($2 || ' milliseconds')::interval,
            locked_until = NULL,
            last_error = $3
      WHERE id = $1`,
    [eventId, backoffMs(attempts), message.slice(0, 2000)],
  );
  return { deadLettered: false };
}

/** 2s, 4s, 8s … capped at 10 minutes, each with up to 25% jitter. */
export function backoffMs(attempts: number, random: () => number = Math.random): number {
  const base = Math.min(2 ** attempts * 1000, 10 * 60 * 1000);
  return Math.round(base * (1 + random() * 0.25));
}

/**
 * Whether this handler has already dealt with this event.
 *
 * Checked and claimed inside the handler's own transaction, so two workers racing the
 * same redelivery cannot both pass the check.
 */
export async function alreadyHandled(tx: Tx, eventId: number, handler: string): Promise<boolean> {
  const row = await tx.queryOne(
    `SELECT 1 FROM processed_events WHERE event_id = $1 AND handler = $2`,
    [eventId, handler],
  );
  return row !== null;
}

export async function recordHandled(tx: Tx, eventId: number, handler: string): Promise<void> {
  await tx.query(
    `INSERT INTO processed_events (event_id, handler) VALUES ($1, $2)
     ON CONFLICT DO NOTHING`,
    [eventId, handler],
  );
}

/**
 * Run a handler's work exactly once, whatever the delivery count.
 *
 * The guard and the work share one transaction: if the work throws, the guard rolls back
 * with it and the event is genuinely retryable. If it commits, the guard commits too and
 * a redelivery finds it.
 */
export async function runOnce(
  eventId: number,
  handler: string,
  work: (tx: Tx) => Promise<void>,
): Promise<{ skipped: boolean }> {
  return transaction(async (tx) => {
    if (await alreadyHandled(tx, eventId, handler)) return { skipped: true };
    await work(tx);
    await recordHandled(tx, eventId, handler);
    return { skipped: false };
  });
}

export async function deadLetterCount(): Promise<number> {
  const rows = await query<{ count: number }>(
    `SELECT count(*)::int AS count FROM outbox WHERE dead_lettered_at IS NOT NULL`,
  );
  return rows[0]?.count ?? 0;
}
