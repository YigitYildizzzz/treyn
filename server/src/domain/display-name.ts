/**
 * The name on somebody's membership card, as they typed it.
 *
 * Asked right after the first sign-in and changeable from the account screen. Kept as one
 * line rather than first and last: names do not split the same way everywhere, and the
 * card prints the whole line anyway.
 *
 * Tidied, never corrected. Surrounding and repeated spaces go, and the text is put in one
 * Unicode form so the same name typed on two keyboards is the same string; spelling and
 * capitalisation stay exactly as given.
 */
import { transaction } from "../db.ts";

export const DISPLAY_NAME_MAX = 60;

/** The tidied name, or null when there is nothing printable to keep. */
export function normaliseDisplayName(raw: string): string | null {
  const name = raw.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (name.length === 0 || [...name].length > DISPLAY_NAME_MAX) return null;
  // Control and format characters are invisible, and a way to make a name print
  // differently from how it reads.
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return null;
  // At least one letter: "..." is not somebody's name.
  if (!/\p{L}/u.test(name)) return null;
  return name;
}

/** A language code as the phone reports it ("tr", "en"), or null for anything else. */
export function normaliseLocale(raw: unknown): string | null {
  return typeof raw === "string" && /^[a-z]{2,3}$/i.test(raw) ? raw.toLowerCase() : null;
}

/**
 * Sets the name, with the language it was typed in, and marks the person's Wallet passes
 * changed, so the next time Wallet asks what is new the card comes back with it.
 */
export async function setDisplayName(userId: string, name: string, locale: string | null): Promise<void> {
  await transaction(async (tx) => {
    await tx.query(`UPDATE users SET display_name = $2, name_locale = $3 WHERE id = $1`, [
      userId,
      name,
      locale,
    ]);
    await tx.query(`UPDATE wallet_passes SET updated_at = now() WHERE user_id = $1`, [userId]);
  });
}

/** Languages whose capital i keeps its dot: Ali is ALİ. */
const DOTTED_I = new Set(["tr", "az"]);

/**
 * A name as the card prints it: in capitals, by the rules of the name's language. Turkish
 * dots its capital i, so Ali is ALİ and Yiğit is YİĞİT. The language is the one the phone
 * was set to when the name was given; without it, a letter only Turkish or Azerbaijani
 * uses (ğ, ş, ı, İ) still says which rules apply. The app's card uses the same rule.
 */
export function printedName(name: string, locale: string | null): string {
  const dotted = (locale !== null && DOTTED_I.has(locale)) || /[ğĞşŞıİ]/u.test(name);
  return dotted ? name.toLocaleUpperCase("tr-TR") : name.toUpperCase();
}
