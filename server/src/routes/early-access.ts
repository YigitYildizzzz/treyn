import { Hono } from "hono";
import { z } from "zod";
import { queryOne } from "../db.ts";
import { env } from "../env.ts";
import { InboundRejected, verifySignature } from "../ingest/email.ts";
import { sendTeamNote } from "../lib/mail.ts";

/**
 * Early-access signups, forwarded by the website.
 *
 * The site has no database of its own, and its function log is kept for hours, so this is
 * where the list lives. Only the website can write here: every request is signed with a
 * secret the two share, over the raw body, with a timestamp — the same scheme as the
 * inbound-email webhook, checked before anything is parsed.
 */
export const earlyAccess = new Hono();

/** More than this in an hour is somebody filling the form in a loop, not interest. */
const HOURLY_LIMIT = 300;

const Signup = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email().max(160),
  updates: z.boolean(),
  youtube: z.string().trim().max(120).optional(),
  instagram: z.string().trim().max(120).optional(),
  tiktok: z.string().trim().max(120).optional(),
});

earlyAccess.post("/", async (c) => {
  const secret = env().EARLY_ACCESS_SECRET;
  if (!secret) return c.json({ error: "not_configured" }, 503);

  const raw = await c.req.text();
  try {
    verifySignature({
      rawBody: raw,
      signature: c.req.header("x-treyn-signature") ?? "",
      timestamp: c.req.header("x-treyn-timestamp") ?? "",
      secret,
    });
  } catch (error) {
    return c.json({ error: error instanceof InboundRejected ? error.code : "bad_signature" }, 401);
  }

  let parsed: z.infer<typeof Signup>;
  try {
    parsed = Signup.parse(JSON.parse(raw));
  } catch {
    return c.json({ error: "invalid_request" }, 400);
  }

  const recent = await queryOne<{ count: number }>(
    `SELECT count(*)::int AS count FROM early_access WHERE created_at > now() - interval '1 hour'`,
  );
  if ((recent?.count ?? 0) >= HOURLY_LIMIT) return c.json({ error: "rate_limited" }, 429);

  const handle = (value: string | undefined) => (value ? value : null);
  const row = await queryOne<{ created: boolean }>(
    `INSERT INTO early_access (email, name, wants_updates, youtube, instagram, tiktok)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (email) DO UPDATE
        SET name = EXCLUDED.name,
            wants_updates = EXCLUDED.wants_updates,
            youtube = COALESCE(EXCLUDED.youtube, early_access.youtube),
            instagram = COALESCE(EXCLUDED.instagram, early_access.instagram),
            tiktok = COALESCE(EXCLUDED.tiktok, early_access.tiktok),
            updated_at = now()
     RETURNING (xmax = 0) AS created`,
    [parsed.email, parsed.name, parsed.updates, handle(parsed.youtube), handle(parsed.instagram),
     handle(parsed.tiktok)],
  );

  // Told, if somebody asked to be told. Stored first, so a mail outage costs a note and
  // never the signup.
  const notify = env().EARLY_ACCESS_NOTIFY;
  if (notify && row?.created) {
    const handles = [["YouTube", parsed.youtube], ["Instagram", parsed.instagram], ["TikTok", parsed.tiktok]]
      .filter(([, value]) => value)
      .map(([site, value]) => `${site}: ${value}`);
    await sendTeamNote(
      notify,
      `Early access: ${parsed.name}${handles.length ? " (creator)" : ""}`,
      [`Name:    ${parsed.name}`, `Email:   ${parsed.email}`, `Updates: ${parsed.updates ? "yes" : "no"}`,
       ...handles].join("\n"),
      parsed.email,
    );
  }

  return c.json({ ok: true, created: row?.created ?? false });
});
