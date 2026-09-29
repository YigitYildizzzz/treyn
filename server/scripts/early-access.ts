/**
 * The early-access list, as CSV, oldest first: who to send TestFlight invitations to.
 *
 * Run where the database is: `railway ssh --service api -- node scripts/early-access.ts`.
 * Pass --not-invited for only those still waiting.
 */
import { closePool, query } from "../src/db.ts";

const onlyWaiting = process.argv.includes("--not-invited");
const rows = await query<{
  email: string; name: string; wants_updates: boolean;
  youtube: string | null; instagram: string | null; tiktok: string | null;
  created_at: Date; invited_at: Date | null;
}>(
  `SELECT email, name, wants_updates, youtube, instagram, tiktok, created_at, invited_at
     FROM early_access
    ${onlyWaiting ? "WHERE invited_at IS NULL" : ""}
    ORDER BY created_at`,
);

const cell = (value: unknown) => {
  const text = value instanceof Date ? value.toISOString() : String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
console.log("email,name,updates,youtube,instagram,tiktok,asked,invited");
for (const r of rows) {
  console.log([r.email, r.name, r.wants_updates, r.youtube, r.instagram, r.tiktok, r.created_at, r.invited_at]
    .map(cell).join(","));
}
await closePool();
