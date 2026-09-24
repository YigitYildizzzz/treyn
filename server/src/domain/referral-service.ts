/**
 * Applying the referral rules to the database.
 *
 * The rules themselves live in `referrals.ts` as pure functions; this file is only the
 * part that looks things up and writes the result down. Keeping the two apart is what
 * makes the rules testable without a database, and it means a change to a query cannot
 * quietly change who gets paid.
 *
 * Everything here runs inside the caller's transaction. A reward that is half-written —
 * points awarded, locator not recorded — is a reward that can be claimed twice.
 */
import { randomBytes } from "node:crypto";
import type { Tx } from "../db.ts";
import { locatorHmac, travellerNameHmac } from "../lib/crypto.ts";
import {
  MAX_REWARDED_PER_YEAR,
  REFERRAL_POINTS,
  REFERRAL_PRODUCT_ID,
  REFERRAL_RULE_VERSION,
  REFERRAL_STORE,
  REFERRALS_PER_FREE_MONTH,
  emailIdentity,
  formatInviteCode,
  monthsEarned,
  qualify,
  type QualificationFacts,
} from "./referrals.ts";

/**
 * The invite code for an account, minted on first request.
 *
 * Generated rather than derived from the user id: a code you can compute from something
 * public is a code anybody can compute for anybody.
 */
export async function inviteCodeFor(tx: Tx, userId: string): Promise<string> {
  const existing = await tx.query<{ invite_code: string | null }>(
    `SELECT invite_code FROM users WHERE id = $1`,
    [userId],
  );
  const current = existing[0]?.invite_code;
  if (current) return current;

  // Collisions are vanishingly unlikely at 40 bits, but "unlikely" is not "handled", and
  // the failure mode is handing two people the same code.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = formatInviteCode(randomBytes(8));
    const written = await tx.query<{ invite_code: string }>(
      `UPDATE users SET invite_code = $2
        WHERE id = $1 AND invite_code IS NULL
          AND NOT EXISTS (SELECT 1 FROM users WHERE invite_code = $2)
        RETURNING invite_code`,
      [userId, code],
    );
    if (written[0]) return written[0].invite_code;

    // Lost a race with a concurrent request for the same account: whatever landed is the
    // code, and it is as good as the one we were about to write.
    const now = await tx.query<{ invite_code: string | null }>(
      `SELECT invite_code FROM users WHERE id = $1`,
      [userId],
    );
    if (now[0]?.invite_code) return now[0].invite_code;
  }
  throw new Error("could not mint an invite code");
}

/**
 * Record that one account arrived through another's invitation.
 *
 * Attaching is not earning: this only says who to credit if the new account ever files a
 * real trip. It is refused once the invitee has archived anything, because an invite code
 * entered after the fact is somebody backfilling credit for a user they did not bring.
 */
export async function attachReferral(
  tx: Tx,
  inviteeId: string,
  code: string,
): Promise<{ attached: boolean; reason?: string }> {
  const inviter = await tx.query<{ id: string }>(
    `SELECT id FROM users WHERE invite_code = $1 AND deleted_at IS NULL`,
    [code],
  );
  if (!inviter[0]) return { attached: false, reason: "unknown_code" };
  if (inviter[0].id === inviteeId) return { attached: false, reason: "self_referral" };

  const already = await tx.query(
    `SELECT 1 FROM journeys WHERE owner_id = $1 LIMIT 1`,
    [inviteeId],
  );
  if (already[0]) return { attached: false, reason: "already_travelling" };

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO referrals (inviter_id, invitee_id)
     VALUES ($1, $2)
     ON CONFLICT (invitee_id) DO NOTHING
     RETURNING id`,
    [inviter[0].id, inviteeId],
  );
  return inserted[0]
    ? { attached: true }
    : { attached: false, reason: "already_referred" };
}

/** Keep the normalised mailbox current. Called wherever an account is created. */
export async function recordEmailIdentity(
  tx: Tx,
  userId: string,
  email: string,
): Promise<void> {
  await tx.query(`UPDATE users SET email_identity = $2 WHERE id = $1`, [
    userId,
    emailIdentity(email),
  ]);
}

export interface SettleOutcome {
  settled: boolean;
  reason?: string;
  pointsAwarded?: number;
  monthGranted?: boolean;
}

/**
 * Decide a pending referral, once, when the invited account files its first real trip.
 *
 * Called after the records have been materialised, inside the same transaction, so a
 * reward and the trip that earned it either both exist or neither does.
 */
export async function settleReferral(
  tx: Tx,
  inviteeId: string,
  /** The server's own parse of the document. Never the client's confirm payload. */
  draftRecords: Array<{ bookingReference?: string | null; travellerName?: string | null }>,
): Promise<SettleOutcome> {
  const pending = await tx.query<{ id: string; inviter_id: string }>(
    `SELECT id, inviter_id FROM referrals
      WHERE invitee_id = $1 AND state = 'joined'
      FOR UPDATE`,
    [inviteeId],
  );
  const referral = pending[0];
  if (!referral) return { settled: false, reason: "no_pending_referral" };

  const evidence = draftRecords.find((r) => r.bookingReference && r.travellerName);
  const locator = evidence?.bookingReference
    ? locatorHmac(evidence.bookingReference)
    : null;
  const traveller = evidence?.travellerName
    ? travellerNameHmac(evidence.travellerName)
    : null;

  const facts = await gatherFacts(tx, {
    referralId: referral.id,
    inviterId: referral.inviter_id,
    inviteeId,
    locator,
    traveller,
  });

  const verdict = qualify(facts);
  if (!verdict.ok) {
    await tx.query(
      `UPDATE referrals SET state = 'rejected', reject_reason = $2 WHERE id = $1`,
      [referral.id, verdict.reason],
    );
    return { settled: false, reason: verdict.reason };
  }

  // Claim the booking and the traveller before paying. If either insert loses a race with
  // a concurrent settlement, the primary key refuses it and nobody is paid twice.
  await tx.query(
    `INSERT INTO referral_locators (locator_hmac, referral_id) VALUES ($1, $2)`,
    [locator, referral.id],
  );
  await tx.query(
    `INSERT INTO referral_travellers (inviter_id, name_hmac, referral_id)
     VALUES ($1, $2, $3)`,
    [referral.inviter_id, traveller, referral.id],
  );

  await tx.query(
    `UPDATE referrals SET state = 'qualified', qualified_at = now(), reject_reason = NULL
      WHERE id = $1`,
    [referral.id],
  );

  // The unique key on (user_id, source_event_id, rule_version) is what makes this safe to
  // replay: the referral id is the source event, so a retried worker cannot pay twice.
  await tx.query(
    `INSERT INTO membership_events (user_id, event_type, source_event_id, rule_version, points, evidence_snapshot)
     VALUES ($1, 'referral.qualified', $2, $3, $4, $5)
     ON CONFLICT (user_id, source_event_id, rule_version) DO NOTHING`,
    [
      referral.inviter_id,
      referral.id,
      REFERRAL_RULE_VERSION,
      REFERRAL_POINTS,
      JSON.stringify({ inviteeId, qualifiedAt: new Date().toISOString() }),
    ],
  );

  const monthGranted = await grantMonthIfEarned(tx, referral.inviter_id);

  return { settled: true, pointsAwarded: REFERRAL_POINTS, monthGranted };
}

async function gatherFacts(
  tx: Tx,
  input: {
    referralId: string;
    inviterId: string;
    inviteeId: string;
    locator: string | null;
    traveller: string | null;
  },
): Promise<QualificationFacts> {
  const mailboxes = await tx.query<{ id: string; email_identity: string | null; email: string }>(
    `SELECT id, email_identity, email FROM users WHERE id = ANY($1::uuid[])`,
    [[input.inviterId, input.inviteeId]],
  );
  const mailbox = (id: string) => {
    const row = mailboxes.find((r) => r.id === id);
    // Falls back to normalising on the spot for accounts created before the column
    // existed, so an old inviter is judged by the same rule as a new one.
    return row ? (row.email_identity ?? emailIdentity(row.email)) : "";
  };

  const [locatorSeen] = input.locator
    ? await tx.query(`SELECT 1 FROM referral_locators WHERE locator_hmac = $1`, [input.locator])
    : [undefined];

  const [travellerSeen] = input.traveller
    ? await tx.query(
        `SELECT 1 FROM referral_travellers WHERE inviter_id = $1 AND name_hmac = $2`,
        [input.inviterId, input.traveller],
      )
    : [undefined];

  const [recent] = await tx.query<{ count: string }>(
    `SELECT count(*) AS count FROM referrals
      WHERE inviter_id = $1 AND state = 'qualified'
        AND qualified_at > now() - interval '1 year'`,
    [input.inviterId],
  );

  return {
    inviterId: input.inviterId,
    inviteeId: input.inviteeId,
    inviterMailbox: mailbox(input.inviterId),
    inviteeMailbox: mailbox(input.inviteeId),
    travellerNameHmac: input.traveller,
    locatorHmac: input.locator,
    travellerAlreadyCounted: Boolean(travellerSeen),
    locatorAlreadyClaimed: Boolean(locatorSeen),
    rewardedInLastYear: Number(recent?.count ?? 0),
  };
}

/**
 * Grant a month of Plus once a set of invitations is complete.
 *
 * Granted months are counted against qualified referrals rather than tracked separately,
 * so the arithmetic is self-correcting: if a month somehow failed to be written, the next
 * qualified referral notices the shortfall and issues it.
 */
async function grantMonthIfEarned(tx: Tx, inviterId: string): Promise<boolean> {
  const [qualified] = await tx.query<{ count: string }>(
    `SELECT count(*) AS count FROM referrals WHERE inviter_id = $1 AND state = 'qualified'`,
    [inviterId],
  );
  const earned = monthsEarned(Number(qualified?.count ?? 0));

  const [granted] = await tx.query<{ count: string }>(
    `SELECT count(*) AS count FROM entitlements
      WHERE user_id = $1 AND store = $2 AND product_id = $3`,
    [inviterId, REFERRAL_STORE, REFERRAL_PRODUCT_ID],
  );
  if (earned <= Number(granted?.count ?? 0)) return false;

  const sequence = Number(granted?.count ?? 0) + 1;

  // Extends from whichever is later: now, or the end of a month already granted. Three
  // sets earned in one week should be three months of Plus, not one month granted thrice.
  // `original_transaction_id` is what a store renewal chains onto, and it is NOT NULL.
  // A grant we issue ourselves never renews, so it is its own original — but leaving it
  // out would have made every earned month fail at the insert, which is precisely the
  // kind of break nobody sees until the first person completes their third referral.
  const transactionId = `referral:${inviterId}:${sequence}`;

  await tx.query(
    `INSERT INTO entitlements
       (user_id, store, product_id, state, valid_until, transaction_id, original_transaction_id)
     VALUES (
       $1, $2, $3, 'active',
       GREATEST(
         now(),
         COALESCE((SELECT max(valid_until) FROM entitlements
                    WHERE user_id = $1 AND store = $2 AND product_id = $3), now())
       ) + interval '1 month',
       $4, $4
     )
     ON CONFLICT (store, original_transaction_id) DO NOTHING`,
    [inviterId, REFERRAL_STORE, REFERRAL_PRODUCT_ID, transactionId],
  );
  return true;
}

/** What the invite screen shows. */
export interface ReferralSummary {
  code: string;
  qualified: number;
  pending: number;
  monthsEarned: number;
  towardsNext: { have: number; need: number };
  yearlyCap: number;
}

export async function referralSummary(tx: Tx, userId: string): Promise<ReferralSummary> {
  const code = await inviteCodeFor(tx, userId);
  const rows = await tx.query<{ state: string; count: string }>(
    `SELECT state::text AS state, count(*) AS count FROM referrals
      WHERE inviter_id = $1 GROUP BY state`,
    [userId],
  );
  const count = (state: string) =>
    Number(rows.find((r) => r.state === state)?.count ?? 0);

  const qualified = count("qualified");
  return {
    code,
    qualified,
    pending: count("joined"),
    monthsEarned: monthsEarned(qualified),
    towardsNext: {
      have: qualified % REFERRALS_PER_FREE_MONTH,
      need: REFERRALS_PER_FREE_MONTH,
    },
    yearlyCap: MAX_REWARDED_PER_YEAR,
  };
}
