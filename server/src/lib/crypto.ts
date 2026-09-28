import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { env } from "../env.ts";

/**
 * Booking references are short and drawn from a small alphabet — "TK7Q2X" has maybe 30
 * bits of entropy. A plain SHA-256 of that is reversed by exhausting the keyspace, so
 * anything we need to *match* but must not leak goes through a keyed digest instead.
 *
 * Verification tries every configured key so a rotation can add a new key at the front
 * without orphaning existing rows; new values are always written under the first key.
 */
export function locatorHmac(locator: string): string {
  const [primary] = env().LOCATOR_HMAC_KEYS;
  if (!primary) throw new Error("No LOCATOR_HMAC_KEYS configured");
  return digest(primary, normaliseLocator(locator));
}

export function locatorCandidates(locator: string): string[] {
  const normalised = normaliseLocator(locator);
  return env().LOCATOR_HMAC_KEYS.map((key) => digest(key, normalised));
}

/**
 * Providers print the same reference with different spacing and case. Normalising before
 * hashing is what makes "TK 7Q2X" and "tk7q2x" match.
 */
function normaliseLocator(locator: string): string {
  return locator.replace(/[\s-]/g, "").toUpperCase();
}

function digest(key: string, value: string): string {
  return createHmac("sha256", key).update(value).digest("hex");
}

/**
 * A traveller's name, matchable but not readable.
 *
 * Used to hold the referral rule "a different friend each time" without keeping a list of
 * who travels with whom. Same key handling as booking locators: written under the first
 * key, so a rotation adds a key at the front rather than orphaning rows.
 */
export function travellerNameHmac(name: string): string {
  const [primary] = env().LOCATOR_HMAC_KEYS;
  if (!primary) throw new Error("No LOCATOR_HMAC_KEYS configured");
  return digest(primary, normaliseTravellerName(name));
}

/**
 * Airlines write the same passenger as `YILDIZ/YIGIT MR`, hotels as `Yigit Yildiz`.
 * Dropping the title, folding accents and sorting the remaining words makes those two the
 * same string, so a rule about people is not defeated by a difference in punctuation.
 */
export function normaliseTravellerName(name: string): string {
  const TITLES = new Set(["MR", "MRS", "MS", "MISS", "DR", "PROF", "SIR", "MSTR", "CHD", "INF"]);
  return name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((part) => part.length > 0 && !TITLES.has(part))
    .sort()
    .join(" ");
}

// ---------------------------------------------------------------- session tokens

export interface IssuedToken {
  /** Given to the client once and never stored. */
  token: string;
  /** What goes in the database. */
  hash: string;
}

export function issueSessionToken(): IssuedToken {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashSessionToken(token) };
}

export function hashSessionToken(token: string): string {
  return createHmac("sha256", env().SESSION_SECRET).update(token).digest("hex");
}

/** Constant-time compare, so a token cannot be discovered a byte at a time. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * The per-user inbound address. Unpredictable on purpose: the local part is the only
 * thing standing between a stranger and someone's travel archive, so it is random rather
 * than derived from a name, and it can be rotated without touching the account.
 */
export function generateImportAddress(domain = "in.treyn.app"): string {
  return `${randomBytes(9).toString("base64url").toLowerCase()}@${domain}`;
}

export function generateShareToken(): string {
  return randomBytes(16).toString("base64url");
}

/**
 * A sign-in code.
 *
 * Six digits, because it is typed by a person on a phone with the mail app in the other
 * hand. That is only ~1,000,000 possibilities, which is nothing to a script, so the
 * safety does not come from the length: it comes from `login_codes.attempts`, a short
 * expiry, and single use. Take any of those away and six digits become indefensible.
 *
 * `randomInt` is the CSPRNG, not `Math.random`, and the range is exact so every code is
 * equally likely: a modulo of random bytes would quietly favour the low numbers.
 */
export function issueLoginCode(email: string): { code: string; hash: string } {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  return { code, hash: hashLoginCode(email, code) };
}

/**
 * Bound to the address it was issued for, so one stolen hash cannot be replayed against
 * a different mailbox, and two people holding the same six digits do not collide.
 */
export function hashLoginCode(email: string, code: string): string {
  return createHmac("sha256", env().SESSION_SECRET)
    .update(`login:${email.trim().toLowerCase()}:${code}`)
    .digest("hex");
}

/** A calendar feed's address, and its only credential: 32 characters, URL-safe. */
export function generateCalendarToken(): string {
  return randomBytes(24).toString("base64url");
}
