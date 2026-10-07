import { Hono } from "hono";
import { query, queryOne, transaction } from "../db.ts";
import { currentUser, effectiveEntitlement, liveEntitlements, requireAuth } from "../auth.ts";
import { generateCalendarToken, generateImportAddress, hashSessionToken } from "../lib/crypto.ts";
import { env } from "../env.ts";
import { familyView, leaveAllFamilies } from "../domain/family.ts";
import { AI_PROVIDER, hasAiConsent, setAiConsent } from "../domain/ai-consent.ts";
import { z } from "zod";
import { quotaPeriodFor, usedIn } from "../domain/quota-service.ts";
import { reconcileTravelAwards, travelStanding } from "../domain/travel-awards.ts";
import { walletAvailable } from "./wallet.ts";
import { memberNumberFor } from "../domain/member-number.ts";
import { normaliseDisplayName, normaliseLocale, setDisplayName } from "../domain/display-name.ts";
import { acceptTerms, hasAcceptedCurrentTerms, TERMS_VERSION } from "../domain/terms.ts";

/**
 * The account screen's own data.
 *
 * Everything this returns was previously typed into the app as a constant — a name, an
 * address, "11 of 30" — which looked right and described nobody. A settings screen is the
 * one place a person goes to check what is true about their account, so it is the worst
 * possible place to show a plausible invention.
 */
export const account = new Hono();

account.use("*", requireAuth);

account.get("/", async (c) => {
  const user = currentUser(c);

  const profile = await queryOne<{
    email: string;
    display_name: string | null;
    import_address: string;
    created_at: string;
    calendar_token: string | null;
    terms_version: string | null;
  }>(
    `SELECT email, display_name, import_address, created_at, calendar_token, terms_version
       FROM users WHERE id = $1`,
    [user.id],
  );
  if (!profile) return c.json({ error: "not_found" }, 404);

  // On a family's 777 this is the family's pool: the owner's allowance, on the owner's day.
  const quota = await quotaPeriodFor(user);
  const used = await usedIn(quota);
  const family = await familyView(user);

  // The same entitlement plan resolution chose, so the screen names what is actually
  // paying for the plan it shows.
  const entitlement = effectiveEntitlement(await liveEntitlements(user.id));
  // A subscription whose payment is being retried is still live, but its date has passed:
  // "Renews 1 September" on the 20th would be a claim about the past. Apple shows the
  // person its own billing-problem sheet; this just stops saying something untrue.
  const renewsAt =
    entitlement?.valid_until && new Date(entitlement.valid_until) > new Date()
      ? new Date(entitlement.valid_until).toISOString()
      : null;

  // Settled here, on the way to showing it. Nothing fires at the moment a flight lands,
  // so the card is brought up to date whenever somebody looks at it — which is the only
  // moment the answer matters. Idempotent, so a card opened twice costs nothing extra.
  await reconcileTravelAwards(user.id, user.plan);
  const status = await travelStanding(user.id);

  const [counts] = await query<{ journeys: string; segments: string; stays: string }>(
    `SELECT
       (SELECT count(*) FROM journeys WHERE owner_id = $1 AND deleted_at IS NULL) AS journeys,
       (SELECT count(*) FROM segments WHERE owner_id = $1 AND deleted_at IS NULL) AS segments,
       (SELECT count(*) FROM stays    WHERE owner_id = $1 AND deleted_at IS NULL) AS stays`,
    [user.id],
  );

  return c.json({
    email: profile.email,
    displayName: profile.display_name,
    termsAccepted: hasAcceptedCurrentTerms(profile.terms_version),
    // The number on the card, in the app and in Wallet alike.
    memberNumber: await memberNumberFor(user.id),
    importAddress: profile.import_address,
    memberSince: profile.created_at,
    plan: user.plan,
    // Named so the app can say "earned by inviting friends" rather than "Plus", which
    // would leave somebody wondering what they are paying for.
    // "family" when the plan is somebody else's 777: nothing of this person's own is
    // paying for it, and nothing of theirs renews.
    planSource: user.familyOwnerId
      ? "family"
      : entitlement?.store === "treyn" ? "referral" : entitlement ? "store" : "free",
    planRenewsAt: user.familyOwnerId ? null : renewsAt,
    quota: {
      used,
      allowance: quota.allowance,
      remaining: Math.max(0, quota.allowance - used),
      resetsOnDay: quota.anchorDay,
      periodStart: quota.period,
      sharedWithFamily: quota.accountId !== user.id || family.members.length > 0,
      firstMonth: quota.firstMonth,
    },
    family,
    archive: {
      journeys: Number(counts?.journeys ?? 0),
      records: Number(counts?.segments ?? 0) + Number(counts?.stays ?? 0),
    },
    // What this server can do for the account right now, so the app never offers a
    // button that only fails once pressed.
    capabilities: {
      wallet: walletAvailable(),
    },
    // Trips in the phone's own calendar. A Plus feature: `included` says whether this
    // plan has it, `url` whether it has been set up.
    calendar: {
      included: user.plan !== "member",
      url: profile.calendar_token ? calendarUrl(profile.calendar_token) : null,
    },
    // Whether bookings may be read by our AI provider, and which provider that is.
    aiConsent: { granted: await hasAiConsent(user.id), provider: AI_PROVIDER },
    status: {
      tier: status.tier,
      points: status.points,
      next: status.next,
      pointsToNext: status.pointsToNext,
      progress: status.progress,
    },
  });
});

function calendarUrl(token: string): string {
  return `${env().PUBLIC_API_URL}/v1/calendar/${token}.ics`;
}

/** Set up the calendar feed, or return the existing one. Plus. */
account.post("/calendar", async (c) => {
  const user = currentUser(c);
  if (user.plan === "member") return c.json({ error: "plus_required" }, 402);
  const row = await queryOne<{ calendar_token: string }>(
    `UPDATE users SET calendar_token = COALESCE(calendar_token, $2)
      WHERE id = $1 RETURNING calendar_token`,
    [user.id, generateCalendarToken()],
  );
  return c.json({ url: calendarUrl(row!.calendar_token) });
});

/**
 * A new address for the feed. Every subscription to the old one stops updating — the
 * answer to a link that ended up somewhere it should not have.
 */
account.post("/calendar/reset", async (c) => {
  const user = currentUser(c);
  if (user.plan === "member") return c.json({ error: "plus_required" }, 402);
  const row = await queryOne<{ calendar_token: string }>(
    `UPDATE users SET calendar_token = $2 WHERE id = $1 RETURNING calendar_token`,
    [user.id, generateCalendarToken()],
  );
  return c.json({ url: calendarUrl(row!.calendar_token) });
});

/** Turn the feed off. On any plan: stopping something must never need a subscription. */
account.delete("/calendar", async (c) => {
  const user = currentUser(c);
  await queryOne(`UPDATE users SET calendar_token = NULL WHERE id = $1 RETURNING id`, [user.id]);
  return c.json({ ok: true });
});

const Consent = z.object({ granted: z.boolean() });

/**
 * Give or withdraw permission to have bookings read by our AI provider. Withdrawing is
 * as easy as giving: bookings forwarded afterwards wait, unread, until it is given again.
 */
account.post("/ai-consent", async (c) => {
  const user = currentUser(c);
  const body = Consent.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request" }, 400);
  const { released } = await setAiConsent(user.id, body.data.granted);
  return c.json({ granted: body.data.granted, provider: AI_PROVIDER, released });
});

/**
 * Accept the Terms of Use and the Privacy Policy as they stand now: the version is ours to
 * name, never the app's, because the pages the person just opened are the live ones.
 */
account.post("/terms", async (c) => {
  const user = currentUser(c);
  await acceptTerms(user.id);
  return c.json({ termsAccepted: true, version: TERMS_VERSION });
});

const Name = z.object({
  displayName: z.string(),
  /** The phone's language, for printing the name in capitals; see `printedName`. */
  locale: z.string().optional(),
});

/**
 * The name on the card. Asked right after the first sign-in, changeable from the account
 * screen; `normaliseDisplayName` says what is tidied and what is refused.
 */
account.post("/name", async (c) => {
  const user = currentUser(c);
  const body = Name.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request" }, 400);
  const name = normaliseDisplayName(body.data.displayName);
  if (!name) return c.json({ error: "invalid_name" }, 400);
  await setDisplayName(user.id, name, normaliseLocale(body.data.locale));
  return c.json({ displayName: name });
});

/**
 * End this session on this device.
 *
 * Revokes the one token rather than every token the account has: signing out of a phone
 * must not sign somebody out of their iPad, and "sign out everywhere" is a different
 * button with a different meaning.
 */
account.post("/sign-out", async (c) => {
  const user = currentUser(c);
  const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";

  await query(
    `UPDATE sessions SET revoked_at = now()
      WHERE user_id = $1 AND token_hash = $2 AND revoked_at IS NULL`,
    [user.id, hashSessionToken(token)],
  );

  return c.json({ ok: true });
});

/**
 * Issue a new inbound address and retire the old one.
 *
 * The address is unguessable precisely so that nobody can post into somebody's archive,
 * which makes a leaked one a spam funnel aimed at one person. Replacing it has to be
 * something they can do themselves, immediately, rather than a support request.
 */
account.post("/import-address/reset", async (c) => {
  const user = currentUser(c);

  // Retried on the vanishingly unlikely collision rather than failing: the person asked
  // for a new address because the old one is a problem right now.
  for (let attempt = 0; attempt < 5; attempt++) {
    const address = generateImportAddress();
    const updated = await query<{ import_address: string }>(
      `UPDATE users SET import_address = $2
        WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM users WHERE import_address = $2)
        RETURNING import_address`,
      [user.id, address],
    );
    if (updated[0]) return c.json({ importAddress: updated[0].import_address });
  }
  return c.json({ error: "could_not_allocate" }, 503);
});

/**
 * Everything in the archive, as one JSON document.
 *
 * Promised on the website, and the promise is the point: an archive you cannot take with
 * you is not yours. Built from the same rows the app reads, so what comes out is what was
 * kept — not a summary of it.
 */
account.get("/export", async (c) => {
  const user = currentUser(c);

  const journeys = await query(
    `SELECT id, title, note, rating_trip, rating_stay, rating_travel, reviewed_at, created_at
       FROM journeys
      WHERE owner_id = $1 AND deleted_at IS NULL ORDER BY created_at`,
    [user.id],
  );

  const segments = await query(
    `SELECT s.id, s.journey_id, s.mode, s.carrier, s.service_code, s.evidence, s.source,
            to_char(s.scheduled_departure_local, 'YYYY-MM-DD"T"HH24:MI') AS departure_local,
            s.departure_timezone,
            to_char(s.scheduled_arrival_local,  'YYYY-MM-DD"T"HH24:MI') AS arrival_local,
            s.arrival_timezone,
            s.scheduled_departure, s.scheduled_arrival,
            o.city AS origin_city, o.code AS origin_code, o.country AS origin_country,
            d.city AS destination_city, d.code AS destination_code, d.country AS destination_country
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.owner_id = $1 AND s.deleted_at IS NULL
      ORDER BY s.scheduled_departure`,
    [user.id],
  );

  const stays = await query(
    `SELECT st.id, st.journey_id, st.property, st.check_in, st.check_out, st.evidence, st.source,
            p.city, p.code, p.country
       FROM stays st
       JOIN places p ON p.id = st.place_id
      WHERE st.owner_id = $1 AND st.deleted_at IS NULL
      ORDER BY st.check_in`,
    [user.id],
  );

  const filename = `treyn-archive-${new Date().toISOString().slice(0, 10)}.json`;
  c.header("Content-Disposition", `attachment; filename="${filename}"`);
  return c.json({
    exportedAt: new Date().toISOString(),
    // Named so a file opened in two years says what it is and what produced it.
    format: "treyn.archive.v1",
    account: { email: (await queryOne<{ email: string }>(
      `SELECT email FROM users WHERE id = $1`, [user.id]))?.email ?? null },
    journeys,
    segments,
    stays,
  });
});

/**
 * Delete the account and everything in it.
 *
 * Irreversible, and the app asks twice before calling it. Soft-deleted rather than removed
 * outright: `deleted_at` makes the account unreachable immediately — sign-in, imports and
 * inbound mail all stop — while leaving a window in which a person who deletes by mistake
 * can be helped. The tombstone is what schedules the rest.
 */
account.post("/delete", async (c) => {
  const user = currentUser(c);

  await transaction(async (tx) => {
    await tx.query(`UPDATE users SET deleted_at = now() WHERE id = $1`, [user.id]);
    // Out of any family at once: a member's seat is free, and an owner's family goes back
    // to their own plans rather than sharing an account that no longer exists.
    await leaveAllFamilies(tx, user.id);
    await tx.query(
      `UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
      [user.id],
    );
    await tx.query(
      `INSERT INTO deletion_tombstones (entity_type, entity_id, user_id)
       VALUES ('user', $1, $1)
       ON CONFLICT (entity_type, entity_id) DO NOTHING`,
      [user.id],
    );
  });

  return c.json({ ok: true });
});
