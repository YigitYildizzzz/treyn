import { createHmac, timingSafeEqual } from "node:crypto";
import { parseEmail } from "./mime.ts";

/**
 * Inbound email handling.
 *
 * A forwarded booking is the one place where an untrusted stranger can put bytes into a
 * user's archive, so everything here is written from that direction:
 *
 *  - The signature is checked against the **raw body**, before anything is parsed. Parsing
 *    first means running a parser on unauthenticated input, which is the whole attack.
 *  - A timestamp window closes replay. A captured request is otherwise valid forever.
 *  - HTML is reduced to text. Links are not followed, images are not fetched, scripts are
 *    not run — a booking confirmation has no legitimate reason to make us open a URL.
 *  - The `From` header proves nothing. It is recorded for abuse investigation and never
 *    used to decide whose archive a message belongs to; only the delivery address does
 *    that, because it is the unguessable part.
 */

export interface InboundMessage {
  /** The address the message was delivered to — this is what identifies the user. */
  recipient: string;
  /** Display sender. Untrusted: trivially forged, kept only for investigation. */
  sender: string | null;
  subject: string | null;
  text: string;
  attachments: InboundAttachment[];
  /** SPF/DKIM results if the provider supplied them. Advisory, never decisive. */
  authResults: string | null;
}

export interface InboundAttachment {
  name: string;
  contentType: string;
  /** Base64 as the provider sent it. */
  content: string;
  byteSize: number;
}

export class InboundRejected extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "InboundRejected";
    this.code = code;
  }
}

/** How far a request's timestamp may be from ours before it is treated as a replay. */
export const SIGNATURE_WINDOW_SECONDS = 300;

/**
 * Verify a webhook signature over the raw body.
 *
 * The signed value includes the timestamp, so an attacker cannot take a valid old request
 * and re-send it with a fresh timestamp — that would change the signed string.
 */
export function verifySignature(params: {
  rawBody: string;
  signature: string;
  timestamp: string;
  secret: string;
  now?: Date;
}): void {
  const { rawBody, signature, timestamp, secret } = params;
  const now = params.now ?? new Date();

  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt)) {
    throw new InboundRejected("bad_timestamp", "Timestamp is not a number");
  }

  const driftSeconds = Math.abs(now.getTime() / 1000 - sentAt);
  if (driftSeconds > SIGNATURE_WINDOW_SECONDS) {
    throw new InboundRejected("stale_request", "Timestamp is outside the accepted window");
  }

  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");

  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  // Compare lengths first: timingSafeEqual throws on a mismatch, and that throw would
  // itself leak the length.
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new InboundRejected("bad_signature", "Signature does not match");
  }
}

/**
 * Verify a Mailgun webhook signature.
 *
 * Mailgun computes `HMAC-SHA256(signing_key, timestamp + token)` and sends the three
 * values alongside the message. Note what is *not* in there: the body. The signature
 * proves the request came from Mailgun; it says nothing about what the request contains.
 *
 * That is why `token` must also be recorded and refused on a second use — see
 * `migrations/009_webhook_tokens.sql`. This function checks freshness and authenticity;
 * single-use is enforced by the caller, because it needs the database.
 */
export function verifyMailgunSignature(params: {
  timestamp: string;
  token: string;
  signature: string;
  signingKey: string;
  now?: Date;
}): void {
  const { timestamp, token, signature, signingKey } = params;
  const now = params.now ?? new Date();

  if (!timestamp || !token || !signature) {
    throw new InboundRejected("missing_signature", "Signature fields are incomplete");
  }

  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt)) {
    throw new InboundRejected("bad_timestamp", "Timestamp is not a number");
  }

  const driftSeconds = Math.abs(now.getTime() / 1000 - sentAt);
  if (driftSeconds > SIGNATURE_WINDOW_SECONDS) {
    throw new InboundRejected("stale_request", "Timestamp is outside the accepted window");
  }

  const expected = createHmac("sha256", signingKey).update(`${timestamp}${token}`).digest("hex");

  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new InboundRejected("bad_signature", "Signature does not match");
  }
}

/**
 * The fields a Mailgun route posts. Attachments arrive as multipart file parts, so the
 * route reads them and hands them here already base64-encoded, which keeps this function
 * pure and testable.
 */
export interface MailgunInbound {
  recipient?: string;
  sender?: string;
  from?: string;
  subject?: string;
  bodyPlain?: string;
  bodyHtml?: string;
  /** Mailgun's own attempt at removing quoted replies and signatures. */
  strippedText?: string;
  /** JSON array of [name, value] pairs. */
  messageHeaders?: string;
  attachments?: InboundAttachment[];
}

export function normaliseMailgun(payload: MailgunInbound): InboundMessage {
  // `recipient` is the envelope address Mailgun actually delivered to, which is what
  // identifies the user. A To: header is written by the sender and cannot be trusted for
  // that, so unlike the Postmark adapter there is deliberately no header fallback here.
  const recipient = (payload.recipient ?? "").trim().toLowerCase();
  if (!recipient) {
    throw new InboundRejected("no_recipient", "Message has no delivery address");
  }

  // Prefer the full plain body over Mailgun's stripped version: a forwarded booking often
  // keeps the details *inside* the quoted section that stripping removes.
  const text = payload.bodyPlain?.trim()
    ? payload.bodyPlain
    : payload.bodyHtml
      ? htmlToText(payload.bodyHtml)
      : (payload.strippedText ?? "");

  const attachments = capAttachments(payload.attachments ?? []);

  if (!text.trim() && attachments.length === 0) {
    throw new InboundRejected("empty_message", "Message has no body and no attachments");
  }

  return {
    recipient,
    // `from` is the header; `sender` is the envelope. Either is forgeable, and both are
    // kept only so a human can look at them later.
    sender: (payload.from ?? payload.sender)?.trim().slice(0, 320) ?? null,
    subject: payload.subject?.trim().slice(0, 500) ?? null,
    text: text.slice(0, MAX_TEXT_LENGTH),
    attachments,
    authResults: mailgunAuthResults(payload.messageHeaders),
  };
}

/** Pull Authentication-Results out of Mailgun's JSON header list, tolerating junk. */
function mailgunAuthResults(messageHeaders: string | undefined): string | null {
  if (!messageHeaders) return null;
  try {
    const parsed: unknown = JSON.parse(messageHeaders);
    if (!Array.isArray(parsed)) return null;
    for (const entry of parsed) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
        if (entry[0].toLowerCase() === "authentication-results") return entry[1];
      }
    }
    return null;
  } catch {
    // A provider that sends us unparseable headers has not sent us a reason to fail the
    // whole message; the results are advisory anyway.
    return null;
  }
}

// ---------------------------------------------------------------- normalisation

/** The shape Postmark's inbound webhook posts. Other providers get their own adapter. */
export interface PostmarkInbound {
  OriginalRecipient?: string;
  To?: string;
  From?: string;
  Subject?: string;
  TextBody?: string;
  HtmlBody?: string;
  Attachments?: Array<{ Name?: string; ContentType?: string; Content?: string; ContentLength?: number }>;
  Headers?: Array<{ Name?: string; Value?: string }>;
}

export const MAX_TEXT_LENGTH = 200_000;
export const MAX_ATTACHMENTS = 10;
/**
 * Whole emails forwarded as attachments, per message. A bulk import is many of these in
 * one send; each becomes an import of its own and is charged like one.
 */
export const MAX_FORWARDED_MESSAGES = 100;

/** A message/rfc822 attachment: an entire email, forwarded inside this one. */
export function isForwardedMessage(attachment: { name: string; contentType: string }): boolean {
  const type = attachment.contentType.split(";")[0]!.trim().toLowerCase();
  return type === "message/rfc822"
    || (type === "application/octet-stream" && attachment.name.toLowerCase().endsWith(".eml"));
}

/** Up to ten ordinary attachments and up to a hundred forwarded emails, in the order sent. */
export function capAttachments<T extends { name: string; contentType: string }>(list: T[]): T[] {
  let files = 0;
  let messages = 0;
  return list.filter((attachment) =>
    isForwardedMessage(attachment)
      ? ++messages <= MAX_FORWARDED_MESSAGES
      : ++files <= MAX_ATTACHMENTS,
  );
}

export function normalisePostmark(payload: PostmarkInbound): InboundMessage {
  // `OriginalRecipient` is the envelope address the message was actually delivered to.
  // `To` is a header the sender writes, so it is only a fallback.
  const recipient = (payload.OriginalRecipient || payload.To || "").trim().toLowerCase();
  if (!recipient) {
    throw new InboundRejected("no_recipient", "Message has no delivery address");
  }

  const text = payload.TextBody?.trim()
    ? payload.TextBody
    : payload.HtmlBody
      ? htmlToText(payload.HtmlBody)
      : "";

  if (!text.trim() && !(payload.Attachments ?? []).length) {
    throw new InboundRejected("empty_message", "Message has no body and no attachments");
  }

  const attachments = capAttachments(
    (payload.Attachments ?? [])
      .filter((a) => a.Content && a.Name)
      .map((a) => ({
        name: sanitiseFilename(a.Name!),
        contentType: a.ContentType ?? "application/octet-stream",
        content: a.Content!,
        byteSize: a.ContentLength ?? Math.floor((a.Content!.length * 3) / 4),
      })),
  );

  const authResults =
    payload.Headers?.find((h) => h.Name?.toLowerCase() === "authentication-results")?.Value ?? null;

  return {
    recipient,
    sender: payload.From?.trim().slice(0, 320) ?? null,
    subject: payload.Subject?.trim().slice(0, 500) ?? null,
    text: text.slice(0, MAX_TEXT_LENGTH),
    attachments,
    authResults,
  };
}

/**
 * The bookings in a message, one import each.
 *
 * Usually that is the message itself. When it carries whole emails as attachments —
 * "forward as attachment", which is how a mail app sends a stack of old confirmations in
 * one go — each of those is a booking of its own, and the message around them is only the
 * envelope: its body is a covering note at best. An envelope whose contents cannot be read
 * is kept as the one import it is, so the person sees that something arrived.
 */
export function bookingsIn(message: InboundMessage): InboundMessage[] {
  const forwarded = message.attachments.filter(isForwardedMessage);
  if (forwarded.length === 0) return [message];

  const bookings: InboundMessage[] = [];
  for (const attachment of forwarded.slice(0, MAX_FORWARDED_MESSAGES)) {
    let parsed: ReturnType<typeof parseEmail>;
    try {
      parsed = parseEmail(Buffer.from(attachment.content, "base64"));
    } catch (error) {
      console.warn(`[inbound] a forwarded message could not be read: ${(error as Error).message}`);
      continue;
    }
    // The same rule the providers' own bodies follow: the plain part when there is one.
    const text = parsed.plain || (parsed.html ? htmlToText(parsed.html) : "");
    // PDFs first: an e-ticket is the document worth keeping when the body says little.
    const documents = [...parsed.attachments]
      .sort((a, b) => Number(b.contentType === "application/pdf") - Number(a.contentType === "application/pdf"))
      .slice(0, MAX_ATTACHMENTS)
      .map((a) => ({
        name: sanitiseFilename(a.name),
        contentType: a.contentType,
        content: a.bytes.toString("base64"),
        byteSize: a.bytes.byteLength,
      }));
    if (!text.trim() && documents.length === 0) continue;
    bookings.push({
      recipient: message.recipient,
      // The original sender, as untrusted as any From header, and kept for the same reason.
      sender: parsed.from?.slice(0, 320) ?? null,
      subject: parsed.subject?.slice(0, 500) ?? null,
      text: text.slice(0, MAX_TEXT_LENGTH),
      attachments: documents,
      authResults: null,
    });
  }
  return bookings.length > 0 ? bookings : [message];
}

/**
 * Reduce HTML to readable text.
 *
 * Not a renderer and deliberately not one. Script and style contents are dropped entirely
 * rather than escaped, because the only thing downstream needs is the words — and a
 * parser that never sees a `<script>` cannot be tricked by one.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Strip a forwarding preamble.
 *
 * People forward with a note on top ("here's the hotel"), and that note is not part of
 * the booking. Cutting at the forward marker gives the parser the original message rather
 * than the covering letter.
 */
export function stripForwardPreamble(text: string): string {
  const markers = [
    /^-{2,}\s*Forwarded message\s*-{2,}$/im,
    /^-{2,}\s*Original Message\s*-{2,}$/im,
    /^Begin forwarded message:$/im,
    /^-{2,}\s*İletilen ileti\s*-{2,}$/im,
    /^-{2,}\s*Weitergeleitete Nachricht\s*-{2,}$/im,
  ];

  for (const marker of markers) {
    const match = marker.exec(text);
    if (match && match.index > 0) {
      return text.slice(match.index).trim();
    }
  }
  return text.trim();
}

/**
 * A filename from an email is attacker-controlled, and it is about to be shown in a UI
 * and possibly written to disk. Anything that could be a path stops being one here.
 */
export function sanitiseFilename(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "attachment";
  const cleaned = base.replace(/[^\p{Letter}\p{Number}._-]/gu, "_").slice(0, 120);
  return cleaned.replace(/^\.+/, "") || "attachment";
}

/** Attachment types worth trying to parse. Anything else is stored but not sent to OCR. */
export const PARSEABLE_TYPES = new Set([
  "application/pdf",
  "text/plain",
  "text/html",
  "image/png",
  "image/jpeg",
  "image/heic",
]);

export function isParseable(contentType: string): boolean {
  return PARSEABLE_TYPES.has(contentType.split(";")[0]!.trim().toLowerCase());
}
