/**
 * Acceptance of the Terms of Use and the Privacy Policy.
 *
 * Both live at treyn.app/terms and treyn.app/privacy, and their version is the date they
 * were last changed, printed at the top of each page. The app asks on the first screen
 * after sign-in, with a tick that has to be set before it opens, and records the answer
 * here. Changing either page means a new version here too, so everybody is asked again.
 */
import { query } from "../db.ts";

/** "Last updated 30 September 2026" on both pages. */
export const TERMS_VERSION = "2026-09-30";

export function hasAcceptedCurrentTerms(acceptedVersion: string | null | undefined): boolean {
  return acceptedVersion === TERMS_VERSION;
}

/** Records acceptance of the current version, now. */
export async function acceptTerms(userId: string): Promise<void> {
  await query(
    `UPDATE users SET terms_accepted_at = now(), terms_version = $2 WHERE id = $1`,
    [userId, TERMS_VERSION],
  );
}
