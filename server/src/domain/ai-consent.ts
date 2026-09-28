/**
 * Permission to have bookings read by an AI model.
 *
 * Every forwarded booking is read by a model from Anthropic: the text of the email or
 * document goes to their API, and the travel details come back. That is personal data
 * going to a third party, so it waits for the person's explicit permission — what the
 * privacy policy promises and what Apple's guideline 5.1.2 requires. Without it a booking
 * is kept, unread and uncharged, and read the moment permission is given.
 *
 * Checked where bookings arrive, so nothing unpermitted is charged or queued, and again
 * by the worker immediately before reading, so a path that forgot to check, or a
 * permission withdrawn in the meantime, still sends nothing.
 */
import { query, queryOne } from "../db.ts";
import { releaseHeldImports } from "./quota-service.ts";

/** Named to the person in the app, because "a third party" tells them nothing. */
export const AI_PROVIDER = "Anthropic";

export async function hasAiConsent(userId: string): Promise<boolean> {
  const row = await queryOne<{ granted: boolean }>(
    `SELECT ai_consent_at IS NOT NULL AS granted FROM users WHERE id = $1`,
    [userId],
  );
  return row?.granted ?? false;
}

/**
 * Give or withdraw permission. Giving it sends everything that was waiting on to be
 * read, as far as the allowance goes; the rest waits for allowance like any booking.
 */
export async function setAiConsent(userId: string, granted: boolean): Promise<{ released: number }> {
  if (!granted) {
    await query(`UPDATE users SET ai_consent_at = NULL WHERE id = $1`, [userId]);
    return { released: 0 };
  }
  await query(`UPDATE users SET ai_consent_at = COALESCE(ai_consent_at, now()) WHERE id = $1`, [userId]);
  // From waiting for permission to waiting for allowance: the release charges them in
  // arrival order and wakes the worker for each one it can afford.
  await query(
    `UPDATE import_jobs SET state = 'held', updated_at = now()
      WHERE user_id = $1 AND state = 'awaiting_consent'`,
    [userId],
  );
  return { released: await releaseHeldImports(userId) };
}
