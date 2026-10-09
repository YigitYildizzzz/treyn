/**
 * App Review's demo account, with a year of travel in it.
 *
 * A reviewer signing in to an empty archive sees a list with nothing in it and a map with
 * nothing on it, and has to take our word for the rest. So the account comes with three
 * trips, stored through the same pipeline a confirmed booking goes through — flights, a
 * train, hotels, one trip still to come — and counted like any booked travel.
 *
 * Dates are set from the day it runs, so there is always something behind and something
 * ahead. Runs at every boot while REVIEW_EMAIL is set, and does something only when the
 * account has no trips: a reviewer who deletes everything leaves it full for the next.
 */
import { closePool, transaction } from "../src/db.ts";
import { emailIdentity } from "../src/domain/referrals.ts";
import { env } from "../src/env.ts";
import { materialise, type ConfirmedRecord } from "../src/ingest/pipeline.ts";
import { generateImportAddress } from "../src/lib/crypto.ts";

type Trip = { title: string; records: ConfirmedRecord[] };

/** YYYY-MM-DD, `days` from `now`. */
function day(now: Date, days: number): string {
  return new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

function flight(
  from: string, to: string, service: string,
  departs: string, arrives: string,
): ConfirmedRecord {
  return {
    kind: "segment", mode: "flight",
    originCity: null, originCode: from, destinationCity: null, destinationCode: to,
    departureLocal: departs, arrivalLocal: arrives,
    carrier: "Turkish Airlines", serviceCode: service, cabinClass: "economy",
  };
}

function train(from: string, to: string, service: string, departs: string, arrives: string): ConfirmedRecord {
  return {
    kind: "segment", mode: "train",
    originCity: from, destinationCity: to,
    departureLocal: departs, arrivalLocal: arrives,
    carrier: "Trenitalia", serviceCode: service, cabinClass: "standard",
  };
}

function stay(property: string, city: string, checkIn: string, checkOut: string): ConfirmedRecord {
  return { kind: "stay", mode: "stay", property, destinationCity: city, checkIn, checkOut };
}

export function demoTrips(now: Date = new Date()): Trip[] {
  const lisbon = -130;
  const italy = -60;
  const tokyo = 40;
  return [
    {
      title: "Lisbon",
      records: [
        flight("IST", "LIS", "TK1759", `${day(now, lisbon)}T08:45`, `${day(now, lisbon)}T11:50`),
        stay("Hotel Avenida Palace", "Lisbon", day(now, lisbon), day(now, lisbon + 4)),
        flight("LIS", "IST", "TK1760", `${day(now, lisbon + 4)}T12:55`, `${day(now, lisbon + 4)}T19:05`),
      ],
    },
    {
      title: "Rome and Florence",
      records: [
        flight("IST", "FCO", "TK1861", `${day(now, italy)}T09:00`, `${day(now, italy)}T10:35`),
        train("Rome", "Florence", "9531", `${day(now, italy + 3)}T10:15`, `${day(now, italy + 3)}T11:51`),
        stay("Hotel Lungarno", "Florence", day(now, italy + 3), day(now, italy + 6)),
        train("Florence", "Rome", "9544", `${day(now, italy + 6)}T09:10`, `${day(now, italy + 6)}T10:46`),
        flight("FCO", "IST", "TK1862", `${day(now, italy + 6)}T13:35`, `${day(now, italy + 6)}T17:05`),
      ],
    },
    {
      title: "Tokyo",
      records: [
        flight("IST", "HND", "TK198", `${day(now, tokyo)}T01:25`, `${day(now, tokyo)}T18:50`),
        stay("Hotel Gracery Shinjuku", "Tokyo", day(now, tokyo), day(now, tokyo + 7)),
        flight("HND", "IST", "TK199", `${day(now, tokyo + 7)}T21:30`, `${day(now, tokyo + 8)}T05:05`),
      ],
    },
  ];
}

export async function seedReviewAccount(): Promise<"not_configured" | "already_seeded" | "seeded"> {
  const email = env().REVIEW_EMAIL;
  if (!email) return "not_configured";

  return transaction(async (tx) => {
    let user = await tx.queryOne<{ id: string }>(
      `SELECT id FROM users WHERE email = $1 AND deleted_at IS NULL`,
      [email],
    );
    if (!user) {
      user = await tx.queryOne<{ id: string }>(
        `INSERT INTO users (email, display_name, locale, home_timezone, import_address, email_identity)
         VALUES ($1, 'Demo Traveller', 'en', 'Europe/Istanbul', $2, $3)
         RETURNING id`,
        [email, generateImportAddress(), emailIdentity(email)],
      );
    }
    if (!user) throw new Error("could not create the review account");

    const any = await tx.queryOne(
      `SELECT 1 FROM journeys WHERE owner_id = $1 AND deleted_at IS NULL LIMIT 1`,
      [user.id],
    );
    if (any) return "already_seeded";

    for (const trip of demoTrips()) {
      const result = await materialise(tx, {
        userId: user.id,
        importJobId: null,
        source: "forwarded_email",
        records: trip.records,
        // Named the way every other trip is, "Istanbul – Lisbon", rather than by hand:
        // the reviewer should see the archive a traveller would.
      });
      if (result.skipped.length > 0) {
        throw new Error(`demo trip ${trip.title} lost records: ${result.skipped.map((s) => s.reason).join("; ")}`);
      }
    }
    return "seeded";
  });
}

const isEntrypoint = process.argv[1]?.endsWith("seed-review.ts");
if (isEntrypoint) {
  try {
    const outcome = await seedReviewAccount();
    if (outcome !== "not_configured") console.log(`[review] demo account ${outcome.replace("_", " ")}`);
  } catch (error) {
    // The API still starts: a reviewer seeing an empty archive is a smaller problem than
    // an API that is down for everybody.
    console.error("[review] could not fill the demo account:", (error as Error).message);
  } finally {
    await closePool();
  }
}
