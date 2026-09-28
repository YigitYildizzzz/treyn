/**
 * Reading an email that arrived inside another one.
 *
 * "Forward as attachment" is how a mail app sends many bookings in one go: every original
 * message rides along whole, as a message/rfc822 part. The inbound provider parses the
 * outer message for us; the inner ones reach us as raw RFC 5322 text, and reading them is
 * this file.
 *
 * Deliberately small. It reads what booking confirmations are made of — multipart
 * structure, base64 and quoted-printable, the common charsets, encoded-word headers — and
 * nothing more: a forward inside a forward is not followed, and there is no TNEF or S/MIME.
 * Every byte is untrusted, so the walk is bounded in depth and in the number of parts, and
 * nothing here is ever executed, fetched or followed.
 */

export interface ParsedEmail {
  subject: string | null;
  from: string | null;
  /** The text/plain body, if the message had one. */
  plain: string;
  /** The text/html body, if the message had one. */
  html: string;
  /** Documents the message carried: every PDF, and images or text sent as attachments. */
  attachments: Array<{ name: string; contentType: string; bytes: Buffer }>;
}

const MAX_DEPTH = 6;
const MAX_PARTS = 100;

const ATTACHABLE = new Set(["application/pdf", "image/png", "image/jpeg", "image/heic", "text/plain"]);

export function parseEmail(raw: Buffer): ParsedEmail {
  // Latin-1 maps every byte to one character and back, so the message can be cut up as a
  // string without disturbing a single byte of a base64 or 8-bit body.
  const text = raw.toString("latin1");
  const { headers } = splitHeaders(text);
  const out: ParsedEmail = {
    subject: header(headers, "subject"),
    from: header(headers, "from"),
    plain: "",
    html: "",
    attachments: [],
  };
  const plain: string[] = [];
  const html: string[] = [];
  walk(text, 0, { plain, html, attachments: out.attachments }, { parts: 0 });
  out.plain = plain.join("\n\n").trim();
  out.html = html.join("\n").trim();
  return out;
}

interface Collected {
  plain: string[];
  html: string[];
  attachments: ParsedEmail["attachments"];
}

function walk(raw: string, depth: number, out: Collected, counter: { parts: number }): void {
  if (depth > MAX_DEPTH || ++counter.parts > MAX_PARTS) return;

  const { headers, body } = splitHeaders(raw);
  const contentType = parseHeaderParams(headers.get("content-type") ?? "text/plain");
  const type = contentType.value || "text/plain";
  const disposition = parseHeaderParams(headers.get("content-disposition") ?? "");
  const encoding = (headers.get("content-transfer-encoding") ?? "7bit").trim().toLowerCase();
  const filename = disposition.params.get("filename") ?? contentType.params.get("name") ?? null;
  const attached = disposition.value === "attachment";

  if (type.startsWith("multipart/")) {
    const boundary = contentType.params.get("boundary");
    if (!boundary) return;
    for (const part of splitMultipart(body, boundary)) walk(part, depth + 1, out, counter);
    return;
  }

  // A forward inside a forward: somebody's covering email about a booking, not the
  // booking. Following it would be an unbounded way to multiply one message into many.
  if (type === "message/rfc822") return;

  if (!attached && type === "text/plain") {
    out.plain.push(decodeText(decodeTransfer(body, encoding), contentType.params.get("charset")));
    return;
  }
  if (!attached && type === "text/html") {
    out.html.push(decodeText(decodeTransfer(body, encoding), contentType.params.get("charset")));
    return;
  }

  // Inline images are logos and tracking pixels. Only what was attached, and any PDF
  // however it was sent, is a document worth keeping.
  const name = filename ? decodeEncodedWords(filename) : null;
  const isPdf = type === "application/pdf" || (name?.toLowerCase().endsWith(".pdf") ?? false);
  if (isPdf || (attached && ATTACHABLE.has(type))) {
    out.attachments.push({
      name: name ?? "attachment",
      contentType: isPdf ? "application/pdf" : type,
      bytes: decodeTransfer(body, encoding),
    });
  }
}

// ---------------------------------------------------------------- headers

/** Headers by lower-cased name, first occurrence only, with folded lines unfolded. */
export function splitHeaders(raw: string): { headers: Map<string, string>; body: string } {
  // A part may have no headers at all, and then it opens with the blank line itself.
  const bare = /^\r?\n/.exec(raw);
  if (bare) return { headers: new Map(), body: raw.slice(bare[0].length) };

  const separator = /\r?\n\r?\n/.exec(raw);
  const head = separator ? raw.slice(0, separator.index) : raw;
  const body = separator ? raw.slice(separator.index + separator[0].length) : "";

  const headers = new Map<string, string>();
  let current: string | null = null;
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line)) {
      if (current !== null) headers.set(current, `${headers.get(current)} ${line.trim()}`);
      continue;
    }
    current = null;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    // An mbox "From " line, or anything else that is not a header name, is skipped.
    if (!/^[!-9;-~]+$/.test(name) || headers.has(name)) continue;
    headers.set(name, line.slice(colon + 1).trim());
    current = name;
  }
  return { headers, body };
}

function header(headers: Map<string, string>, name: string): string | null {
  const value = headers.get(name);
  if (value === undefined) return null;
  return decodeEncodedWords(rawHeaderText(value)).trim() || null;
}

/**
 * A header written in raw UTF-8, as RFC 6532 allows. It arrived as Latin-1 characters, one
 * per byte; read the bytes again as UTF-8 when they are valid UTF-8.
 */
function rawHeaderText(value: string): string {
  if (!/[\x80-\xff]/.test(value)) return value;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(value, "latin1"));
  } catch {
    return value;
  }
}

/** RFC 2047: `=?UTF-8?B?...?=` and `=?ISO-8859-9?Q?...?=` in a header. */
export function decodeEncodedWords(value: string): string {
  const word = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/;
  return value
    // Whitespace between two encoded words is folding, not text.
    .replace(new RegExp(`(${word.source})\\s+(?=${word.source})`, "g"), "$1")
    .replace(new RegExp(word.source, "g"), (_match, charset: string, kind: string, encoded: string) => {
      const bytes = kind.toUpperCase() === "B"
        ? Buffer.from(encoded, "base64")
        : decodeQuotedPrintable(encoded.replace(/_/g, " "));
      // RFC 2231 lets a charset carry a language: "UTF-8*tr".
      return decodeText(bytes, charset.split("*")[0]);
    });
}

/**
 * A structured header's value and parameters: `text/html; charset="utf-8"`.
 *
 * Quoted strings may contain semicolons, and RFC 2231 splits long or non-ASCII parameters
 * into `name*0*=`, `name*1*=` pieces with percent-encoding and a charset — which is how
 * mail apps send a PDF called "Biniş kartı.pdf".
 */
export function parseHeaderParams(raw: string): { value: string; params: Map<string, string> } {
  const pieces: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quoted && ch === "\\" && i + 1 < raw.length) {
      current += ch + raw[++i];
      continue;
    }
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) {
      pieces.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  pieces.push(current);

  const value = (pieces.shift() ?? "").trim().toLowerCase();
  const plain = new Map<string, string>();
  const extended = new Map<string, Array<{ index: number; text: string; encoded: boolean }>>();

  for (const piece of pieces) {
    const eq = piece.indexOf("=");
    if (eq <= 0) continue;
    const key = piece.slice(0, eq).trim().toLowerCase();
    let text = piece.slice(eq + 1).trim();
    if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
      text = text.slice(1, -1).replace(/\\(.)/g, "$1");
    }
    const section = /^([^*]+)\*(\d+)(\*?)$/.exec(key);
    const single = /^([^*]+)\*$/.exec(key);
    if (section) {
      const list = extended.get(section[1]!) ?? [];
      list.push({ index: Number(section[2]), text, encoded: section[3] === "*" });
      extended.set(section[1]!, list);
    } else if (single) {
      extended.set(single[1]!, [{ index: 0, text, encoded: true }]);
    } else if (!plain.has(key)) {
      plain.set(key, text);
    }
  }

  const params = new Map(plain);
  for (const [name, sections] of extended) {
    sections.sort((a, b) => a.index - b.index);
    let charset = "utf-8";
    const bytes: Buffer[] = [];
    sections.forEach((section, i) => {
      let text = section.text;
      if (section.encoded && i === 0) {
        const withCharset = /^([^']*)'[^']*'(.*)$/.exec(text);
        if (withCharset) {
          charset = withCharset[1] || charset;
          text = withCharset[2]!;
        }
      }
      bytes.push(section.encoded ? percentDecode(text) : Buffer.from(text, "latin1"));
    });
    // The extended form is the precise one when both were sent.
    params.set(name, decodeText(Buffer.concat(bytes), charset));
  }
  return { value, params };
}

function percentDecode(text: string): Buffer {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const hex = text.slice(i + 1, i + 3);
    if (text[i] === "%" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      out.push(parseInt(hex, 16));
      i += 2;
    } else {
      out.push(text.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------- bodies

/**
 * The parts of a multipart body, between delimiter lines.
 *
 * The preamble before the first delimiter and the epilogue after the last are not parts.
 * A delimiter has to be the whole boundary — "--abc" does not end a part of "--abcdef" —
 * and a message cut off before its closing delimiter keeps what it had.
 */
export function splitMultipart(body: string, boundary: string): string[] {
  const delimiter = `--${boundary}`;
  const parts: string[] = [];
  let at = body.startsWith(delimiter) && isDelimiterEnd(body, delimiter.length)
    ? 0
    : findDelimiter(body, delimiter, 0);

  while (at !== -1 && parts.length < MAX_PARTS) {
    const after = at + delimiter.length;
    if (body.startsWith("--", after)) break;
    const lineEnd = body.indexOf("\n", after);
    if (lineEnd === -1) break;
    const start = lineEnd + 1;
    const next = findDelimiter(body, delimiter, start);
    if (next === -1) {
      parts.push(body.slice(start));
      break;
    }
    // The line break before a delimiter belongs to the delimiter, not to the part.
    let end = next - 1;
    if (body[end - 1] === "\r") end -= 1;
    parts.push(body.slice(start, Math.max(start, end)));
    at = next;
  }
  return parts;
}

function findDelimiter(body: string, delimiter: string, from: number): number {
  let search = Math.max(0, from - 1);
  for (;;) {
    const found = body.indexOf(`\n${delimiter}`, search);
    if (found === -1) return -1;
    if (isDelimiterEnd(body, found + 1 + delimiter.length)) return found + 1;
    search = found + 1;
  }
}

function isDelimiterEnd(body: string, index: number): boolean {
  const ch = body[index];
  return ch === undefined || ch === "-" || ch === "\r" || ch === "\n" || ch === " " || ch === "\t";
}

export function decodeTransfer(body: string, encoding: string): Buffer {
  switch (encoding) {
    case "base64":
      return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ""), "base64");
    case "quoted-printable":
      return decodeQuotedPrintable(body);
    default:
      return Buffer.from(body, "latin1");
  }
}

export function decodeQuotedPrintable(text: string): Buffer {
  const joined = text.replace(/=\r?\n/g, "");
  const out = Buffer.alloc(joined.length);
  let length = 0;
  for (let i = 0; i < joined.length; i++) {
    const hex = joined.slice(i + 1, i + 3);
    if (joined[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      out[length++] = parseInt(hex, 16);
      i += 2;
    } else {
      out[length++] = joined.charCodeAt(i) & 0xff;
    }
  }
  return out.subarray(0, length);
}

/** Bytes to text in the charset the part names, UTF-8 when it names none we know. */
export function decodeText(bytes: Buffer, charset: string | undefined): string {
  const label = (charset ?? "utf-8").trim().toLowerCase() || "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
