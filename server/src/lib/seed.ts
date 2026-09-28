import { closePool, query, transaction } from "../db.ts";
import { generateImportAddress, issueSessionToken } from "./crypto.ts";

/**
 * Development seed.
 *
 * Builds the same journey the iOS app ships as sample data — Istanbul → Paris by air,
 * then Amsterdam, with the Paris → Amsterdam leg deliberately *missing* so the gap
 * detector has something real to find.
 */

const PLACES = [
  { city: "Istanbul", code: "IST", country: "Türkiye", lat: 41.2753, lon: 28.7519 },
  { city: "Paris", code: "CDG", country: "France", lat: 49.0097, lon: 2.5479 },
  { city: "Paris", code: "PNO", country: "France", lat: 48.8809, lon: 2.3553 },
  { city: "Amsterdam", code: "ASD", country: "Netherlands", lat: 52.3791, lon: 4.9003 },
];

export async function seed(): Promise<{ token: string; journeyId: string }> {
  return transaction(async (tx) => {
    const placeIds = new Map<string, string>();
    for (const p of PLACES) {
      const row = await tx.queryOne<{ id: string }>(
        `INSERT INTO places (city, code, country, latitude, longitude)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE SET city = EXCLUDED.city
         RETURNING id`,
        [p.city, p.code, p.country, p.lat, p.lon],
      );
      placeIds.set(p.code, row!.id);
    }

    const user = await tx.queryOne<{ id: string }>(
      `INSERT INTO users (email, display_name, locale, home_timezone, import_address)
       VALUES ($1, $2, 'en', 'Europe/Istanbul', $3)
       ON CONFLICT (email) WHERE deleted_at IS NULL DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
      ["dev@treyn.app", "Yiğit Yıldız", generateImportAddress()],
    );
    const userId = user!.id;

    const { token, hash } = issueSessionToken();
    await tx.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '30 days')`,
      [userId, hash],
    );

    // Migration 006 moved the key off transaction_id: a renewal arrives with a new
    // transaction id under the same original_transaction_id, so the latter is what
    // identifies the subscription. Seeding against the old column silently stopped
    // working the day that migration landed.
    await tx.query(
      `INSERT INTO entitlements
         (user_id, store, product_id, state, valid_until, transaction_id, original_transaction_id)
       VALUES ($1, 'apple', 'plus_monthly', 'active', now() + interval '30 days', $2, $2)
       ON CONFLICT (store, original_transaction_id) DO NOTHING`,
      [userId, `dev-${userId}`],
    );

    const journey = await tx.queryOne<{ id: string }>(
      `INSERT INTO journeys (owner_id, title) VALUES ($1, $2) RETURNING id`,
      [userId, "Paris and Amsterdam"],
    );
    const journeyId = journey!.id;

    // Istanbul → Paris.
    await tx.query(
      `INSERT INTO segments
         (owner_id, journey_id, mode, origin_id, destination_id,
          scheduled_departure, scheduled_departure_local, departure_timezone,
          scheduled_arrival, scheduled_arrival_local, arrival_timezone,
          carrier, service_code, evidence, source)
       VALUES ($1, $2, 'flight', $3, $4,
               '2026-10-18T06:15:00Z', '2026-10-18T09:15', 'Europe/Istanbul',
               '2026-10-18T10:05:00Z', '2026-10-18T12:05', 'Europe/Paris',
               'Turkish Airlines', 'TK 1827', 'document_supported', 'forwarded_email')`,
      [userId, journeyId, placeIds.get("IST"), placeIds.get("CDG")],
    );

    // Three nights in Paris.
    await tx.query(
      `INSERT INTO stays (owner_id, journey_id, property, place_id, check_in, check_out, evidence, source)
       VALUES ($1, $2, $3, $4, DATE '2026-10-18', DATE '2026-10-21', 'document_supported', 'forwarded_email')`,
      [userId, journeyId, "Hôtel des Grands Boulevards", placeIds.get("PNO")],
    );

    // Three nights in Amsterdam — but nothing records how the traveller got there.
    // This is the hole the gap detector should find.
    await tx.query(
      `INSERT INTO stays (owner_id, journey_id, property, place_id, check_in, check_out, evidence, source)
       VALUES ($1, $2, $3, $4, DATE '2026-10-21', DATE '2026-10-24', 'self_reported', 'manual')`,
      [userId, journeyId, "Hotel Casa Amsterdam", placeIds.get("ASD")],
    );

    // Amsterdam → Istanbul.
    await tx.query(
      `INSERT INTO segments
         (owner_id, journey_id, mode, origin_id, destination_id,
          scheduled_departure, scheduled_departure_local, departure_timezone,
          scheduled_arrival, scheduled_arrival_local, arrival_timezone,
          carrier, service_code, evidence, source)
       VALUES ($1, $2, 'flight', $3, $4,
               '2026-10-24T16:40:00Z', '2026-10-24T18:40', 'Europe/Amsterdam',
               '2026-10-24T20:55:00Z', '2026-10-24T23:55', 'Europe/Istanbul',
               'Turkish Airlines', 'TK 1952', 'document_supported', 'forwarded_email')`,
      [userId, journeyId, placeIds.get("ASD"), placeIds.get("IST")],
    );

    return { token, journeyId };
  });
}

if (process.argv[1]?.endsWith("seed.ts")) {
  try {
    await query("DELETE FROM users WHERE email = 'dev@treyn.app'");
    const { token, journeyId } = await seed();
    console.log(JSON.stringify({ token, journeyId }, null, 2));
  } finally {
    await closePool();
  }
}
