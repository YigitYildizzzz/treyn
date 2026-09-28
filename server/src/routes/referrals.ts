import { Hono } from "hono";
import { z } from "zod";
import { queryOne, transaction } from "../db.ts";
import { currentUser, requireAuth } from "../auth.ts";
import { attachReferral, referralSummary } from "../domain/referral-service.ts";
import {
  REFERRAL_POINTS,
  REFERRALS_PER_FREE_MONTH,
  normaliseInviteCode,
} from "../domain/referrals.ts";

/**
 * Invitations.
 *
 * Two endpoints and no more: what my code is and how I am doing, and here is the code
 * somebody gave me. Everything that decides a reward happens on the import path instead,
 * where the evidence is — a client that could ask to be paid is a client that will.
 */
export const referrals = new Hono();

referrals.use("*", requireAuth);

referrals.get("/", async (c) => {
  const user = currentUser(c);
  const summary = await transaction((tx) => referralSummary(tx, user.id));
  // A code is added before the first trip or not at all (see attachReferral), so the app
  // only offers the field while that is still possible.
  const open = await queryOne<{ can: boolean }>(
    `SELECT NOT EXISTS (SELECT 1 FROM journeys WHERE owner_id = $1)
        AND NOT EXISTS (SELECT 1 FROM referrals WHERE invitee_id = $1) AS can`,
    [user.id],
  );

  return c.json({
    ...summary,
    canEnterCode: open?.can ?? false,
    // Sent with the numbers so the app never has to hardcode the rules — and so the two
    // can never drift into telling a person different things.
    rules: {
      pointsPerReferral: REFERRAL_POINTS,
      referralsPerFreeMonth: REFERRALS_PER_FREE_MONTH,
      qualifies:
        "A friend counts once they archive their first trip from a real booking confirmation.",
    },
  });
});

const Claim = z.object({ code: z.string().min(4).max(32) });

referrals.post("/claim", async (c) => {
  const user = currentUser(c);
  const body = Claim.safeParse(await c.req.json().catch(() => null));
  if (!body.success) {
    return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
  }

  const code = normaliseInviteCode(body.data.code);
  const result = await transaction((tx) => attachReferral(tx, user.id, code));

  if (result.attached) return c.json({ attached: true });

  // Each refusal says which one it is, because every one of them is something the person
  // can act on, and "that did not work" is not an answer to any of them.
  const status = result.reason === "unknown_code" ? 404 : 409;
  return c.json({ attached: false, reason: result.reason }, status);
});
