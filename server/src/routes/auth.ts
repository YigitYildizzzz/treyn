import { Hono } from "hono";
import { emailIdentity } from "../domain/referrals.ts";
import { z } from "zod";
import { query, queryOne, transaction } from "../db.ts";
import { env } from "../env.ts";
import {
  generateImportAddress,
  hashLoginCode,
  issueLoginCode,
  issueSessionToken,
} from "../lib/crypto.ts";
import { canSendMail, MailNotSent, sendLoginCode } from "../lib/mail.ts";
import { hasAcceptedCurrentTerms } from "../domain/terms.ts";

/**
 * Sign in by emailed code.
 *
 * There are no passwords. Reaching the mailbox is the proof, which is also the promise
 * the website makes, so the whole surface is two calls: ask for a code, then present it.
 *
 * Three rules shape everything below:
 *
 *   1. `/request` answers the same way whether or not the address has an account. An
 *      endpoint that says "no such user" is a free membership oracle for anyone with a
 *      list of addresses.
 *   2. The account is created on *verify*, never on request. Otherwise a stranger could
 *      fill the users table with addresses that never asked for anything.
 *   3. A code is six digits, so its safety is entirely in the limits: it dies after five
 *      wrong guesses, expires in fifteen minutes, and works once.
 */

export const auth = new Hono();

const CODE_TTL_MINUTES = 15;
const MAX_ATTEMPTS = 5;
/** Codes per address per hour. Enough for a mistyped address, not enough to bomb an inbox. */
const MAX_REQUESTS_PER_HOUR = 5;

const SESSION_DAYS = 90;

const requestSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(160),
});

const verifySchema = z.object({
  email: z.string().trim().toLowerCase().email().max(160),
  code: z.string().trim().regex(/^\d{6}$/, "A code is six digits"),
});

auth.post("/request", async (c) => {
  if (!canSendMail()) {
    console.error(
      "[auth] RESEND_API_KEY and MAIL_FROM are not set; nobody can sign in until they are.",
    );
    return c.json({ error: "not_configured" }, 503);
  }

  const parsed = requestSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) {
    return c.json({ error: "invalid_email" }, 400);
  }
  const { email } = parsed.data;

  // Counted per address rather than per IP: the thing being protected is somebody else's
  // inbox, and an attacker rotating IPs would still be mailing the same person.
  const recent = await queryOne<{ count: number }>(
    `SELECT count(*)::int AS count FROM login_codes
      WHERE email = $1 AND created_at > now() - interval '1 hour'`,
    [email],
  );
  if ((recent?.count ?? 0) >= MAX_REQUESTS_PER_HOUR) {
    // Still a 200 body shape the client can handle, but an explicit code so the app can
    // say something useful rather than pretending a mail is on its way.
    return c.json({ error: "too_many_requests" }, 429);
  }

  // App Review's demo account: the code is the configured one, and nothing is mailed. It
  // goes through the same row as any other code, so it gets the same limits — five
  // guesses, fifteen minutes, once — and six fixed digits stay as hard to guess as six
  // random ones.
  const review = reviewAccount();
  if (review && email === review.email) {
    await query(
      `INSERT INTO login_codes (email, code_hash, expires_at, request_ip)
       VALUES ($1, $2, now() + ($3 || ' minutes')::interval, $4)`,
      [email, hashLoginCode(email, review.code), String(CODE_TTL_MINUTES),
       clientNetwork(c.req.header("x-forwarded-for"))],
    );
    return c.json({ ok: true, expiresInMinutes: CODE_TTL_MINUTES });
  }

  const { code, hash } = issueLoginCode(email);

  await query(
    `INSERT INTO login_codes (email, code_hash, expires_at, request_ip)
     VALUES ($1, $2, now() + ($3 || ' minutes')::interval, $4)`,
    [email, hash, String(CODE_TTL_MINUTES), clientNetwork(c.req.header("x-forwarded-for"))],
  );

  try {
    await sendLoginCode(email, code);
  } catch (error) {
    // The row stays: a provider hiccup should not also burn the user's rate limit budget
    // for the retry they are about to make. But say so plainly, because "check your
    // inbox" when nothing was sent is the worst possible answer.
    // The provider's own words, not just our category for them. "rejected" alone sends
    // the next person hunting through dashboards; "domain not verified" ends it.
    const kind = error instanceof MailNotSent ? error.code : "unknown";
    console.error(`[auth] could not send sign-in code (${kind}): ${(error as Error).message}`);
    return c.json({ error: "mail_failed" }, 502);
  }

  return c.json({ ok: true, expiresInMinutes: CODE_TTL_MINUTES });
});

auth.post("/verify", async (c) => {
  const parsed = verifySchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) {
    return c.json({ error: "invalid_code" }, 400);
  }
  const { email, code } = parsed.data;

  const row = await queryOne<{ id: string; attempts: number }>(
    `SELECT id, attempts FROM login_codes
      WHERE email = $1 AND consumed_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC LIMIT 1`,
    [email],
  );

  // No live code and a wrong code are the same answer on purpose: distinguishing them
  // tells an attacker which addresses have someone signing in right now.
  if (!row) return c.json({ error: "invalid_code" }, 401);

  if (row.attempts >= MAX_ATTEMPTS) {
    await query(`UPDATE login_codes SET consumed_at = now() WHERE id = $1`, [row.id]);
    return c.json({ error: "invalid_code" }, 401);
  }

  const expected = hashLoginCode(email, code);
  const match = await queryOne<{ id: string }>(
    `SELECT id FROM login_codes WHERE id = $1 AND code_hash = $2`,
    [row.id, expected],
  );

  if (!match) {
    await query(`UPDATE login_codes SET attempts = attempts + 1 WHERE id = $1`, [row.id]);
    return c.json({ error: "invalid_code" }, 401);
  }

  const result = await transaction(async (tx) => {
    // Consume first, inside the transaction. Two devices racing the same code must not
    // both come away with a session.
    const consumed = await tx.queryOne<{ id: string }>(
      `UPDATE login_codes SET consumed_at = now()
        WHERE id = $1 AND consumed_at IS NULL
        RETURNING id`,
      [row.id],
    );
    if (!consumed) return null;

    let user = await tx.queryOne<{
      id: string;
      display_name: string | null;
      import_address: string;
      terms_version: string | null;
    }>(
      `SELECT id, display_name, import_address, terms_version FROM users
        WHERE email = $1 AND deleted_at IS NULL`,
      [email],
    );

    if (!user) {
      // First sign-in is the sign-up. Nothing was created while the code was in flight.
      user = await tx.queryOne(
        `INSERT INTO users (email, locale, home_timezone, import_address, email_identity)
         VALUES ($1, 'en', 'Europe/Istanbul', $2, $3)
         RETURNING id, display_name, import_address, terms_version`,
        // The normalised mailbox is written at creation, not computed later: referral
        // eligibility asks whether two accounts share an inbox, and that question has to
        // be answerable about an account made a year ago.
        [email, generateImportAddress(), emailIdentity(email)],
      );
    }
    if (!user) throw new Error("could not resolve a user for a verified code");

    const { token, hash } = issueSessionToken();
    await tx.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + ($3 || ' days')::interval)`,
      [user.id, hash, String(SESSION_DAYS)],
    );

    return { token, user };
  });

  if (!result) return c.json({ error: "invalid_code" }, 401);

  return c.json({
    token: result.token,
    user: {
      id: result.user.id,
      email,
      displayName: result.user.display_name,
      importAddress: result.user.import_address,
      // So the app knows at once whether to ask before it opens.
      termsAccepted: hasAcceptedCurrentTerms(result.user.terms_version),
    },
  });
});

/**
 * The network an attempt came from, without the host.
 *
 * Abuse investigation needs to tell one source from another; it does not need to identify
 * a person's home connection, and keeping the full address would mean keeping personal
 * data for a job that a /24 does just as well.
 */
function clientNetwork(forwardedFor: string | undefined): string | null {
  const first = forwardedFor?.split(",")[0]?.trim();
  if (!first) return null;
  if (first.includes(":")) {
    // IPv6: keep the routing prefix only.
    return first.split(":").slice(0, 3).join(":") + "::/48";
  }
  const octets = first.split(".");
  if (octets.length !== 4) return null;
  return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
}

/** The demo account App Review signs in with, when one is configured. */
function reviewAccount(): { email: string; code: string } | null {
  const { REVIEW_EMAIL: email, REVIEW_CODE: code } = env();
  return email && code ? { email, code } : null;
}

/** Retention: a code is useless once it has expired, so it is not kept as a record. */
export async function pruneLoginCodes(): Promise<number> {
  const rows = await query<{ id: string }>(
    `DELETE FROM login_codes WHERE created_at < now() - interval '24 hours' RETURNING id`,
  );
  return rows.length;
}

export const AUTH_LIMITS = {
  CODE_TTL_MINUTES,
  MAX_ATTEMPTS,
  MAX_REQUESTS_PER_HOUR,
  SESSION_DAYS,
} as const;
