/**
 * The outbox worker.
 *
 * Polls for due events, dispatches them, and gets out of the way. Safe to run several
 * copies: claiming uses `FOR UPDATE SKIP LOCKED`, so workers take disjoint batches
 * instead of fighting over the same rows.
 *
 * Shutdown is graceful on purpose. A `SIGTERM` mid-event that killed the process would
 * leave the event locked until its lease expired; finishing the batch first means a
 * deploy costs nothing.
 */

import { closePool } from "../db.ts";
import { claim, markFailed, markProcessed, MAX_ATTEMPTS } from "./outbox.ts";
import { handlers } from "./handlers.ts";

const IDLE_DELAY_MS = 1_000;
const BATCH_SIZE = 10;

let running = true;
let activeBatch: Promise<number> | null = null;

export async function runBatch(): Promise<number> {
  const events = await claim(BATCH_SIZE);
  if (events.length === 0) return 0;

  for (const event of events) {
    const handler = handlers[event.eventType];

    if (!handler) {
      // An event type nobody handles is a deployment mismatch, not a transient fault.
      // Marking it processed keeps the queue moving; the log records what was dropped.
      console.warn(`[worker] no handler for ${event.eventType} (event ${event.id})`);
      await markProcessed(event.id);
      continue;
    }

    try {
      await handler(event);
      await markProcessed(event.id);
    } catch (error) {
      const { deadLettered } = await markFailed(event.id, event.attempts, error);
      const detail = error instanceof Error ? error.message : String(error);
      if (deadLettered) {
        console.error(
          `[worker] ${event.eventType} ${event.id} dead-lettered after ${MAX_ATTEMPTS} attempts: ${detail}`,
        );
      } else {
        console.warn(
          `[worker] ${event.eventType} ${event.id} failed (attempt ${event.attempts}): ${detail}`,
        );
      }
    }
  }

  return events.length;
}

export async function run(): Promise<void> {
  console.log("[worker] started");

  while (running) {
    try {
      activeBatch = runBatch();
      const handled = await activeBatch;
      activeBatch = null;
      // Only pause when there was nothing to do. A full batch means there is probably
      // more waiting, so go straight back for it.
      if (handled === 0) await sleep(IDLE_DELAY_MS);
    } catch (error) {
      activeBatch = null;
      // A failure here is the queue itself — the database is unreachable, say. Backing
      // off keeps a reconnect storm from making an outage worse.
      console.error("[worker] batch failed:", error);
      await sleep(5_000);
    }
  }

  console.log("[worker] stopped");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}

export async function shutdown(): Promise<void> {
  running = false;
  if (activeBatch) {
    try {
      await activeBatch;
    } catch {
      // Already logged inside runBatch.
    }
  }
  await closePool();
}

const isEntrypoint = process.argv[1]?.endsWith("worker.ts");
if (isEntrypoint) {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      console.log(`[worker] ${signal} received, finishing current batch`);
      void shutdown().then(() => process.exit(0));
    });
  }
  await run();
}
