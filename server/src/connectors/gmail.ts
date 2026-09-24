/**
 * Gmail.
 *
 * The honest framing, which the interface has to repeat to the user rather than bury:
 * `gmail.readonly` grants read access to the **whole mailbox**. Our search query narrows
 * what *we* look at; it does not narrow what Google granted. Anyone who says otherwise is
 * describing a permission model that does not exist.
 *
 * What follows from that:
 *  - the scope is restricted, so real users need Google's verification and a security
 *    assessment before this can be switched on beyond test accounts;
 *  - we fetch only what the query matched, keep only what a booking needs, and never
 *    retain raw message bodies beyond the import's own retention;
 *  - mailbox contents are never used for model training or ad profiling, which is both
 *    Google's policy and the only defensible position for an archive product.
 */

export const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"] as const;

export const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";

/**
 * The search that finds booking confirmations.
 *
 * Senders first, because a match on the sender is far more reliable than a subject full of
 * marketing. `has:attachment` is deliberately absent — plenty of confirmations are plain
 * text with no PDF at all.
 */
export function travelQuery(options: { sinceDays?: number } = {}): string {
  const senders = [
    "booking.com",
    "trip.com",
    "airbnb.com",
    "expedia.com",
    "turkishairlines.com",
    "flypgs.com",
    "bahn.de",
    "trenitalia.com",
    "sncf.com",
    "eurostar.com",
    "obb.at",
    "flixbus.com",
  ]
    .map((d) => `from:${d}`)
    .join(" OR ");

  const subjects = [
    "booking confirmed",
    "reservation",
    "itinerary",
    "e-ticket",
    "boarding pass",
    "rezervasyon",
    "biletiniz",
  ]
    .map((s) => `subject:(${JSON.stringify(s)})`)
    .join(" OR ");

  const window = `newer_than:${options.sinceDays ?? 730}d`;
  return `(${senders} OR ${subjects}) ${window} -in:spam -in:trash`;
}

export interface GmailMessageSummary {
  id: string;
  threadId: string;
}

export interface GmailMessage {
  id: string;
  internalDate: Date;
  subject: string | null;
  from: string | null;
  /** Plain text, extracted from whichever part carried it. */
  text: string;
  attachments: Array<{ filename: string; mimeType: string; attachmentId: string; size: number }>;
}

export class GmailError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GmailError";
    this.status = status;
    // 429 and 5xx are worth retrying. A 401 means the grant is gone and retrying it
    // forever just burns quota against a user who revoked us.
    this.retryable = status === 429 || status >= 500;
  }
}

async function call<T>(
  path: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const response = await fetchImpl(`${GMAIL_API}${path}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    throw new GmailError(response.status, `Gmail returned ${response.status} for ${path}`);
  }
  return (await response.json()) as T;
}

export async function listMessages(params: {
  accessToken: string;
  query?: string;
  pageToken?: string;
  maxResults?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ messages: GmailMessageSummary[]; nextPageToken: string | null }> {
  const search = new URLSearchParams({
    q: params.query ?? travelQuery(),
    maxResults: String(params.maxResults ?? 25),
  });
  if (params.pageToken) search.set("pageToken", params.pageToken);

  const data = await call<{ messages?: GmailMessageSummary[]; nextPageToken?: string }>(
    `/messages?${search}`,
    params.accessToken,
    params.fetchImpl,
  );

  return { messages: data.messages ?? [], nextPageToken: data.nextPageToken ?? null };
}

export async function getMessage(params: {
  accessToken: string;
  messageId: string;
  fetchImpl?: typeof fetch;
}): Promise<GmailMessage> {
  const raw = await call<GmailApiMessage>(
    `/messages/${encodeURIComponent(params.messageId)}?format=full`,
    params.accessToken,
    params.fetchImpl,
  );
  return parseMessage(raw);
}

// ---------------------------------------------------------------- parsing

interface GmailApiPart {
  mimeType?: string;
  filename?: string;
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailApiPart[];
  headers?: Array<{ name?: string; value?: string }>;
}

interface GmailApiMessage extends GmailApiPart {
  id: string;
  internalDate?: string;
  payload?: GmailApiPart;
}

/**
 * Gmail returns a MIME tree, not a message.
 *
 * `text/plain` is preferred wherever it exists; HTML is a fallback that gets stripped.
 * Attachments are listed but not downloaded here — fetching every PDF in a mailbox before
 * knowing whether it is a booking is how a sync becomes expensive.
 */
export function parseMessage(raw: GmailApiMessage): GmailMessage {
  const headers = raw.payload?.headers ?? [];
  const header = (name: string) =>
    headers.find((h) => h.name?.toLowerCase() === name)?.value ?? null;

  const plain: string[] = [];
  const html: string[] = [];
  const attachments: GmailMessage["attachments"] = [];

  const walk = (part: GmailApiPart | undefined): void => {
    if (!part) return;

    const mime = part.mimeType ?? "";

    if (part.filename && part.body?.attachmentId) {
      attachments.push({
        filename: part.filename,
        mimeType: mime,
        attachmentId: part.body.attachmentId,
        size: part.body.size ?? 0,
      });
    } else if (mime === "text/plain" && part.body?.data) {
      plain.push(decodeBody(part.body.data));
    } else if (mime === "text/html" && part.body?.data) {
      html.push(decodeBody(part.body.data));
    }

    for (const child of part.parts ?? []) walk(child);
  };

  walk(raw.payload);

  const text = plain.length > 0 ? plain.join("\n\n") : stripHtml(html.join("\n\n"));

  return {
    id: raw.id,
    internalDate: new Date(Number(raw.internalDate ?? Date.now())),
    subject: header("subject"),
    from: header("from"),
    text: text.slice(0, 200_000),
    attachments,
  };
}

/** Gmail encodes bodies as base64url, not standard base64. */
export function decodeBody(data: string): string {
  return Buffer.from(data, "base64url").toString("utf8");
}

/**
 * Minimal HTML reduction for the fallback path.
 *
 * Script and style contents are dropped rather than escaped: the parser downstream only
 * needs the words, and a parser that never sees a `<script>` cannot be tricked by one.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Tell Google the grant is finished.
 *
 * Called when a user disconnects. Deleting our copy of the token is not enough — the grant
 * lives on Google's side and the user's account page would keep listing us.
 */
export async function revokeToken(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const response = await fetchImpl(GOOGLE_REVOKE_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  });
  return response.ok;
}
