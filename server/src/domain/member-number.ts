import { queryOne } from "../db.ts";
import { generateMemberNumber } from "../wallet/pass.ts";

/**
 * A person's member number: given the first time anything asks, then never changed.
 *
 * The card in the app and the Wallet pass both print it, so it lives on the person rather
 * than on a pass. It is random, never derived from the account, so a photo of the card
 * joins to nothing.
 *
 * Runs on its own connection, never inside a caller's transaction: a clash on the unique
 * index would abort that transaction, and the retry below would have nothing to retry on.
 */
export async function memberNumberFor(userId: string): Promise<string> {
  const existing = await queryOne<{ member_number: string | null }>(
    `SELECT member_number FROM users WHERE id = $1`,
    [userId],
  );
  if (existing?.member_number) return existing.member_number;

  // Twelve random digits make a clash all but impossible. If one happens, the unique index
  // refuses it and the next try draws again.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const set = await queryOne<{ member_number: string }>(
        `UPDATE users SET member_number = COALESCE(member_number, $2)
          WHERE id = $1
          RETURNING member_number`,
        [userId, generateMemberNumber()],
      );
      if (!set) throw new Error(`No user ${userId}`);
      return set.member_number;
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
    }
  }
  throw new Error("Could not draw a free member number");
}
