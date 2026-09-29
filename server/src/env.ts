import { z } from "zod";

/**
 * Configuration, validated once at boot.
 *
 * A missing secret should stop the process on line one with a readable message, not
 * surface three hours later as an undefined in a signing function.
 */
const Schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),

  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

  /**
   * Keys booking references are HMAC'd under. Booking codes are low-entropy — a plain
   * hash of "TK7Q2X" is brute-forced in milliseconds — so matching goes through a keyed
   * digest instead. Rotating means adding a new key at the front and keeping the old one
   * for lookups.
   */
  LOCATOR_HMAC_KEYS: z
    .string()
    .min(32, "LOCATOR_HMAC_KEYS must be at least 32 characters")
    .transform((v) => v.split(",").map((k) => k.trim()).filter(Boolean)),

  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),

  /**
   * Shared secret for the inbound-email webhook. Without it the endpoint refuses every
   * request rather than accepting unsigned ones — an unauthenticated write path into
   * people's archives is not something to leave open by omission.
   */
  INBOUND_WEBHOOK_SECRET: z.string().min(32).optional(),

  /** Messages accepted per user per hour, before we start refusing. */
  INBOUND_HOURLY_LIMIT: z.coerce.number().int().positive().default(60),

  /**
   * Where this API is reached from outside, for links it hands out that something other
   * than the app will open — a calendar subscription, polled by the calendar itself.
   */
  PUBLIC_API_URL: z.string().url().default("https://api.treyn.app"),

  /**
   * Mailgun's HTTP webhook signing key (not the sending API key). Without it the Mailgun
   * route refuses every request, the same way the Postmark one does without its secret:
   * an unauthenticated write path into someone's archive is not something to leave open
   * by omission.
   *
   * Length is deliberately NOT checked here. Boot-time validation is right for values the
   * whole service needs, but this one feeds a single optional route, and a truncated paste
   * should not take the API down with it. The route checks the shape itself and refuses,
   * loudly, which keeps the blast radius at inbound email.
   */
  MAILGUN_SIGNING_KEY: z.string().optional(),

  /**
   * Outbound transactional mail, which today means the sign-in code and nothing else.
   * Absent in development, where the code is logged instead; required in production,
   * where its absence would mean nobody can sign in at all.
   */
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().optional(),

  /**
   * App Review's demo account. Apple's reviewers cannot read a mailbox of ours, so this one
   * address signs in with a code set here instead of a mailed one — through the same table
   * and the same limits as every other code. Both unset, it does not exist; remove them
   * once the app is approved.
   */
  REVIEW_EMAIL: z.string().trim().toLowerCase().email().optional(),
  /**
   * Shared with the website, which signs every early-access signup it forwards here. The
   * endpoint refuses everything while it is unset, like the inbound webhook.
   */
  EARLY_ACCESS_SECRET: z.string().min(32).optional(),
  /** Where a note about each new signup goes. Unset, signups are stored and nobody is told. */
  EARLY_ACCESS_NOTIFY: z.string().trim().email().optional(),
  REVIEW_CODE: z.string().regex(/^\d{6}$/, "REVIEW_CODE is six digits").optional(),

  ANTHROPIC_API_KEY: z.string().optional(),
  /** Extraction model. Deliberately explicit so an upgrade is a deployment, not a surprise. */
  // A booking confirmation is a form, and the small model reads one as accurately as the
  // large one for about a sixth of the price — measured on a real ticket, field by field.
  // The fallback below is what keeps that from being a quality cut.
  EXTRACTION_MODEL: z.string().default("claude-haiku-4-5-20251001"),
  /** Used only for documents the cheap reader says it struggled with. */
  EXTRACTION_MODEL_FALLBACK: z.string().default("claude-opus-5"),

  /** How long a raw upload survives after the user confirms its draft. */
  DOCUMENT_RETENTION_DAYS: z.coerce.number().int().positive().default(30),

  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(20 * 1024 * 1024),
  MAX_PDF_PAGES: z.coerce.number().int().positive().default(20),
});

export type Env = z.infer<typeof Schema>;

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  const parsed = Schema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid environment:\n${lines.join("\n")}`);
  }
  cached = parsed.data;
  return cached;
}

/** Test helper: lets a suite install a config without touching process.env. */
export function setEnvForTesting(value: Env): void {
  cached = value;
}
