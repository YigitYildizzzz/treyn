import pg from "pg";
import { env } from "./env.ts";

/**
 * Postgres access.
 *
 * Every query goes through here so that parameterisation is the only way to pass a value
 * — there is deliberately no string-building helper to reach for.
 */

// Return DATE columns as plain 'YYYY-MM-DD' strings rather than JS Dates. A hotel
// check-in is a calendar date; letting node-postgres turn it into a Date in the server's
// local zone is how a check-in silently moves a day backwards.
pg.types.setTypeParser(1082, (value: string) => value);
// int8 as a number. Safe for ledger minor units and row counts at any realistic scale,
// and avoids leaking BigInt into JSON serialisation.
pg.types.setTypeParser(20, (value: string) => Number(value));

let poolInstance: pg.Pool | null = null;

/**
 * TLS for the connection, and nothing implicit about it.
 *
 * Inside a hosting provider's private network the database is reached over a link that is
 * already isolated, and no TLS is configured. Reaching the same database from outside goes
 * through a public proxy, which usually presents a certificate that chains to nothing a
 * client can verify.
 *
 * Both of those are normal, but "trust any certificate" must never be the default, because
 * a misconfiguration would then silently downgrade production instead of failing. So it is
 * opt-in per connection: `DATABASE_SSL=no-verify` for a proxy, `DATABASE_SSL=verify` when
 * there is a real chain to check.
 */
function sslSetting(): pg.PoolConfig["ssl"] {
  switch (process.env.DATABASE_SSL) {
    case "verify":
      return { rejectUnauthorized: true };
    case "no-verify":
      // Encrypted, but unauthenticated. Only for a provider proxy on a trusted URL.
      return { rejectUnauthorized: false };
    default:
      return undefined;
  }
}

export function pool(): pg.Pool {
  if (!poolInstance) {
    poolInstance = new pg.Pool({
      connectionString: env().DATABASE_URL,
      ssl: sslSetting(),
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }
  return poolInstance;
}

export async function closePool(): Promise<void> {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
  }
}

export type Params = ReadonlyArray<unknown>;

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: Params = [],
): Promise<T[]> {
  const result = await pool().query<T>(text, params as unknown[]);
  return result.rows;
}

export async function queryOne<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: Params = [],
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

export interface Tx {
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: Params): Promise<T[]>;
  queryOne<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: Params): Promise<T | null>;
}

/**
 * Run `fn` inside a transaction.
 *
 * The outbox pattern depends on this: a data change and the event announcing it are
 * written together or not at all, so a crash between them is not a possible state.
 */
export async function transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  const tx: Tx = {
    async query(text, params = []) {
      const r = await client.query(text, params as unknown[]);
      return r.rows;
    },
    async queryOne(text, params = []) {
      const r = await client.query(text, params as unknown[]);
      return r.rows[0] ?? null;
    },
  };
  try {
    await client.query("BEGIN");
    const result = await fn(tx);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Write a domain event. Always called inside the same transaction as the change it
 * describes — never afterwards, and never from a different connection.
 */
export async function emit(
  tx: Tx,
  event: {
    aggregateId: string;
    type: string;
    payload: Record<string, unknown>;
    correlationId?: string;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO outbox (aggregate_id, event_type, payload, correlation_id)
     VALUES ($1, $2, $3, $4)`,
    [event.aggregateId, event.type, JSON.stringify(event.payload), event.correlationId ?? null],
  );
}
